import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRealtime, rooms, type Realtime } from '../src/realtime/socket.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';

let env: TestEnv;
let http: HttpServer;
let realtime: Realtime;
let emitterEnv: TestEnv;
let emitOnly: Realtime;
let url: string;
let A: TenantFixture;
let B: TenantFixture;
const sockets: Socket[] = [];

function open(host: string, token?: string): Socket {
  const s = connect(url, {
    transports: ['websocket'],
    extraHeaders: { host },
    auth: token ? { token } : {},
    reconnection: false,
    forceNew: true,
  });
  sockets.push(s);
  return s;
}

function connected(s: Socket): Promise<void> {
  return new Promise((resolve, reject) => {
    s.once('connect', () => resolve());
    s.once('connect_error', reject);
  });
}

function refused(s: Socket): Promise<{ code?: string }> {
  return new Promise((resolve, reject) => {
    s.once('connect', () => reject(new Error('should not connect')));
    s.once('connect_error', (err: Error & { data?: { code?: string } }) => resolve(err.data ?? {}));
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  env = createTestEnv();
  A = await createTenantFixture(env.services.admin, { label: 'ra' });
  B = await createTenantFixture(env.services.admin, { label: 'rb' });
  http = createServer();
  realtime = createRealtime(env.services, http);
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  // Second, emit-only instance (as in the worker): broadcasts go through the Redis adapter.
  emitterEnv = createTestEnv();
  emitOnly = createRealtime(emitterEnv.services);
});

afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await emitOnly?.close();
  await realtime?.close();
  await emitterEnv?.close();
  await env?.close();
});

describe('Socket.io isolation', () => {
  it('refuses a connection without token, with a token of another tenant, or on an unknown host', async () => {
    expect((await refused(open(A.host))).code).toBe('UNAUTHENTICATED');
    const tokenB = await mintToken(env.services.config, { sub: B.userId, tid: B.tenantId });
    expect((await refused(open(A.host, tokenB))).code).toBe('TENANT_MISMATCH');
    expect((await refused(open('nope.hm.test', tokenB))).code).toBe('NOT_FOUND');
  });

  it('a tenant A client never receives tenant B emissions', async () => {
    const tokenA = await mintToken(env.services.config, { sub: A.userId, tid: A.tenantId });
    const tokenB = await mintToken(env.services.config, { sub: B.userId, tid: B.tenantId });
    const sa = open(A.host, tokenA);
    const sb = open(B.host, tokenB);
    await Promise.all([connected(sa), connected(sb)]);

    const gotA: unknown[] = [];
    const gotB: unknown[] = [];
    sa.on('ping:test', (d: unknown) => gotA.push(d));
    sb.on('ping:test', (d: unknown) => gotB.push(d));
    // Client-side attempts to reach another room are ignored: rooms are server-side only.
    sa.emit('join', rooms.tenant(B.tenantId));

    const { emitter } = emitOnly;
    emitter.emitToTenant(B.tenantId, 'ping:test', { to: 'B-tenant' });
    emitter.emitToUser(B.tenantId, B.userId, 'ping:test', { to: 'B-user' });
    emitter.emitToProperty(B.tenantId, B.propertyId, 'ping:test', { to: 'B-property' });
    emitter.emitToTenant(A.tenantId, 'ping:test', { to: 'A-tenant' });
    emitter.emitToUser(A.tenantId, A.userId, 'ping:test', { to: 'A-user' });

    for (let i = 0; i < 50 && (gotA.length < 2 || gotB.length < 3); i++) await sleep(20);
    await sleep(100);
    expect(gotA).toEqual([{ to: 'A-tenant' }, { to: 'A-user' }]);
    expect(gotB).toEqual([{ to: 'B-tenant' }, { to: 'B-user' }, { to: 'B-property' }]);
  });

  it('portal clients do not join the staff room', async () => {
    const portal = await mintToken(env.services.config, {
      sub: crypto.randomUUID(),
      tid: A.tenantId,
      scope: 'portal',
    });
    const s = open(A.host, portal);
    await connected(s);
    const got: unknown[] = [];
    s.on('ping:test', (d: unknown) => got.push(d));
    emitOnly.emitter.emitToTenant(A.tenantId, 'ping:test', { staffOnly: true });
    await sleep(200);
    expect(got).toEqual([]);
  });
});

describe('department rooms (t:{tid}:dept:{dept})', () => {
  it('joins housekeeping / maintenance / HR departments server side, per tenant', async () => {
    const { admin, config } = env.services;
    const hkUser = await addUser(admin, A.tenantId, ['housekeeping.read']);
    const mtUser = await addUser(admin, A.tenantId, ['maintenance.read']);
    const noPerm = await addUser(admin, A.tenantId, ['reservations.read']);
    const spaUser = await addUser(admin, A.tenantId, ['reservations.read']);
    const dept = await admin.department.create({
      data: { tenantId: A.tenantId, propertyId: A.propertyId, code: 'SPA', name: 'Spa' },
    });
    await admin.employee.create({
      data: {
        tenantId: A.tenantId,
        userId: spaUser,
        departmentId: dept.id,
        firstName: 'Sp',
        lastName: 'A',
      },
    });
    const bHk = await addUser(admin, B.tenantId, ['housekeeping.read']);
    const tok = (sub: string, tid: string) => mintToken(config, { sub, tid });
    const sockets = {
      hk: open(A.host, await tok(hkUser, A.tenantId)),
      mt: open(A.host, await tok(mtUser, A.tenantId)),
      none: open(A.host, await tok(noPerm, A.tenantId)),
      spa: open(A.host, await tok(spaUser, A.tenantId)),
      bHk: open(B.host, await tok(bHk, B.tenantId)),
    };
    await Promise.all(Object.values(sockets).map(connected));
    const got: Record<string, string[]> = { hk: [], mt: [], none: [], spa: [], bHk: [] };
    for (const [k, s] of Object.entries(sockets))
      s.on('ping:dept', (d: { to: string }) => got[k]!.push(d.to));
    const { emitter } = emitOnly;
    emitter.emitToDepartment(A.tenantId, 'housekeeping', 'ping:dept', { to: 'A-HK' });
    emitter.emitToDepartment(A.tenantId, 'MAINTENANCE', 'ping:dept', { to: 'A-MT' });
    emitter.emitToDepartment(A.tenantId, 'SPA', 'ping:dept', { to: 'A-SPA' });
    emitter.emitToDepartment(B.tenantId, 'HOUSEKEEPING', 'ping:dept', { to: 'B-HK' });
    await sleep(300);
    expect(got.hk).toEqual(['A-HK']);
    expect(got.mt).toEqual(['A-MT']);
    expect(got.spa).toEqual(['A-SPA']);
    expect(got.none).toEqual([]);
    expect(got.bHk).toEqual(['B-HK']);
    expect(rooms.dept(A.tenantId, 'front_desk')).toBe(`t:${A.tenantId}:dept:FRONT_DESK`);
  });
});
