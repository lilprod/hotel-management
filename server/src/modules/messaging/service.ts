import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@hm/database';
import { MESSAGE_FILE_TYPES, MESSAGING_LIMITS } from '@hm/shared';
import type { z } from 'zod';
import { AppError, notFound } from '../../lib/errors.js';
import { isUniqueViolation } from '../availability/inventory.js';
import { notificationDeps } from '../notifications/deps.js';
import { createNotices } from '../notifications/center.js';
import { conflict, invalid, must } from '../property/common.js';
import { now, type RCtx } from '../reservations/context.js';
import { TX_OPTS } from '../reservations/service.js';
import { PermissionService } from '../../core/permissions.js';
import type {
  addMembersBody,
  createConversationBody,
  editMessageBody,
  listConversationsQuery,
  listMessagesQuery,
  peopleQuery,
  renameBody,
  sendMessageBody,
} from './schemas.js';
import { departmentOfUser, syncDepartmentConversations } from './sync.js';
import { assertServable, queueFileScan } from '../security/file-scan.js';

type Ctx = RCtx;
type In<T extends z.ZodType> = z.infer<T>;

export const MESSAGE_EVENTS = {
  created: 'message.created',
  updated: 'message.updated',
  deleted: 'message.deleted',
  read: 'conversation.read',
  conversationUpdated: 'conversation.updated',
  conversationRemoved: 'conversation.removed',
} as const;

const convInclude = {
  department: { select: { id: true, code: true, name: true } },
  conversationMembers: {
    include: { user: { select: { id: true, name: true, status: true, deletedAt: true } } },
  },
} as const satisfies Prisma.ConversationInclude;
type ConvRow = Prisma.ConversationGetPayload<{ include: typeof convInclude }>;

const allows = (ctx: Ctx, permission: string) => PermissionService.allows(ctx.grants, permission);

function requirePermission(ctx: Ctx, permission: string): void {
  if (!allows(ctx, permission))
    throw new AppError('FORBIDDEN', undefined, {
      detail: `Missing permission ${permission}`,
      meta: { permission },
    });
}

export const directKey = (a: string, b: string) => `d:${[a, b].sort().join(':')}`;

// ───────────────────────────── rate limit ─────────────────────────────

/** Fixed one-minute window per user (Redis, shared by every instance). */
async function consumeSendQuota(ctx: Ctx): Promise<void> {
  const bucket = Math.floor(now().getTime() / 60_000);
  const key = `msg:rate:${ctx.tenantId}:${ctx.userId}:${bucket}`;
  const n = await ctx.services.redis.incr(key);
  if (n === 1) await ctx.services.redis.expire(key, 90);
  if (n > MESSAGING_LIMITS.sendsPerMinute)
    throw new AppError('RATE_LIMITED', 'Too many messages', {
      detail: `At most ${MESSAGING_LIMITS.sendsPerMinute} messages per minute`,
      meta: { retryAfterSeconds: 60 - Math.floor((now().getTime() / 1000) % 60) },
    });
}

// ───────────────────────────── loading & DTOs ─────────────────────────────

/** Conversation of the caller; a non-member (or another tenant, hidden by RLS) gets a 404. */
async function loadMine(ctx: Ctx, id: string): Promise<ConvRow> {
  const row = await ctx.db.conversation.findFirst({
    where: { id, conversationMembers: { some: { userId: ctx.userId } } },
    include: convInclude,
  });
  if (!row) throw notFound('Conversation not found');
  return row;
}

const activeMember = (m: ConvRow['conversationMembers'][number]) =>
  m.user.status === 'ACTIVE' && !m.user.deletedAt;

function titleOf(c: ConvRow, me: string): string {
  if (c.type === 'DEPARTMENT') return c.department?.name ?? c.title ?? '';
  if (c.type === 'DIRECT')
    return c.conversationMembers.find((m) => m.userId !== me)?.user.name ?? c.title ?? '';
  return c.title ?? '';
}

interface LastMessage {
  id: string;
  senderId: string;
  senderName: string;
  body: string | null;
  deleted: boolean;
  hasAttachments: boolean;
  createdAt: string;
}

async function unreadByConversation(ctx: Ctx, rows: ConvRow[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  await Promise.all(
    rows.map(async (c) => {
      const mine = c.conversationMembers.find((m) => m.userId === ctx.userId);
      const n = await ctx.db.message.count({
        where: {
          conversationId: c.id,
          deletedAt: null,
          senderId: { not: ctx.userId },
          ...(mine?.lastReadAt ? { createdAt: { gt: mine.lastReadAt } } : {}),
        },
      });
      out.set(c.id, n);
    }),
  );
  return out;
}

async function toConversations(ctx: Ctx, rows: ConvRow[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const lasts = await ctx.db.message.findMany({
    where: { conversationId: { in: ids } },
    distinct: ['conversationId'],
    orderBy: [{ conversationId: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
    include: { sender: { select: { name: true } } },
  });
  const lastBy = new Map<string, LastMessage>(
    lasts.map((m) => [
      m.conversationId,
      {
        id: m.id,
        senderId: m.senderId,
        senderName: m.sender.name,
        body: m.deletedAt ? null : m.body,
        deleted: !!m.deletedAt,
        hasAttachments: !m.deletedAt && m.fileIds.length > 0,
        createdAt: m.createdAt.toISOString(),
      },
    ]),
  );
  const unread = await unreadByConversation(ctx, rows);
  return rows.map((c) => ({
    id: c.id,
    type: c.type,
    title: titleOf(c, ctx.userId),
    department: c.department,
    createdBy: c.createdBy,
    createdAt: c.createdAt.toISOString(),
    lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
    lastMessage: lastBy.get(c.id) ?? null,
    unread: unread.get(c.id) ?? 0,
    members: c.conversationMembers.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      active: activeMember(m),
      auto: m.auto,
      lastReadAt: m.lastReadAt?.toISOString() ?? null,
    })),
  }));
}

type MessageRow = Prisma.MessageGetPayload<{ include: { sender: { select: { name: true } } } }>;

async function toMessages(ctx: Ctx, rows: MessageRow[]) {
  const fileIds = [...new Set(rows.filter((r) => !r.deletedAt).flatMap((r) => r.fileIds))];
  const files = fileIds.length
    ? await ctx.db.file.findMany({ where: { id: { in: fileIds } } })
    : [];
  const byId = new Map(files.map((f) => [f.id, f]));
  return rows.map((m) => ({
    id: m.id,
    conversationId: m.conversationId,
    senderId: m.senderId,
    senderName: m.sender.name,
    // A deleted message is never served again: no text, no files.
    body: m.deletedAt ? null : m.body,
    deleted: !!m.deletedAt,
    editedAt: m.editedAt?.toISOString() ?? null,
    createdAt: m.createdAt.toISOString(),
    mentionIds: m.deletedAt ? [] : m.mentionIds,
    attachments: m.deletedAt
      ? []
      : m.fileIds.flatMap((id) => {
          const f = byId.get(id);
          return f
            ? [{ id, name: f.originalName ?? 'file', mimeType: f.mime, sizeBytes: Number(f.size) }]
            : [];
        }),
  }));
}

const withSender = { sender: { select: { name: true } } } as const;

async function dtoOf(ctx: Ctx, id: string) {
  const row = must(
    await ctx.db.message.findFirst({ where: { id }, include: withSender }),
    'Message',
  );
  return (await toMessages(ctx, [row]))[0]!;
}

// ───────────────────────────── realtime ─────────────────────────────

function emitConversation(ctx: Ctx, c: ConvRow | { id: string }, memberIds: readonly string[]) {
  const rt = ctx.services.realtime;
  if (!rt) return;
  for (const uid of new Set(memberIds))
    rt.emitToUser(ctx.tenantId, uid, MESSAGE_EVENTS.conversationUpdated, {
      conversationId: c.id,
    });
}

const memberIdsOf = (c: ConvRow) => c.conversationMembers.map((m) => m.userId);

// ───────────────────────────── conversations ─────────────────────────────

/** Makes sure the caller belongs to the conversation of their department (repairs a missed sync). */
async function ensureMyDepartment(ctx: Ctx): Promise<void> {
  const dept = await departmentOfUser(ctx.db, ctx.userId);
  if (dept) await syncDepartmentConversations(ctx, [dept]);
}

export async function listConversations(ctx: Ctx, q: In<typeof listConversationsQuery>) {
  await ensureMyDepartment(ctx);
  const term = q.q?.trim();
  const rows = await ctx.db.conversation.findMany({
    where: {
      conversationMembers: { some: { userId: ctx.userId } },
      ...(term
        ? {
            OR: [
              { title: { contains: term, mode: 'insensitive' } },
              { department: { is: { name: { contains: term, mode: 'insensitive' } } } },
              {
                type: 'DIRECT',
                conversationMembers: {
                  some: {
                    userId: { not: ctx.userId },
                    user: { is: { name: { contains: term, mode: 'insensitive' } } },
                  },
                },
              },
              {
                messages: {
                  some: { deletedAt: null, body: { contains: term, mode: 'insensitive' } },
                },
              },
            ],
          }
        : {}),
    },
    orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
    take: q.limit,
    include: convInclude,
  });
  return { items: await toConversations(ctx, rows) };
}

export async function getConversation(ctx: Ctx, id: string) {
  return (await toConversations(ctx, [await loadMine(ctx, id)]))[0]!;
}

export async function unreadSummary(ctx: Ctx) {
  const rows = await ctx.db.conversation.findMany({
    where: { conversationMembers: { some: { userId: ctx.userId } } },
    include: convInclude,
  });
  const unread = await unreadByConversation(ctx, rows);
  let total = 0;
  let conversations = 0;
  for (const n of unread.values()) {
    total += n;
    if (n) conversations += 1;
  }
  return { unread: total, conversations };
}

/** Active accounts of the tenant that can be added to a conversation. */
async function assertActiveUsers(ctx: Ctx, userIds: readonly string[], path: string) {
  const ids = [...new Set(userIds)];
  const users = await ctx.db.user.findMany({
    where: { id: { in: ids }, status: 'ACTIVE', deletedAt: null },
    select: { id: true },
  });
  if (users.length !== ids.length)
    throw invalid(path, 'Every member must be an active user of the establishment', 'invalid_user');
  return ids;
}

export async function createConversation(ctx: Ctx, input: In<typeof createConversationBody>) {
  requirePermission(ctx, 'messaging.send');
  if (input.type === 'DIRECT') return openDirect(ctx, input.userId);

  const memberIds = await assertActiveUsers(ctx, [...input.memberIds, ctx.userId], 'memberIds');
  if (memberIds.length > MESSAGING_LIMITS.groupMembersMax)
    throw invalid('memberIds', 'Too many members');
  const row = await ctx.db.conversation.create({
    data: {
      tenantId: ctx.tenantId,
      type: 'GROUP',
      title: input.title,
      createdBy: ctx.userId,
      conversationMembers: {
        create: memberIds.map((userId) => ({
          tenantId: ctx.tenantId,
          userId,
          lastReadAt: now(),
        })),
      },
    },
    include: convInclude,
  });
  for (const uid of memberIds) ctx.services.realtime?.joinConversation?.(ctx.tenantId, row.id, uid);
  emitConversation(ctx, row, memberIds);
  await ctx.audit({
    action: 'messaging.group_create',
    entity: 'conversation',
    entityId: row.id,
    after: { title: input.title, members: memberIds.length },
  });
  return (await toConversations(ctx, [row]))[0]!;
}

/** Returns the one DIRECT conversation of the pair, creating it on first use. */
async function openDirect(ctx: Ctx, otherId: string) {
  if (otherId === ctx.userId) throw invalid('userId', 'You cannot message yourself');
  await assertActiveUsers(ctx, [otherId], 'userId');
  const key = directKey(ctx.userId, otherId);
  const existing = await ctx.db.conversation.findFirst({
    where: { uniqueKey: key },
    include: convInclude,
  });
  if (existing) return (await toConversations(ctx, [existing]))[0]!;
  try {
    const row = await ctx.db.conversation.create({
      data: {
        tenantId: ctx.tenantId,
        type: 'DIRECT',
        uniqueKey: key,
        createdBy: ctx.userId,
        conversationMembers: {
          create: [ctx.userId, otherId].map((userId) => ({
            tenantId: ctx.tenantId,
            userId,
            lastReadAt: now(),
          })),
        },
      },
      include: convInclude,
    });
    for (const uid of [ctx.userId, otherId])
      ctx.services.realtime?.joinConversation?.(ctx.tenantId, row.id, uid);
    emitConversation(ctx, row, [ctx.userId, otherId]);
    return (await toConversations(ctx, [row]))[0]!;
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // Both people opened the conversation at the same time: the other request won.
    const winner = must(
      await ctx.db.conversation.findFirst({ where: { uniqueKey: key }, include: convInclude }),
      'Conversation',
    );
    return (await toConversations(ctx, [winner]))[0]!;
  }
}

export async function renameConversation(ctx: Ctx, id: string, input: In<typeof renameBody>) {
  requirePermission(ctx, 'messaging.manage');
  const c = await loadMine(ctx, id);
  if (c.type !== 'GROUP') throw conflict('Only a group can be renamed');
  const row = await ctx.db.conversation.update({
    where: { id },
    data: { title: input.title },
    include: convInclude,
  });
  emitConversation(ctx, row, memberIdsOf(row));
  await ctx.audit({
    action: 'messaging.group_rename',
    entity: 'conversation',
    entityId: id,
    before: { title: c.title },
    after: { title: input.title },
  });
  return (await toConversations(ctx, [row]))[0]!;
}

export async function addMembers(ctx: Ctx, id: string, input: In<typeof addMembersBody>) {
  requirePermission(ctx, 'messaging.manage');
  const c = await loadMine(ctx, id);
  if (c.type === 'DIRECT') throw conflict('A direct conversation has exactly two members');
  const ids = await assertActiveUsers(ctx, input.userIds, 'userIds');
  const present = new Set(memberIdsOf(c));
  const add = ids.filter((u) => !present.has(u));
  if (present.size + add.length > MESSAGING_LIMITS.groupMembersMax)
    throw invalid('userIds', 'Too many members');
  if (add.length)
    await ctx.db.conversationMember.createMany({
      data: add.map((userId) => ({
        tenantId: ctx.tenantId,
        conversationId: id,
        userId,
        lastReadAt: now(),
      })),
      skipDuplicates: true,
    });
  for (const uid of add) ctx.services.realtime?.joinConversation?.(ctx.tenantId, id, uid);
  const row = await loadMine(ctx, id);
  emitConversation(ctx, row, memberIdsOf(row));
  if (add.length)
    await ctx.audit({
      action: 'messaging.members_add',
      entity: 'conversation',
      entityId: id,
      after: { userIds: add },
    });
  return (await toConversations(ctx, [row]))[0]!;
}

export async function removeMember(ctx: Ctx, id: string, userId: string) {
  requirePermission(ctx, 'messaging.manage');
  const c = await loadMine(ctx, id);
  if (c.type === 'DIRECT') throw conflict('A direct conversation has exactly two members');
  const target = c.conversationMembers.find((m) => m.userId === userId);
  if (!target) throw notFound('Member not found');
  if (target.auto)
    throw conflict('Members of a department follow its staff: change the employee file instead', {
      reason: 'AUTO_MEMBER',
    });
  await ctx.db.conversationMember.deleteMany({ where: { conversationId: id, userId } });
  ctx.services.realtime?.leaveConversation?.(ctx.tenantId, id, userId);
  ctx.services.realtime?.emitToUser(ctx.tenantId, userId, MESSAGE_EVENTS.conversationRemoved, {
    conversationId: id,
  });
  const row = await loadMine(ctx, id);
  emitConversation(ctx, row, memberIdsOf(row));
  await ctx.audit({
    action: 'messaging.member_remove',
    entity: 'conversation',
    entityId: id,
    after: { userId },
  });
  return (await toConversations(ctx, [row]))[0]!;
}

/** People of the establishment the caller can write to or mention. */
export async function people(ctx: Ctx, q: In<typeof peopleQuery>) {
  const users = await ctx.db.user.findMany({
    where: {
      status: 'ACTIVE',
      deletedAt: null,
      id: { not: ctx.userId },
      ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}),
    },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: q.limit,
    select: {
      id: true,
      name: true,
      employee: { select: { position: true, department: { select: { code: true, name: true } } } },
    },
  });
  return {
    items: users.map((u) => ({
      id: u.id,
      name: u.name,
      position: u.employee?.position ?? null,
      department: u.employee?.department ?? null,
    })),
  };
}

// ───────────────────────────── messages ─────────────────────────────

export async function listMessages(ctx: Ctx, id: string, q: In<typeof listMessagesQuery>) {
  const conv = await loadMine(ctx, id);
  // Cursor = id of the oldest message loaded; order is (createdAt, id) so it never depends on how ids were generated.
  const anchor = q.before
    ? await ctx.db.message.findFirst({
        where: { id: q.before, conversationId: id },
        select: { id: true, createdAt: true },
      })
    : null;
  const rows = await ctx.db.message.findMany({
    where: {
      conversationId: id,
      ...(anchor
        ? {
            OR: [
              { createdAt: { lt: anchor.createdAt } },
              { createdAt: anchor.createdAt, id: { lt: anchor.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
    include: withSender,
  });
  const hasMore = rows.length > q.limit;
  const page = (hasMore ? rows.slice(0, q.limit) : rows).reverse();
  return {
    items: await toMessages(ctx, page),
    nextCursor: hasMore ? (page[0]?.id ?? null) : null,
    // Receipts: a message is read by a member whose `lastReadAt` is not before its date.
    reads: conv.conversationMembers.map((m) => ({
      userId: m.userId,
      lastReadAt: m.lastReadAt?.toISOString() ?? null,
    })),
  };
}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8,
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  'image/webp': (b) =>
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP',
  'application/pdf': (b) => b.subarray(0, 4).toString('latin1') === '%PDF',
};

export interface UploadedFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

const keyMarker = (conversationId: string) => `messaging/${conversationId}/`;

/** Stores an image or PDF for a later message of the conversation (virus scan: later lot). */
export async function uploadAttachment(ctx: Ctx, id: string, file: UploadedFile | undefined) {
  await loadMine(ctx, id);
  if (!file) throw invalid('file', 'A file is required', 'required');
  const type = file.mimetype;
  if (!(MESSAGE_FILE_TYPES as readonly string[]).includes(type))
    throw invalid('file', 'Only images (JPEG, PNG, WebP) and PDF are accepted', 'invalid_type');
  if (
    file.size > MESSAGING_LIMITS.fileMaxBytes ||
    file.buffer.length > MESSAGING_LIMITS.fileMaxBytes
  )
    throw invalid('file', 'The file is too large', 'too_big');
  if (!MAGIC[type]?.(file.buffer))
    throw invalid('file', 'File content does not match its declared type', 'invalid_type');
  const { storage } = notificationDeps(ctx.services);
  const stored = await storage.put({
    key: `messaging/${id}/${randomUUID()}.${EXT[type]}`,
    body: file.buffer,
    contentType: type,
    fileName: file.originalname.slice(0, 200),
  });
  const row = await ctx.db.file.create({
    data: {
      tenantId: ctx.tenantId,
      key: stored.key,
      originalName: file.originalname.slice(0, 200),
      mime: type,
      size: BigInt(stored.size),
      checksum: createHash('sha256').update(file.buffer).digest('hex'),
      isSensitive: false,
      scanStatus: 'PENDING',
      createdBy: ctx.userId,
    },
  });
  await queueFileScan(ctx.services, row.id);
  return { id: row.id, name: row.originalName, mimeType: row.mime, sizeBytes: stored.size };
}

async function assertAttachable(ctx: Ctx, conversationId: string, fileIds: readonly string[]) {
  if (!fileIds.length) return;
  const ids = [...new Set(fileIds)];
  const files = await ctx.db.file.findMany({ where: { id: { in: ids } } });
  const ok =
    files.length === ids.length &&
    files.every((f) => f.createdBy === ctx.userId && f.key.includes(keyMarker(conversationId)));
  if (!ok)
    throw invalid(
      'fileIds',
      'Unknown attachment: upload it to this conversation first',
      'invalid_file',
    );
  const used = await ctx.db.message.findFirst({
    where: { fileIds: { hasSome: ids } },
    select: { id: true },
  });
  if (used) throw invalid('fileIds', 'An attachment can be sent once', 'invalid_file');
}

const snippet = (s: string) => (s.length > 140 ? `${s.slice(0, 137)}...` : s);

export async function sendMessage(ctx: Ctx, id: string, input: In<typeof sendMessageBody>) {
  requirePermission(ctx, 'messaging.send');
  const conv = await loadMine(ctx, id);
  await consumeSendQuota(ctx);
  await assertAttachable(ctx, id, input.fileIds);

  const memberIds = memberIdsOf(conv);
  const active = new Set(conv.conversationMembers.filter(activeMember).map((m) => m.userId));
  const mentions = [...new Set(input.mentionIds)].filter((u) => u !== ctx.userId);
  if (mentions.some((u) => !active.has(u)))
    throw invalid(
      'mentionIds',
      'A mentioned person must be a member of the conversation',
      'invalid_user',
    );

  const sender = must(
    await ctx.db.user.findFirst({ where: { id: ctx.userId }, select: { name: true } }),
    'User',
  );
  const title = titleOf(conv, ctx.userId);
  const created = await ctx.db.$transaction(async (tx) => {
    const m = await tx.message.create({
      data: {
        tenantId: ctx.tenantId,
        conversationId: id,
        senderId: ctx.userId,
        body: input.body.trim(),
        fileIds: input.fileIds,
        mentionIds: mentions,
      },
    });
    await tx.conversation.update({ where: { id }, data: { lastMessageAt: m.createdAt } });
    // The author has read their own message.
    await tx.conversationMember.updateMany({
      where: { conversationId: id, userId: ctx.userId },
      data: { lastReadAt: m.createdAt },
    });
    if (mentions.length)
      await createNotices(
        tx,
        mentions.map((userId) => ({
          tenantId: ctx.tenantId,
          userId,
          type: 'messaging.mention',
          title:
            conv.type === 'DIRECT'
              ? `${sender.name} vous a mentionné`
              : `${sender.name} vous a mentionné dans ${title}`,
          body: snippet(input.body.trim()),
          link: `/messages?c=${id}`,
        })),
      );
    return m;
  }, TX_OPTS);

  const dto = await dtoOf(ctx, created.id);
  const rt = ctx.services.realtime;
  rt?.emitToConversation?.(ctx.tenantId, id, MESSAGE_EVENTS.created, dto);
  emitConversation(ctx, conv, memberIds);
  return dto;
}

async function loadOwnMessage(ctx: Ctx, messageId: string) {
  const m = must(await ctx.db.message.findFirst({ where: { id: messageId } }), 'Message');
  // A message of a conversation the caller is not a member of does not exist for them.
  await loadMine(ctx, m.conversationId);
  if (m.senderId !== ctx.userId)
    throw new AppError('FORBIDDEN', undefined, { detail: 'Only the author can change a message' });
  if (m.deletedAt) throw notFound('Message not found');
  return m;
}

export async function editMessage(ctx: Ctx, messageId: string, input: In<typeof editMessageBody>) {
  requirePermission(ctx, 'messaging.send');
  const m = await loadOwnMessage(ctx, messageId);
  const ageMin = (now().getTime() - m.createdAt.getTime()) / 60_000;
  if (ageMin > MESSAGING_LIMITS.editWindowMinutes)
    throw conflict(`A message can be edited for ${MESSAGING_LIMITS.editWindowMinutes} minutes`, {
      reason: 'EDIT_WINDOW_EXPIRED',
    });
  await ctx.db.message.update({
    where: { id: messageId },
    data: { body: input.body.trim(), editedAt: now() },
  });
  const dto = await dtoOf(ctx, messageId);
  ctx.services.realtime?.emitToConversation?.(
    ctx.tenantId,
    m.conversationId,
    MESSAGE_EVENTS.updated,
    dto,
  );
  // The audit trail keeps the fact and the size, never the content.
  await ctx.audit({
    action: 'messaging.message_edit',
    entity: 'message',
    entityId: messageId,
    after: { conversationId: m.conversationId, length: input.body.trim().length },
  });
  return dto;
}

/** Logical deletion by the author: the row stays, its content is never served again. */
export async function deleteMessage(ctx: Ctx, messageId: string) {
  requirePermission(ctx, 'messaging.send');
  const m = await loadOwnMessage(ctx, messageId);
  await ctx.db.message.update({
    where: { id: messageId },
    data: { deletedAt: now(), deletedBy: ctx.userId },
  });
  const dto = await dtoOf(ctx, messageId);
  const rt = ctx.services.realtime;
  rt?.emitToConversation?.(ctx.tenantId, m.conversationId, MESSAGE_EVENTS.deleted, dto);
  const members = await ctx.db.conversationMember.findMany({
    where: { conversationId: m.conversationId },
    select: { userId: true },
  });
  for (const { userId } of members)
    rt?.emitToUser(ctx.tenantId, userId, MESSAGE_EVENTS.conversationUpdated, {
      conversationId: m.conversationId,
    });
  await ctx.audit({
    action: 'messaging.message_delete',
    entity: 'message',
    entityId: messageId,
    after: { conversationId: m.conversationId, attachments: m.fileIds.length },
  });
  return dto;
}

/** Marks the whole conversation as read by the caller (read receipts, unread badge). */
export async function markRead(ctx: Ctx, id: string) {
  await loadMine(ctx, id);
  const at = new Date();
  await ctx.db.conversationMember.updateMany({
    where: { conversationId: id, userId: ctx.userId },
    data: { lastReadAt: at },
  });
  const rt = ctx.services.realtime;
  rt?.emitToConversation?.(ctx.tenantId, id, MESSAGE_EVENTS.read, {
    conversationId: id,
    userId: ctx.userId,
    lastReadAt: at.toISOString(),
  });
  // Other tabs of the same user refresh their badge.
  rt?.emitToUser(ctx.tenantId, ctx.userId, MESSAGE_EVENTS.conversationUpdated, {
    conversationId: id,
  });
  return { conversationId: id, unread: 0, lastReadAt: at.toISOString() };
}

/** Signed URL (5 minutes) of an attachment, after the membership check; deleted messages serve nothing. */
export async function attachmentUrl(ctx: Ctx, fileId: string) {
  const m = await ctx.db.message.findFirst({
    where: {
      fileIds: { has: fileId },
      deletedAt: null,
      conversation: { is: { conversationMembers: { some: { userId: ctx.userId } } } },
    },
    select: { id: true },
  });
  if (!m) throw notFound('Attachment not found');
  const f = must(await ctx.db.file.findFirst({ where: { id: fileId } }), 'Attachment');
  await assertServable(ctx.services, f);
  const { storage } = notificationDeps(ctx.services);
  return { id: f.id, name: f.originalName, url: await storage.signedUrl(f.key) };
}
