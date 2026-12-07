import type { Prisma, TransactionClient } from '@hm/database';
import { DEFAULT_MAINTENANCE_SLA_HOURS, type MaintenancePriority } from '@hm/shared';
import type { z } from 'zod';
import { PermissionService } from '../../core/permissions.js';
import { forbidden } from '../../lib/errors.js';
import { formatDay, parseDay } from '../availability/dates.js';
import { staffWith, loadPropertyDay, settingOf, withPresence } from '../housekeeping/common.js';
import { createNotices } from '../notifications/center.js';
import { publishGuestRequestStatus } from '../portal/events.js';
import { conflict, invalid, must, pageArgs, toPage } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { now } from '../reservations/context.js';
import { MAINTENANCE_EVENTS, publishRequestEvent } from './events.js';
import { MAX_PHOTOS, deleteImage, signedPhotos, storeImage, type UploadedFile } from './files.js';
import type {
  assignBody,
  completeWorkOrderBody,
  createAssetBody,
  createRequestBody,
  historyQuery,
  listAssetsQuery,
  listRequestsQuery,
  listWorkOrdersQuery,
  updateAssetBody,
  updateRequestBody,
  updateWorkOrderBody,
} from './schemas.js';
import { maintenanceSettings } from './settings.js';

type In<T extends z.ZodType> = z.output<T>;
export const TX_OPTS = { maxWait: 20_000, timeout: 30_000 };

export const OPEN_STATUSES = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD'] as const;
const CLOSED_STATUSES = ['RESOLVED', 'CLOSED', 'CANCELLED'] as const;

/** Request status machine. */
export const REQUEST_TRANSITIONS: Record<string, readonly string[]> = {
  OPEN: ['ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CANCELLED'],
  ASSIGNED: ['OPEN', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CANCELLED'],
  IN_PROGRESS: ['ASSIGNED', 'ON_HOLD', 'RESOLVED', 'CANCELLED'],
  ON_HOLD: ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED'],
  RESOLVED: ['CLOSED', 'IN_PROGRESS'],
  CLOSED: [],
  CANCELLED: [],
};

export async function slaDueAt(
  ctx: RCtx,
  propertyId: string,
  priority: MaintenancePriority,
  from: Date = now(),
): Promise<Date> {
  const sla = await settingOf(ctx, maintenanceSettings.slaHours, propertyId);
  const h = sla[priority] ?? DEFAULT_MAINTENANCE_SLA_HOURS[priority];
  return new Date(from.getTime() + h * 3_600_000);
}

// ───────────────────────────── stock hook (lot L12) ─────────────────────────────

export interface PartLine {
  label: string;
  quantity: number;
  unitCost: number;
  stockItemId?: string | undefined;
}

export type PartsConsumer = (
  ctx: RCtx,
  tx: TransactionClient,
  workOrder: { id: string; requestId: string; propertyId: string },
  parts: readonly PartLine[],
) => Promise<void>;

let partsConsumer: PartsConsumer | null = null;
/**
 * Hook of the stock lot (L12): called inside the completion transaction with the parts that
 * reference a `stockItemId`, to post the matching stock movements. No stock logic lives here.
 */
export function setPartsConsumer(fn: PartsConsumer | null): void {
  partsConsumer = fn;
}

// ───────────────────────────── DTOs ─────────────────────────────

const requestInclude = {
  room: { select: { number: true } },
  asset: { select: { name: true } },
  assignedTo: { select: { name: true } },
  guestRequests: { select: { id: true } },
} satisfies Prisma.MaintenanceRequestInclude;
type RequestRow = Prisma.MaintenanceRequestGetPayload<{ include: typeof requestInclude }>;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toRequest(r: RequestRow, at: Date) {
  const open = (OPEN_STATUSES as readonly string[]).includes(r.status);
  return {
    id: r.id,
    propertyId: r.propertyId,
    roomId: r.roomId,
    roomNumber: r.room?.number ?? null,
    assetId: r.assetId,
    assetName: r.asset?.name ?? null,
    location: r.location,
    assignedToId: r.assignedToId,
    assignedToName: r.assignedTo?.name ?? null,
    source: r.source,
    title: r.title,
    description: r.description,
    priority: r.priority,
    status: r.status,
    blocksRoom: r.blocksRoom,
    photoCount: r.photos.length,
    dueAt: iso(r.dueAt),
    overdue: open && !!r.dueAt && r.dueAt.getTime() < at.getTime(),
    resolvedAt: iso(r.resolvedAt),
    createdAt: r.createdAt.toISOString(),
    guestRequestIds: r.guestRequests.map((g) => g.id),
  };
}

const woInclude = {
  assignedTo: { select: { name: true } },
  request: {
    select: { title: true, priority: true, propertyId: true, room: { select: { number: true } } },
  },
} satisfies Prisma.WorkOrderInclude;
type WoRow = Prisma.WorkOrderGetPayload<{ include: typeof woInclude }>;

function toWorkOrder(w: WoRow, at: Date) {
  const open = w.status === 'OPEN' || w.status === 'IN_PROGRESS';
  return {
    id: w.id,
    requestId: w.requestId,
    requestTitle: w.request.title,
    roomNumber: w.request.room?.number ?? null,
    priority: w.request.priority,
    status: w.status,
    assignedToId: w.assignedToId,
    assignedToName: w.assignedTo?.name ?? null,
    startedAt: iso(w.startedAt),
    completedAt: iso(w.completedAt),
    laborMinutes: w.laborMinutes,
    dueAt: iso(w.dueAt),
    overdue: open && !!w.dueAt && w.dueAt.getTime() < at.getTime(),
    parts: (w.parts as unknown as PartLine[]) ?? [],
    partsCost: Number(w.partsCost),
    resolution: w.resolution,
    createdAt: w.createdAt.toISOString(),
  };
}

export const partsTotal = (parts: readonly PartLine[]): number =>
  parts.reduce((s, p) => s + p.quantity * p.unitCost, 0);

// ───────────────────────────── requests ─────────────────────────────

async function loadRequestRow(ctx: RCtx, id: string): Promise<RequestRow> {
  const r = must(
    await ctx.db.maintenanceRequest.findUnique({ where: { id }, include: requestInclude }),
    'Maintenance request',
  );
  await loadPropertyDay(ctx, r.propertyId);
  return r;
}

async function assertTarget(
  ctx: RCtx,
  propertyId: string,
  roomId: string | undefined,
  assetId: string | undefined,
) {
  if (roomId) {
    const room = await ctx.db.room.findFirst({
      where: { id: roomId, propertyId, deletedAt: null },
      select: { id: true },
    });
    if (!room) throw invalid('roomId', 'Unknown room in this property', 'not_found');
  }
  if (assetId) {
    const asset = await ctx.db.asset.findFirst({
      where: { id: assetId, propertyId, deletedAt: null },
      select: { id: true },
    });
    if (!asset) throw invalid('assetId', 'Unknown equipment in this property', 'not_found');
  }
}

export interface CreateOptions {
  source?: 'STAFF' | 'GUEST' | 'AUTO' | 'PREVENTIVE';
  blocksRoom?: boolean;
  preventivePlanId?: string;
  preventiveDueDate?: Date;
}

/** Creates a request inside an open transaction (also used by blocks, preventive, portal). */
export async function createRequestTx(
  tx: TransactionClient,
  ctx: RCtx,
  input: In<typeof createRequestBody>,
  dueAt: Date,
  opts: CreateOptions = {},
) {
  const row = await tx.maintenanceRequest.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: input.propertyId,
      roomId: input.roomId ?? null,
      assetId: input.assetId ?? null,
      location: input.location ?? null,
      title: input.title,
      description: input.description ?? null,
      priority: input.priority,
      source: opts.source ?? 'STAFF',
      blocksRoom: opts.blocksRoom ?? false,
      dueAt,
      createdBy: ctx.actorId,
      ...(opts.preventivePlanId ? { preventivePlanId: opts.preventivePlanId } : {}),
      ...(opts.preventiveDueDate ? { preventiveDueDate: opts.preventiveDueDate } : {}),
    },
    include: requestInclude,
  });
  const ev = {
    propertyId: row.propertyId,
    requestId: row.id,
    roomId: row.roomId,
    roomNumber: row.room?.number ?? null,
    title: row.title,
    priority: row.priority,
    status: row.status,
  };
  await publishRequestEvent(tx, MAINTENANCE_EVENTS.requestCreated, ev);
  if (row.priority === 'URGENT') await raiseUrgent(tx, ctx, ev);
  return row;
}

/** Urgent: realtime to maintenance + reception, and an in-app notification to the technicians. */
async function raiseUrgent(
  tx: TransactionClient,
  ctx: RCtx,
  ev: Parameters<typeof publishRequestEvent>[2],
) {
  await publishRequestEvent(tx, MAINTENANCE_EVENTS.urgent, ev);
  const people = await staffWith(ctx, ev.propertyId, 'maintenance.update');
  if (!people.length) return;
  await createNotices(
    tx,
    people.map((p) => ({
      tenantId: ctx.tenantId,
      userId: p.id,
      type: 'maintenance.urgent',
      title: ev.roomNumber ? `${ev.title} (${ev.roomNumber})` : ev.title,
      body: null,
      link: '/maintenance',
    })),
  );
}

export async function createRequest(
  ctx: RCtx,
  input: In<typeof createRequestBody>,
  opts: CreateOptions = {},
) {
  await loadPropertyDay(ctx, input.propertyId);
  await assertTarget(ctx, input.propertyId, input.roomId, input.assetId);
  const dueAt = await slaDueAt(ctx, input.propertyId, input.priority);
  const row = await ctx.db.$transaction(
    (tx) => createRequestTx(tx, ctx, input, dueAt, opts),
    TX_OPTS,
  );
  await ctx.audit({
    action: 'maintenance.request_create',
    entity: 'maintenance_request',
    entityId: row.id,
    after: { title: row.title, priority: row.priority, roomId: row.roomId },
  });
  return toRequest(row, now());
}

export async function listRequests(ctx: RCtx, q: In<typeof listRequestsQuery>) {
  await loadPropertyDay(ctx, q.propertyId);
  const status = q.status
    ? { status: q.status }
    : q.scope === 'open'
      ? { status: { in: [...OPEN_STATUSES] } }
      : q.scope === 'closed'
        ? { status: { in: [...CLOSED_STATUSES] } }
        : {};
  const rows = await ctx.db.maintenanceRequest.findMany({
    where: {
      propertyId: q.propertyId,
      ...status,
      ...(q.priority ? { priority: q.priority } : {}),
      ...(q.roomId ? { roomId: q.roomId } : {}),
      ...(q.assetId ? { assetId: q.assetId } : {}),
      ...(q.assignedToId ? { assignedToId: q.assignedToId } : {}),
      ...(q.mine
        ? {
            OR: [
              { assignedToId: ctx.userId },
              { workOrders: { some: { assignedToId: ctx.userId } } },
            ],
          }
        : {}),
    },
    include: requestInclude,
    orderBy: [{ priority: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
    ...pageArgs(q),
  });
  const at = now();
  const page = toPage(rows, q.limit);
  return { items: page.items.map((r) => toRequest(r, at)), nextCursor: page.nextCursor };
}

export async function getRequest(ctx: RCtx, id: string) {
  const r = await loadRequestRow(ctx, id);
  const at = now();
  const wos = await ctx.db.workOrder.findMany({
    where: { requestId: id },
    include: woInclude,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return {
    ...toRequest(r, at),
    workOrders: wos.map((w) => toWorkOrder(w, at)),
    photos: await signedPhotos(ctx, r.photos),
  };
}

/** Linked guest requests follow the maintenance request (portal feedback). */
async function syncGuestRequests(tx: TransactionClient, requestId: string, status: string) {
  const to =
    status === 'RESOLVED' || status === 'CLOSED'
      ? 'DONE'
      : status === 'CANCELLED'
        ? 'CANCELLED'
        : status === 'IN_PROGRESS' || status === 'ASSIGNED'
          ? 'IN_PROGRESS'
          : null;
  if (!to) return;
  await tx.guestRequest.updateMany({
    where: { maintenanceRequestId: requestId, status: { in: ['OPEN', 'IN_PROGRESS'] } },
    data: { status: to },
  });
  // The guest follows the request live on the portal (room joined server side).
  await publishGuestRequestStatus(tx, { maintenanceRequestId: requestId });
}

/** Moves a request to `to` inside a transaction (the state machine is enforced here). */
async function transitionTx(
  tx: TransactionClient,
  ctx: RCtx,
  r: RequestRow,
  to: string,
  extra: Prisma.MaintenanceRequestUncheckedUpdateInput = {},
) {
  if (r.status !== to) {
    if (!(REQUEST_TRANSITIONS[r.status] ?? []).includes(to))
      throw conflict(`Transition ${r.status} → ${to} is not allowed`, {
        reason: 'INVALID_TRANSITION',
        from: r.status,
        to,
      });
    if (to === 'RESOLVED') {
      const open = await tx.workOrder.count({
        where: { requestId: r.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      });
      if (open)
        throw conflict('Complete or cancel the open work orders first', {
          reason: 'OPEN_WORK_ORDERS',
        });
    }
  }
  const row = await tx.maintenanceRequest.update({
    where: { id: r.id },
    data: {
      status: to as never,
      ...(to === 'RESOLVED' ? { resolvedAt: now() } : {}),
      ...(r.status === 'RESOLVED' && to === 'IN_PROGRESS' ? { resolvedAt: null } : {}),
      ...extra,
    },
    include: requestInclude,
  });
  await syncGuestRequests(tx, r.id, to);
  await publishRequestEvent(tx, MAINTENANCE_EVENTS.requestUpdated, {
    propertyId: row.propertyId,
    requestId: row.id,
    roomId: row.roomId,
    roomNumber: row.room?.number ?? null,
    title: row.title,
    priority: row.priority,
    status: row.status,
  });
  return row;
}

export async function updateRequest(ctx: RCtx, id: string, patch: In<typeof updateRequestBody>) {
  const r = await loadRequestRow(ctx, id);
  const { status, ...fields } = patch;
  const row = await ctx.db.$transaction(async (tx) => {
    const data: Prisma.MaintenanceRequestUncheckedUpdateInput = {
      ...(fields.title !== undefined ? { title: fields.title } : {}),
      ...(fields.description !== undefined ? { description: fields.description } : {}),
      ...(fields.location !== undefined ? { location: fields.location } : {}),
      ...(fields.priority !== undefined
        ? {
            priority: fields.priority,
            dueAt: await slaDueAt(ctx, r.propertyId, fields.priority, r.createdAt),
          }
        : {}),
    };
    const next =
      status && status !== r.status
        ? await transitionTx(tx, ctx, r, status, data)
        : await tx.maintenanceRequest.update({ where: { id }, data, include: requestInclude });
    if (fields.priority === 'URGENT' && r.priority !== 'URGENT')
      await raiseUrgent(tx, ctx, {
        propertyId: next.propertyId,
        requestId: next.id,
        roomId: next.roomId,
        roomNumber: next.room?.number ?? null,
        title: next.title,
        priority: next.priority,
        status: next.status,
      });
    return next;
  }, TX_OPTS);
  await ctx.audit({
    action: 'maintenance.request_update',
    entity: 'maintenance_request',
    entityId: id,
    before: { status: r.status, priority: r.priority },
    after: { status: row.status, priority: row.priority },
  });
  return toRequest(row, now());
}

async function assertTechnician(ctx: RCtx, propertyId: string, userId: string) {
  const ok = (await staffWith(ctx, propertyId, 'maintenance.update')).some((u) => u.id === userId);
  if (!ok) throw invalid('assignedToId', 'Not a maintenance user of the property', 'invalid_agent');
}

/** Assigns the request to a technician; the open work order follows (or one is created). */
export async function assignRequest(ctx: RCtx, id: string, input: In<typeof assignBody>) {
  const r = await loadRequestRow(ctx, id);
  if ((CLOSED_STATUSES as readonly string[]).includes(r.status))
    throw conflict('A closed request cannot be assigned');
  if (input.assignedToId) await assertTechnician(ctx, r.propertyId, input.assignedToId);
  const row = await ctx.db.$transaction(async (tx) => {
    const wo = await tx.workOrder.findFirst({
      where: { requestId: id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      orderBy: { createdAt: 'asc' },
    });
    if (wo)
      await tx.workOrder.update({
        where: { id: wo.id },
        data: { assignedToId: input.assignedToId },
      });
    else if (input.assignedToId)
      await tx.workOrder.create({
        data: {
          tenantId: ctx.tenantId,
          requestId: id,
          assignedToId: input.assignedToId,
          dueAt: r.dueAt,
        },
      });
    const to = input.assignedToId
      ? r.status === 'OPEN' || r.status === 'ON_HOLD'
        ? 'ASSIGNED'
        : r.status
      : r.status === 'ASSIGNED'
        ? 'OPEN'
        : r.status;
    return transitionTx(tx, ctx, r, to, { assignedToId: input.assignedToId });
  }, TX_OPTS);
  await ctx.audit({
    action: 'maintenance.request_assign',
    entity: 'maintenance_request',
    entityId: id,
    after: { assignedToId: input.assignedToId },
  });
  return toRequest(row, now());
}

export async function addRequestPhoto(ctx: RCtx, id: string, file: UploadedFile) {
  const r = await loadRequestRow(ctx, id);
  if (r.photos.length >= MAX_PHOTOS) throw conflict(`At most ${MAX_PHOTOS} photos per request`);
  const stored = await storeImage(ctx, `maintenance/${id}`, file);
  await ctx.db.maintenanceRequest.update({
    where: { id },
    data: { photos: { push: stored.fileId } },
  });
  return stored;
}

export async function removeRequestPhoto(ctx: RCtx, id: string, fileId: string) {
  const r = await loadRequestRow(ctx, id);
  if (!r.photos.includes(fileId)) throw must(null, 'Photo');
  await ctx.db.maintenanceRequest.update({
    where: { id },
    data: { photos: r.photos.filter((p) => p !== fileId) },
  });
  await deleteImage(ctx, fileId);
}

// ───────────────────────────── work orders ─────────────────────────────

async function loadWorkOrder(ctx: RCtx, id: string) {
  const w = must(
    await ctx.db.workOrder.findUnique({ where: { id }, include: woInclude }),
    'Work order',
  );
  await loadPropertyDay(ctx, w.request.propertyId);
  return w;
}

/** Technicians act on their own work orders; `maintenance.assign` holders on any. */
function assertCanWork(ctx: RCtx, w: { assignedToId: string | null }) {
  if (ctx.actorId === null || PermissionService.allows(ctx.grants, 'maintenance.assign')) return;
  if (w.assignedToId !== ctx.userId) throw forbidden('This work order is not assigned to you');
}

export async function createWorkOrder(
  ctx: RCtx,
  requestId: string,
  input: { assignedToId?: string | null | undefined },
) {
  const r = await loadRequestRow(ctx, requestId);
  if ((CLOSED_STATUSES as readonly string[]).includes(r.status))
    throw conflict('The request is closed');
  if (input.assignedToId) await assertTechnician(ctx, r.propertyId, input.assignedToId);
  const w = await ctx.db.$transaction(async (tx) => {
    const created = await tx.workOrder.create({
      data: {
        tenantId: ctx.tenantId,
        requestId,
        assignedToId: input.assignedToId ?? null,
        dueAt: r.dueAt,
      },
      include: woInclude,
    });
    if (input.assignedToId && (r.status === 'OPEN' || r.status === 'ON_HOLD'))
      await transitionTx(tx, ctx, r, 'ASSIGNED', { assignedToId: input.assignedToId });
    return created;
  }, TX_OPTS);
  await ctx.audit({
    action: 'maintenance.work_order_create',
    entity: 'work_order',
    entityId: w.id,
    after: { requestId, assignedToId: w.assignedToId },
  });
  return toWorkOrder(w, now());
}

export async function listWorkOrders(ctx: RCtx, q: In<typeof listWorkOrdersQuery>) {
  await loadPropertyDay(ctx, q.propertyId);
  const rows = await ctx.db.workOrder.findMany({
    where: {
      request: { propertyId: q.propertyId },
      ...(q.status ? { status: q.status } : {}),
      ...(q.assignedToId ? { assignedToId: q.assignedToId } : {}),
      ...(q.mine ? { assignedToId: ctx.userId } : {}),
    },
    include: woInclude,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...pageArgs(q),
  });
  const at = now();
  const page = toPage(rows, q.limit);
  return { items: page.items.map((w) => toWorkOrder(w, at)), nextCursor: page.nextCursor };
}

export async function updateWorkOrder(
  ctx: RCtx,
  id: string,
  patch: In<typeof updateWorkOrderBody>,
) {
  const w = await loadWorkOrder(ctx, id);
  if (patch.assignedToId !== undefined) {
    if (!PermissionService.allows(ctx.grants, 'maintenance.assign') && ctx.actorId !== null)
      throw forbidden('Permission denied', { permission: 'maintenance.assign' });
    if (patch.assignedToId) await assertTechnician(ctx, w.request.propertyId, patch.assignedToId);
  } else assertCanWork(ctx, w);
  if (w.status === 'DONE' || w.status === 'CANCELLED') throw conflict('The work order is closed');
  const row = await ctx.db.workOrder.update({
    where: { id },
    data: {
      ...(patch.assignedToId !== undefined ? { assignedToId: patch.assignedToId } : {}),
      ...(patch.laborMinutes !== undefined ? { laborMinutes: patch.laborMinutes } : {}),
      ...(patch.resolution !== undefined ? { resolution: patch.resolution } : {}),
      ...(patch.parts !== undefined
        ? {
            parts: patch.parts as unknown as Prisma.InputJsonValue,
            partsCost: BigInt(partsTotal(patch.parts)),
          }
        : {}),
    },
    include: woInclude,
  });
  return toWorkOrder(row, now());
}

export async function startWorkOrder(ctx: RCtx, id: string) {
  const w = await loadWorkOrder(ctx, id);
  assertCanWork(ctx, w);
  if (w.status !== 'OPEN') throw conflict('Only an open work order can be started');
  const r = await loadRequestRow(ctx, w.requestId);
  const row = await ctx.db.$transaction(async (tx) => {
    const updated = await tx.workOrder.update({
      where: { id },
      data: {
        status: 'IN_PROGRESS',
        startedAt: now(),
        ...(w.assignedToId ? {} : { assignedToId: ctx.actorId }),
      },
      include: woInclude,
    });
    if (r.status !== 'IN_PROGRESS' && (REQUEST_TRANSITIONS[r.status] ?? []).includes('IN_PROGRESS'))
      await transitionTx(tx, ctx, r, 'IN_PROGRESS', {
        assignedToId: updated.assignedToId ?? r.assignedToId,
      });
    return updated;
  }, TX_OPTS);
  return toWorkOrder(row, now());
}

/** Completes a work order: labour time, parts (cost in whole XOF), resolution; stock hook called. */
export async function completeWorkOrder(
  ctx: RCtx,
  id: string,
  input: In<typeof completeWorkOrderBody>,
) {
  const w = await loadWorkOrder(ctx, id);
  assertCanWork(ctx, w);
  if (w.status !== 'IN_PROGRESS' && w.status !== 'OPEN')
    throw conflict('The work order is already closed');
  const r = await loadRequestRow(ctx, w.requestId);
  const total = partsTotal(input.parts);
  if (!Number.isSafeInteger(total)) throw invalid('parts', 'Parts total is too large');
  const row = await ctx.db.$transaction(async (tx) => {
    const done = await tx.workOrder.update({
      where: { id },
      data: {
        status: 'DONE',
        startedAt: w.startedAt ?? now(),
        completedAt: now(),
        laborMinutes: input.laborMinutes,
        parts: input.parts as unknown as Prisma.InputJsonValue,
        partsCost: BigInt(total),
        resolution: input.resolution ?? w.resolution,
      },
      include: woInclude,
    });
    const stocked = input.parts.filter((p) => p.stockItemId);
    if (stocked.length && partsConsumer)
      await partsConsumer(ctx, tx, { id, requestId: r.id, propertyId: r.propertyId }, stocked);
    const open = await tx.workOrder.count({
      where: { requestId: r.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
    });
    if (!open && (OPEN_STATUSES as readonly string[]).includes(r.status))
      await transitionTx(tx, ctx, r, 'RESOLVED');
    else
      await publishRequestEvent(tx, MAINTENANCE_EVENTS.workOrderUpdated, {
        propertyId: r.propertyId,
        requestId: r.id,
        roomId: r.roomId,
        roomNumber: r.room?.number ?? null,
        title: r.title,
        priority: r.priority,
        status: r.status,
      });
    return done;
  }, TX_OPTS);
  await ctx.audit({
    action: 'maintenance.work_order_complete',
    entity: 'work_order',
    entityId: id,
    after: { laborMinutes: input.laborMinutes, partsCost: total },
  });
  return toWorkOrder(row, now());
}

export async function cancelWorkOrder(ctx: RCtx, id: string) {
  const w = await loadWorkOrder(ctx, id);
  assertCanWork(ctx, w);
  if (w.status === 'DONE' || w.status === 'CANCELLED') throw conflict('The work order is closed');
  const r = await loadRequestRow(ctx, w.requestId);
  const row = await ctx.db.$transaction(async (tx) => {
    const c = await tx.workOrder.update({
      where: { id },
      data: { status: 'CANCELLED' },
      include: woInclude,
    });
    const open = await tx.workOrder.count({
      where: { requestId: r.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
    });
    if (!open && (r.status === 'ASSIGNED' || r.status === 'IN_PROGRESS'))
      await transitionTx(tx, ctx, r, r.status === 'ASSIGNED' ? 'OPEN' : 'ON_HOLD', {
        assignedToId: null,
      });
    return c;
  }, TX_OPTS);
  return toWorkOrder(row, now());
}

/** Technicians of the property (assignment pick list). */
export async function listTechnicians(ctx: RCtx, propertyId: string) {
  const prop = await loadPropertyDay(ctx, propertyId);
  const staff = await staffWith(ctx, propertyId, 'maintenance.update');
  return { items: await withPresence(ctx, staff, prop.today, prop.timezone) };
}

// ───────────────────────────── history ─────────────────────────────

/** Maintenance history of a room or an equipment (requests + work orders, newest first). */
export async function history(ctx: RCtx, q: In<typeof historyQuery>) {
  await loadPropertyDay(ctx, q.propertyId);
  const rows = await ctx.db.maintenanceRequest.findMany({
    where: {
      propertyId: q.propertyId,
      ...(q.roomId ? { roomId: q.roomId } : {}),
      ...(q.assetId ? { assetId: q.assetId } : {}),
    },
    include: {
      ...requestInclude,
      workOrders: { include: woInclude, orderBy: { createdAt: 'asc' } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 200,
  });
  const at = now();
  const blocks = q.roomId
    ? await ctx.db.roomBlock.findMany({
        where: { roomId: q.roomId },
        orderBy: [{ fromDate: 'desc' }],
        take: 100,
      })
    : [];
  return {
    requests: rows.map((r) => ({
      ...toRequest(r, at),
      workOrders: r.workOrders.map((w) => toWorkOrder(w, at)),
    })),
    outages: blocks.map((b) => ({
      id: b.id,
      fromDate: formatDay(b.fromDate),
      toDate: formatDay(b.toDate),
      reason: b.reason,
      note: b.note,
      requestId: b.maintenanceRequestId,
    })),
  };
}

// ───────────────────────────── assets ─────────────────────────────

const toAsset = (
  a: Prisma.AssetGetPayload<{ include: { room: { select: { number: true } } } }>,
) => ({
  id: a.id,
  propertyId: a.propertyId,
  roomId: a.roomId,
  roomNumber: a.room?.number ?? null,
  name: a.name,
  category: a.category,
  serial: a.serial,
  installDate: a.installDate ? formatDay(a.installDate) : null,
});

export async function listAssets(ctx: RCtx, q: In<typeof listAssetsQuery>) {
  await loadPropertyDay(ctx, q.propertyId);
  const rows = await ctx.db.asset.findMany({
    where: {
      propertyId: q.propertyId,
      deletedAt: null,
      ...(q.roomId ? { roomId: q.roomId } : {}),
      ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}),
    },
    include: { room: { select: { number: true } } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: 500,
  });
  return { items: rows.map(toAsset) };
}

export async function createAsset(ctx: RCtx, input: In<typeof createAssetBody>) {
  await loadPropertyDay(ctx, input.propertyId);
  await assertTarget(ctx, input.propertyId, input.roomId, undefined);
  const row = await ctx.db.asset.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: input.propertyId,
      roomId: input.roomId ?? null,
      name: input.name,
      category: input.category ?? null,
      serial: input.serial ?? null,
      installDate: input.installDate ? parseDay(input.installDate) : null,
    },
    include: { room: { select: { number: true } } },
  });
  return toAsset(row);
}

export async function updateAsset(ctx: RCtx, id: string, patch: In<typeof updateAssetBody>) {
  const a = must(await ctx.db.asset.findFirst({ where: { id, deletedAt: null } }), 'Equipment');
  await loadPropertyDay(ctx, a.propertyId);
  if (patch.roomId) await assertTarget(ctx, a.propertyId, patch.roomId, undefined);
  const row = await ctx.db.asset.update({
    where: { id },
    data: {
      ...(patch.roomId !== undefined ? { roomId: patch.roomId } : {}),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.serial !== undefined ? { serial: patch.serial } : {}),
      ...(patch.installDate !== undefined ? { installDate: parseDay(patch.installDate) } : {}),
    },
    include: { room: { select: { number: true } } },
  });
  return toAsset(row);
}

export async function deleteAsset(ctx: RCtx, id: string): Promise<void> {
  const a = must(await ctx.db.asset.findFirst({ where: { id, deletedAt: null } }), 'Equipment');
  await loadPropertyDay(ctx, a.propertyId);
  await ctx.db.asset.update({ where: { id }, data: { deletedAt: new Date() } });
}

// ───────────────────────────── guest requests (portal) ─────────────────────────────

/**
 * Creates (or returns) the maintenance request behind a portal `GuestRequest` of type
 * MAINTENANCE and links both. Called by the portal lot when the guest submits the request and
 * by reception from the staff UI. Idempotent.
 */
export async function linkGuestRequest(ctx: RCtx, guestRequestId: string) {
  const gr = must(
    await ctx.db.guestRequest.findUnique({
      where: { id: guestRequestId },
      include: { stay: { select: { reservationRoom: { select: { roomId: true } } } } },
    }),
    'Guest request',
  );
  await loadPropertyDay(ctx, gr.propertyId);
  if (gr.type !== 'MAINTENANCE')
    throw invalid('type', 'Only MAINTENANCE guest requests can be linked', 'invalid_type');
  if (gr.maintenanceRequestId) return getRequest(ctx, gr.maintenanceRequestId);
  const roomId = gr.stay.reservationRoom.roomId ?? undefined;
  const text = (gr.details ?? '').trim();
  const dueAt = await slaDueAt(ctx, gr.propertyId, 'NORMAL');
  const row = await ctx.db.$transaction(async (tx) => {
    const created = await createRequestTx(
      tx,
      ctx,
      {
        propertyId: gr.propertyId,
        ...(roomId ? { roomId } : {}),
        ...(roomId ? {} : { location: 'Guest request' }),
        title: (text.slice(0, 80) || 'Guest maintenance request').trim(),
        ...(text ? { description: text } : {}),
        priority: 'NORMAL',
      },
      dueAt,
      { source: 'GUEST' },
    );
    await tx.guestRequest.update({
      where: { id: gr.id },
      data: { maintenanceRequestId: created.id, status: 'IN_PROGRESS' },
    });
    return created;
  }, TX_OPTS);
  return getRequest(ctx, row.id);
}
