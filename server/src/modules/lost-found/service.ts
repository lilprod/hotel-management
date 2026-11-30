import type { Prisma, TransactionClient } from '@hm/database';
import type { z } from 'zod';
import { formatDay, parseDay } from '../availability/dates.js';
import { loadPropertyDay, requirePermission, settingOf } from '../housekeeping/common.js';
import {
  MAX_PHOTOS,
  deleteImage,
  signedPhotos,
  storeImage,
  type UploadedFile,
} from '../maintenance/files.js';
import { maintenanceSettings } from '../maintenance/settings.js';
import { conflict, invalid, must, pageArgs, toPage } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { now } from '../reservations/context.js';
import type {
  claimBody,
  declareBody,
  disposeBody,
  listQuery,
  returnBody,
  updateBody,
} from './schemas.js';

type In<T extends z.ZodType> = z.output<T>;

const include = {
  room: { select: { number: true } },
  guest: { select: { firstName: true, lastName: true } },
} satisfies Prisma.LostFoundItemInclude;
type Row = Prisma.LostFoundItemGetPayload<{ include: typeof include }>;

const addDaysTo = (day: string, n: number) =>
  formatDay(new Date(parseDay(day).getTime() + n * 86_400_000));

function toItem(r: Row, today: string) {
  const open = r.status === 'FOUND' || r.status === 'CLAIMED';
  const due = r.disposalDueAt ? formatDay(r.disposalDueAt) : null;
  return {
    id: r.id,
    propertyId: r.propertyId,
    roomId: r.roomId,
    roomNumber: r.room?.number ?? null,
    guestId: r.guestId,
    guestName: r.guest ? `${r.guest.firstName} ${r.guest.lastName}`.trim() : null,
    description: r.description,
    foundAt: r.foundAt.toISOString(),
    location: r.location,
    storageLocation: r.storageLocation,
    status: r.status,
    returnedAt: r.returnedAt ? r.returnedAt.toISOString() : null,
    returnedTo: r.returnedTo,
    disposalDueAt: due,
    dueForDisposal: open && !!due && due <= today,
    disposalKind: (r.disposalKind as 'DESTROYED' | 'DONATED' | null) ?? null,
    disposedAt: r.disposedAt ? r.disposedAt.toISOString() : null,
    notes: r.notes,
    photoCount: r.photoFileIds.length,
    createdAt: r.createdAt.toISOString(),
  };
}

async function journal(
  tx: Pick<TransactionClient, 'lostFoundEvent'>,
  ctx: RCtx,
  itemId: string,
  action: string,
  note?: string | null,
) {
  await tx.lostFoundEvent.create({
    data: { tenantId: ctx.tenantId, itemId, action, note: note ?? null, userId: ctx.actorId },
  });
}

async function load(ctx: RCtx, id: string) {
  const r = must(await ctx.db.lostFoundItem.findUnique({ where: { id }, include }), 'Found item');
  const prop = await loadPropertyDay(ctx, r.propertyId);
  return { row: r, prop };
}

async function assertGuest(ctx: RCtx, guestId: string | undefined | null) {
  if (!guestId) return;
  const g = await ctx.db.guest.findFirst({ where: { id: guestId }, select: { id: true } });
  if (!g) throw invalid('guestId', 'Unknown guest', 'not_found');
}

export async function declare(ctx: RCtx, input: In<typeof declareBody>) {
  const prop = await loadPropertyDay(ctx, input.propertyId);
  if (input.roomId) {
    const r = await ctx.db.room.findFirst({
      where: { id: input.roomId, propertyId: prop.id, deletedAt: null },
      select: { id: true },
    });
    if (!r) throw invalid('roomId', 'Unknown room in this property', 'not_found');
  }
  await assertGuest(ctx, input.guestId);
  const days = await settingOf(ctx, maintenanceSettings.lostFoundDisposalDays, prop.id);
  const foundAt = input.foundAt ? new Date(input.foundAt) : now();
  const row = await ctx.db.$transaction(async (tx) => {
    const created = await tx.lostFoundItem.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: prop.id,
        roomId: input.roomId ?? null,
        guestId: input.guestId ?? null,
        description: input.description,
        foundAt,
        location: input.location ?? null,
        storageLocation: input.storageLocation ?? null,
        notes: input.notes ?? null,
        disposalDueAt: parseDay(addDaysTo(formatDay(foundAt), days)),
        createdBy: ctx.actorId,
      },
      include,
    });
    await journal(tx, ctx, created.id, 'DECLARED', input.notes);
    return created;
  });
  await ctx.audit({
    action: 'lost_found.declare',
    entity: 'lost_found_item',
    entityId: row.id,
    after: { description: row.description, roomId: row.roomId },
  });
  return toItem(row, prop.today);
}

export async function list(ctx: RCtx, q: In<typeof listQuery>) {
  const prop = await loadPropertyDay(ctx, q.propertyId);
  const open = { status: { in: ['FOUND', 'CLAIMED'] as ('FOUND' | 'CLAIMED')[] } };
  const dueFilter = { ...open, disposalDueAt: { lte: parseDay(prop.today) } };
  const where: Prisma.LostFoundItemWhereInput = {
    propertyId: prop.id,
    ...(q.status ? { status: q.status } : {}),
    ...(q.guestId ? { guestId: q.guestId } : {}),
    ...(q.roomId ? { roomId: q.roomId } : {}),
    ...(q.q ? { description: { contains: q.q, mode: 'insensitive' } } : {}),
    ...(q.due ? dueFilter : {}),
  };
  const [rows, dueCount] = await Promise.all([
    ctx.db.lostFoundItem.findMany({
      where,
      include,
      orderBy: [{ foundAt: 'desc' }, { id: 'desc' }],
      ...pageArgs(q),
    }),
    ctx.db.lostFoundItem.count({ where: { propertyId: prop.id, ...dueFilter } }),
  ]);
  const page = toPage(rows, q.limit);
  return {
    items: page.items.map((r) => toItem(r, prop.today)),
    nextCursor: page.nextCursor,
    dueCount,
  };
}

export async function get(ctx: RCtx, id: string) {
  const { row, prop } = await load(ctx, id);
  const events = await ctx.db.lostFoundEvent.findMany({
    where: { itemId: id },
    orderBy: [{ at: 'asc' }, { id: 'asc' }],
  });
  const users = await ctx.db.user.findMany({
    where: { id: { in: [...new Set(events.flatMap((e) => (e.userId ? [e.userId] : [])))] } },
    select: { id: true, name: true },
  });
  const names = new Map(users.map((u) => [u.id, u.name]));
  return {
    ...toItem(row, prop.today),
    journal: events.map((e) => ({
      id: e.id,
      action: e.action,
      note: e.note,
      userId: e.userId,
      userName: e.userId ? (names.get(e.userId) ?? null) : null,
      at: e.at.toISOString(),
    })),
    photos: await signedPhotos(ctx, row.photoFileIds),
  };
}

export async function update(ctx: RCtx, id: string, patch: In<typeof updateBody>) {
  const { row, prop } = await load(ctx, id);
  if (row.status === 'RETURNED' || row.status === 'DISPOSED')
    throw conflict('A returned or disposed item cannot be edited');
  if (patch.guestId) await assertGuest(ctx, patch.guestId);
  const next = await ctx.db.$transaction(async (tx) => {
    const u = await tx.lostFoundItem.update({
      where: { id },
      data: {
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.location !== undefined ? { location: patch.location } : {}),
        ...(patch.storageLocation !== undefined ? { storageLocation: patch.storageLocation } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        ...(patch.guestId !== undefined ? { guestId: patch.guestId } : {}),
      },
      include,
    });
    await journal(tx, ctx, id, 'UPDATED', null);
    return u;
  });
  return toItem(next, prop.today);
}

/** A guest says the item is theirs (status CLAIMED, before the restitution). */
export async function claim(ctx: RCtx, id: string, input: In<typeof claimBody>) {
  requirePermission(ctx, 'lost_found.manage');
  const { row, prop } = await load(ctx, id);
  if (row.status !== 'FOUND')
    throw conflict('Only a FOUND item can be claimed', { from: row.status });
  await assertGuest(ctx, input.guestId);
  const next = await ctx.db.$transaction(async (tx) => {
    const u = await tx.lostFoundItem.update({
      where: { id },
      data: { status: 'CLAIMED', ...(input.guestId ? { guestId: input.guestId } : {}) },
      include,
    });
    await journal(tx, ctx, id, 'CLAIMED', input.note);
    return u;
  });
  return toItem(next, prop.today);
}

/** Restitution: the item leaves the stock, linked to the guest record. */
export async function giveBack(ctx: RCtx, id: string, input: In<typeof returnBody>) {
  requirePermission(ctx, 'lost_found.manage');
  const { row, prop } = await load(ctx, id);
  if (row.status !== 'FOUND' && row.status !== 'CLAIMED')
    throw conflict('The item is already returned or disposed', { from: row.status });
  await assertGuest(ctx, input.guestId);
  const next = await ctx.db.$transaction(async (tx) => {
    const u = await tx.lostFoundItem.update({
      where: { id },
      data: {
        status: 'RETURNED',
        returnedAt: now(),
        returnedTo: input.returnedTo,
        ...(input.guestId ? { guestId: input.guestId } : {}),
      },
      include,
    });
    await journal(
      tx,
      ctx,
      id,
      'RETURNED',
      `${input.returnedTo}${input.note ? ` - ${input.note}` : ''}`,
    );
    return u;
  });
  await ctx.audit({
    action: 'lost_found.return',
    entity: 'lost_found_item',
    entityId: id,
    after: { returnedTo: input.returnedTo, guestId: next.guestId },
  });
  return toItem(next, prop.today);
}

/** Destruction or donation, once the retention delay has elapsed (or early, journaled). */
export async function dispose(ctx: RCtx, id: string, input: In<typeof disposeBody>) {
  requirePermission(ctx, 'lost_found.manage');
  const { row, prop } = await load(ctx, id);
  if (row.status !== 'FOUND' && row.status !== 'CLAIMED')
    throw conflict('The item is already returned or disposed', { from: row.status });
  const due = row.disposalDueAt ? formatDay(row.disposalDueAt) : null;
  if (!input.early && due && due > prop.today)
    throw conflict(`The retention delay runs until ${due}`, {
      reason: 'RETENTION_NOT_ELAPSED',
      disposalDueAt: due,
    });
  const next = await ctx.db.$transaction(async (tx) => {
    const u = await tx.lostFoundItem.update({
      where: { id },
      data: { status: 'DISPOSED', disposalKind: input.kind, disposedAt: now() },
      include,
    });
    await journal(
      tx,
      ctx,
      id,
      input.kind,
      `${input.early && due && due > prop.today ? '[early] ' : ''}${input.note ?? ''}`.trim() ||
        null,
    );
    return u;
  });
  await ctx.audit({
    action: 'lost_found.dispose',
    entity: 'lost_found_item',
    entityId: id,
    after: { kind: input.kind, early: input.early },
  });
  return toItem(next, prop.today);
}

export async function addPhoto(ctx: RCtx, id: string, file: UploadedFile) {
  const { row } = await load(ctx, id);
  if (row.photoFileIds.length >= MAX_PHOTOS)
    throw conflict(`At most ${MAX_PHOTOS} photos per item`);
  const stored = await storeImage(ctx, `lost-found/${id}`, file);
  await ctx.db.lostFoundItem.update({
    where: { id },
    data: { photoFileIds: { push: stored.fileId } },
  });
  return stored;
}

export async function removePhoto(ctx: RCtx, id: string, fileId: string) {
  const { row } = await load(ctx, id);
  if (!row.photoFileIds.includes(fileId)) throw must(null, 'Photo');
  await ctx.db.lostFoundItem.update({
    where: { id },
    data: { photoFileIds: row.photoFileIds.filter((p) => p !== fileId) },
  });
  await deleteImage(ctx, fileId);
}
