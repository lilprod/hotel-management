import type { Prisma, TransactionClient } from '@hm/database';
import type { CommunicationKind } from '@hm/shared';
import type { z } from 'zod';
import { asTx } from './alerts.js';
import { toPage } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { requireGuest } from './service.js';
import type { addCommunicationBody, CommunicationDto, listCommunicationsQuery } from './schemas.js';

type Db = Pick<TransactionClient, 'communication' | 'user' | 'guest'>;

type Row = Prisma.CommunicationGetPayload<object>;

/** Staff names of the rows, in one query. */
async function userNames(db: Pick<TransactionClient, 'user'>, rows: Row[]) {
  const ids = [...new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])))];
  if (!ids.length) return new Map<string, string>();
  const users = await db.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  });
  return new Map(users.map((u) => [u.id, u.name]));
}

export async function toCommunications(
  db: Pick<TransactionClient, 'user'>,
  rows: Row[],
): Promise<CommunicationDto[]> {
  const names = await userNames(db, rows);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as CommunicationKind,
    channel: r.channel,
    direction: r.direction,
    subject: r.subject,
    body: r.body,
    templateCode: r.templateCode,
    occurredAt: (r.sentAt ?? r.createdAt).toISOString(),
    user: r.userId ? { id: r.userId, name: names.get(r.userId) ?? '—' } : null,
  }));
}

/** Last communications of a guest (profile preview). */
export async function recentCommunications(db: Db, guestId: string, take: number) {
  const rows = await db.communication.findMany({
    where: { guestId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
  });
  return toCommunications(db, rows);
}

/** `GET /guests/:id/communications` — journal, newest first, cursor-paginated (OP-32). */
export async function listCommunications(
  ctx: RCtx,
  guestId: string,
  q: z.infer<typeof listCommunicationsQuery>,
) {
  await requireGuest(ctx, guestId);
  const rows = await ctx.db.communication.findMany({
    where: { guestId, ...(q.kind ? { kind: q.kind } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = toPage(rows, q.limit);
  return { items: await toCommunications(asTx(ctx.db), page.items), nextCursor: page.nextCursor };
}

/**
 * `POST /guests/:id/communications` — a note, a call or a special request logged by staff.
 * E-mails / SMS sent by the notifications module are traced by its `deliver` job (kind MESSAGE).
 */
export async function addCommunication(
  ctx: RCtx,
  guestId: string,
  input: z.infer<typeof addCommunicationBody>,
): Promise<CommunicationDto> {
  await requireGuest(ctx, guestId);
  const channel = input.kind === 'CALL' ? 'PHONE' : 'NOTE';
  const direction = input.kind === 'SPECIAL_REQUEST' ? 'INBOUND' : (input.direction ?? 'OUTBOUND');
  const row = await ctx.db.communication.create({
    data: {
      tenantId: ctx.tenantId,
      guestId,
      kind: input.kind,
      channel,
      direction,
      subject: input.subject ?? null,
      body: input.body,
      sentAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
      userId: ctx.actorId,
    },
  });
  await ctx.audit({
    action: 'guest.communication_add',
    entity: 'guest',
    entityId: guestId,
    after: { communicationId: row.id, kind: input.kind },
  });
  return (await toCommunications(asTx(ctx.db), [row]))[0]!;
}
