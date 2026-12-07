import type { Server as HttpServer } from 'node:http';
import { runWithTenant } from '@hm/database';
import { createAdapter } from '@socket.io/redis-adapter';
import { hasPermission } from '@hm/shared';
import { Server, type Socket } from 'socket.io';
import type { Services } from '../core/container.js';
import { AppError } from '../lib/errors.js';
import { verifyAccessToken } from '../lib/jwt.js';
import { createRedis, type Redis } from '../lib/redis.js';

/** Room names (doc 03 §4). Joined server side only; clients never choose a room. */
export const rooms = {
  /** Staff of the tenant. */
  tenant: (tid: string) => `t:${tid}`,
  user: (tid: string, uid: string) => `t:${tid}:u:${uid}`,
  /** Department of the property staff (HOUSEKEEPING, MAINTENANCE, FRONT_DESK, ...). */
  dept: (tid: string, dept: string) => `t:${tid}:dept:${dept.toUpperCase()}`,
  property: (tid: string, pid: string) => `t:${tid}:p:${pid}`,
  /** Portal guest account (never joins the staff room). */
  guest: (tid: string, gid: string) => `t:${tid}:g:${gid}`,
  /** Internal messaging conversation (L10b): members only, joined by the server after the check. */
  conversation: (tid: string, cid: string) => `t:${tid}:c:${cid}`,
} as const;

export interface RealtimeEmitter {
  emitToTenant(tenantId: string, event: string, data: unknown): void;
  emitToUser(tenantId: string, userId: string, event: string, data: unknown): void;
  emitToProperty(tenantId: string, propertyId: string, event: string, data: unknown): void;
  emitToDepartment(tenantId: string, department: string, event: string, data: unknown): void;
  emitToGuest(tenantId: string, guestAccountId: string, event: string, data: unknown): void;
  /** Members of a conversation (rooms are joined server side after the membership check). */
  emitToConversation?(tenantId: string, conversationId: string, event: string, data: unknown): void;
  /** Puts every live socket of the user into the conversation room (after adding the member). */
  joinConversation?(tenantId: string, conversationId: string, userId: string): void;
  /** Takes every live socket of the user out of the conversation room (member removed). */
  leaveConversation?(tenantId: string, conversationId: string, userId: string): void;
  /** Closes every live socket of the user (account disabled). */
  disconnectUser?(tenantId: string, userId: string): void;
}

export function createIoEmitter(io: Server): RealtimeEmitter {
  return {
    emitToTenant: (tid, event, data) => void io.to(rooms.tenant(tid)).emit(event, data),
    emitToUser: (tid, uid, event, data) => void io.to(rooms.user(tid, uid)).emit(event, data),
    emitToProperty: (tid, pid, event, data) =>
      void io.to(rooms.property(tid, pid)).emit(event, data),
    emitToDepartment: (tid, dept, event, data) =>
      void io.to(rooms.dept(tid, dept)).emit(event, data),
    emitToGuest: (tid, gid, event, data) => void io.to(rooms.guest(tid, gid)).emit(event, data),
    emitToConversation: (tid, cid, event, data) =>
      void io.to(rooms.conversation(tid, cid)).emit(event, data),
    joinConversation: (tid, cid, uid) =>
      void io.in(rooms.user(tid, uid)).socketsJoin(rooms.conversation(tid, cid)),
    leaveConversation: (tid, cid, uid) =>
      void io.in(rooms.user(tid, uid)).socketsLeave(rooms.conversation(tid, cid)),
    disconnectUser: (tid, uid) => void io.in(rooms.user(tid, uid)).disconnectSockets(true),
  };
}

export interface SocketData {
  tenantId: string;
  userId: string;
  scope: 'staff' | 'portal';
  rooms: string[];
}

export interface Realtime {
  io: Server;
  emitter: RealtimeEmitter;
  close(): Promise<void>;
}

function handshakeToken(socket: Socket): string | undefined {
  const fromAuth = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
  if (typeof fromAuth === 'string' && fromAuth) return fromAuth.replace(/^Bearer\s+/i, '');
  const header = socket.handshake.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice(7) : undefined;
}

function socketError(err: AppError): Error & { data?: unknown } {
  return Object.assign(new Error(err.message), { data: { code: err.code, status: err.status } });
}

/** Departments whose rooms a staff member joins: permissions first, HR department on top. */
export function departmentsFromPermissions(permissions: readonly string[]): string[] {
  const out = new Set<string>();
  if (hasPermission(permissions, 'housekeeping.read')) out.add('HOUSEKEEPING');
  if (hasPermission(permissions, 'maintenance.read')) out.add('MAINTENANCE');
  if (hasPermission(permissions, 'front_desk.read')) out.add('FRONT_DESK');
  if (hasPermission(permissions, 'restaurant.orders.read')) out.add('RESTAURANT');
  if (hasPermission(permissions, 'inventory.read')) out.add('INVENTORY');
  if (hasPermission(permissions, 'spa.appointments.read')) out.add('SPA');
  if (hasPermission(permissions, 'activities.read')) out.add('ACTIVITIES');
  return [...out];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Conversations the user belongs to (rooms joined at connection). */
async function conversationIds(services: Services, tenantId: string, userId: string) {
  const rows = await runWithTenant(tenantId, () =>
    services.db.conversationMember.findMany({
      where: { userId },
      select: { conversationId: true },
    }),
  );
  return rows.map((r) => r.conversationId);
}

async function hrDepartment(services: Services, tenantId: string, userId: string) {
  const emp = await runWithTenant(tenantId, () =>
    services.db.employee.findFirst({
      where: { userId, deletedAt: null },
      select: { department: { select: { code: true } } },
    }),
  );
  return emp?.department?.code;
}

/**
 * Socket.io with the Redis adapter (multi-instance fan-out). Handshake: tenant from the Host
 * header, access token verified, `tid` must match the host's tenant, staff user must exist in
 * that tenant (RLS lookup). Rooms are joined here and nowhere else.
 * Without `httpServer` the instance is emit-only (used by the worker for outbox emissions).
 */
export function createRealtime(services: Services, httpServer?: HttpServer): Realtime {
  const pub: Redis = createRedis(services.config.REDIS_URL);
  const sub: Redis = pub.duplicate();
  const io = new Server<
    Record<string, never>,
    Record<string, (...args: unknown[]) => void>,
    Record<string, never>,
    SocketData
  >({
    adapter: createAdapter(pub, sub, { key: 'hm:sio' }),
    serveClient: false,
    cors: {
      credentials: true,
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (services.config.CORS_ORIGINS.includes(origin.toLowerCase())) return cb(null, true);
        services.tenants.isTenantOrigin(origin).then((ok) => cb(null, ok), cb);
      },
    },
  });

  io.use((socket, next) => {
    (async () => {
      const tenant = await services.tenants.resolveHost(socket.handshake.headers.host ?? '');
      if (!tenant) throw new AppError('NOT_FOUND', undefined, { detail: 'Unknown tenant' });
      const token = handshakeToken(socket);
      if (!token) throw new AppError('UNAUTHENTICATED');
      const claims = await verifyAccessToken(token, {
        secret: services.config.JWT_ACCESS_SECRET,
        issuer: services.config.JWT_ISSUER,
        audience: services.config.JWT_AUDIENCE,
      });
      if (claims.scope === 'platform')
        throw new AppError('FORBIDDEN', 'Platform tokens cannot connect');
      if (claims.tid !== tenant.id) throw new AppError('TENANT_MISMATCH');
      if (await services.revocations.isRevoked(claims.sid)) throw new AppError('UNAUTHENTICATED');

      const joined: string[] = [];
      if (claims.scope === 'staff') {
        const grants = await services.permissions.load(tenant.id, claims.sub, claims.perm_ver);
        if (!grants) throw new AppError('UNAUTHENTICATED', 'User not found or inactive');
        joined.push(rooms.tenant(tenant.id), rooms.user(tenant.id, claims.sub));
        for (const pid of grants.propertyIds) joined.push(rooms.property(tenant.id, pid));
        const depts = new Set(departmentsFromPermissions(grants.permissions));
        const hr = await hrDepartment(services, tenant.id, claims.sub);
        if (hr) depts.add(hr.toUpperCase());
        for (const d of depts) joined.push(rooms.dept(tenant.id, d));
        for (const cid of await conversationIds(services, tenant.id, claims.sub))
          joined.push(rooms.conversation(tenant.id, cid));
      } else {
        joined.push(rooms.guest(tenant.id, claims.sub));
      }
      socket.data = { tenantId: tenant.id, userId: claims.sub, scope: claims.scope, rooms: joined };
    })().then(
      () => next(),
      (err: unknown) =>
        next(
          err instanceof AppError ? socketError(err) : socketError(new AppError('INTERNAL_ERROR')),
        ),
    );
  });

  io.on('connection', (socket) => {
    void socket.join(socket.data.rooms);
    // « Typing » indicator: relayed to the other members only if this socket was put in the room
    // by the server (membership). Nothing a client sends can add it to a room.
    socket.on('typing', (payload: unknown, ack?: unknown) => {
      const reply = typeof ack === 'function' ? (ack as (r: unknown) => void) : () => undefined;
      const id = (payload as { conversationId?: unknown } | undefined)?.conversationId;
      if (socket.data.scope !== 'staff' || typeof id !== 'string' || !UUID_RE.test(id))
        return reply({ ok: false, code: 'BAD_REQUEST' });
      const room = rooms.conversation(socket.data.tenantId, id);
      if (!socket.rooms.has(room)) return reply({ ok: false, code: 'FORBIDDEN' });
      services.tenants
        .subscriptionStatus(socket.data.tenantId)
        .then((status) => {
          // Suspended tenant: read only, nothing is relayed.
          if (status === 'SUSPENDED' || status === 'CANCELLED' || status === 'NONE')
            return reply({ ok: false, code: 'SUBSCRIPTION_SUSPENDED' });
          socket.to(room).emit('conversation.typing', {
            conversationId: id,
            userId: socket.data.userId,
          });
          reply({ ok: true });
        })
        .catch(() => reply({ ok: false, code: 'INTERNAL_ERROR' }));
    });
  });

  if (httpServer) io.attach(httpServer);

  return {
    io,
    emitter: createIoEmitter(io),
    async close() {
      // Attached: closes sockets, adapters and the HTTP server. Emit-only: no engine to close.
      if (httpServer) await io.close();
      else await io.of('/').adapter.close();
      await Promise.allSettled([pub.quit(), sub.quit()]);
    },
  };
}
