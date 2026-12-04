import type { Prisma, TransactionClient } from '@hm/database';
import { canTransitionHk, isRoomReady, type HkManualStatus } from '@hm/shared';
import { AppError, forbidden } from '../../lib/errors.js';
import { formatDay, parseDay } from '../availability/dates.js';
import { conflict, must } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import {
  isSupervisor,
  loadPropertyDay,
  requirePermission,
  settingOf,
  staffWith,
  withPresence,
  type PropertyDay,
} from './common.js';
import { publishPlanChanged, publishRoomStatusChanged } from './events.js';
import { balanceAssignments, PRIORITY_RANK, roomPriority, type PlanCandidate } from './plan.js';
import { housekeepingSettings } from './settings.js';

export const TX_OPTS = { maxWait: 20_000, timeout: 30_000 };

/** Statuses held by a maintenance block (never changed by hand). */
const OUT_STATUSES = ['OUT_OF_ORDER', 'OUT_OF_SERVICE'];
const HOLDING = ['PENDING', 'CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT'] as const;
const OPEN_MAINTENANCE = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD'] as const;

// ───────────────────────────── board ─────────────────────────────

export interface BoardRoom {
  roomId: string;
  number: string;
  floor: string | null;
  building: string | null;
  roomTypeId: string;
  roomTypeName: string;
  /** Raw `rooms.hk_status`. */
  hkStatus: string;
  /** Displayed status: OUT_OF_SERVICE when a block covers the day or the room is out of order. */
  status: string;
  occupancy: 'OCCUPIED' | 'VACANT';
  arrival: { reservationRoomId: string; reservationNumber: string; status: string } | null;
  departure: { reservationRoomId: string; reservationNumber: string; status: string } | null;
  priority: 'URGENT' | 'HIGH' | 'NORMAL' | 'LOW';
  /** CLEAN/INSPECTED (INSPECTED only when the property requires an inspection). */
  readyForArrival: boolean;
  blockedUntil: string | null;
  openMaintenance: number;
  task: {
    id: string;
    type: string;
    status: string;
    assignedToId: string | null;
    assignedToName: string | null;
    sortOrder: number;
  } | null;
}

export interface Board {
  propertyId: string;
  date: string;
  requireInspection: boolean;
  summary: Record<string, number>;
  rooms: BoardRoom[];
}

const sortRooms = (a: { floor: string | null; number: string }, b: typeof a) =>
  (a.floor ?? '').localeCompare(b.floor ?? '') ||
  a.number.localeCompare(b.number, undefined, { numeric: true });

export async function board(
  ctx: RCtx,
  q: { propertyId: string; date?: string | undefined },
): Promise<Board> {
  const prop = await loadPropertyDay(ctx, q.propertyId);
  const date = q.date ?? prop.today;
  const day = parseDay(date);
  const requireInspection = await settingOf(ctx, housekeepingSettings.requireInspection, prop.id);
  const [rooms, stays, blocks, tasks, maint] = await Promise.all([
    ctx.db.room.findMany({
      where: { propertyId: prop.id, deletedAt: null, isActive: true },
      select: {
        id: true,
        number: true,
        floor: true,
        building: true,
        hkStatus: true,
        roomTypeId: true,
        roomType: { select: { name: true } },
      },
    }),
    ctx.db.reservationRoom.findMany({
      where: {
        propertyId: prop.id,
        roomId: { not: null },
        status: { in: [...HOLDING] },
        arrival: { lte: day },
        departure: { gte: day },
      },
      select: {
        id: true,
        roomId: true,
        arrival: true,
        departure: true,
        status: true,
        reservation: { select: { number: true } },
      },
    }),
    ctx.db.roomBlock.findMany({
      where: { room: { propertyId: prop.id }, fromDate: { lte: day }, toDate: { gt: day } },
      select: { roomId: true, toDate: true },
    }),
    ctx.db.hkTask.findMany({
      where: { propertyId: prop.id, date: day, status: { not: 'CANCELLED' } },
      select: {
        id: true,
        roomId: true,
        type: true,
        status: true,
        assignedToId: true,
        assignedTo: { select: { name: true } },
        sortOrder: true,
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    }),
    ctx.db.maintenanceRequest.groupBy({
      by: ['roomId'],
      where: { propertyId: prop.id, roomId: { not: null }, status: { in: [...OPEN_MAINTENANCE] } },
      _count: { _all: true },
    }),
  ]);
  const blockByRoom = new Map(blocks.map((b) => [b.roomId, b]));
  const taskByRoom = new Map<string, (typeof tasks)[number]>();
  for (const t of tasks) if (!taskByRoom.has(t.roomId)) taskByRoom.set(t.roomId, t);
  const maintByRoom = new Map(maint.map((m) => [m.roomId, m._count._all]));
  const stayByRoom = new Map<string, typeof stays>();
  for (const s of stays) stayByRoom.set(s.roomId!, [...(stayByRoom.get(s.roomId!) ?? []), s]);

  const out: BoardRoom[] = rooms.sort(sortRooms).map((r) => {
    const list = stayByRoom.get(r.id) ?? [];
    const dep = list.find(
      (s) =>
        formatDay(s.departure) === date &&
        (s.status === 'CHECKED_IN' || s.status === 'CHECKED_OUT'),
    );
    const arr = list.find(
      (s) =>
        formatDay(s.arrival) === date &&
        (s.status === 'PENDING' || s.status === 'CONFIRMED' || s.status === 'CHECKED_IN'),
    );
    const inHouse = list.some(
      (s) =>
        s.status === 'CHECKED_IN' && formatDay(s.arrival) <= date && formatDay(s.departure) >= date,
    );
    const block = blockByRoom.get(r.id);
    const out = !!block || OUT_STATUSES.includes(r.hkStatus);
    const status = out ? 'OUT_OF_SERVICE' : r.hkStatus;
    const needsCleaning = r.hkStatus === 'DIRTY' || r.hkStatus === 'IN_PROGRESS';
    const t = taskByRoom.get(r.id);
    return {
      roomId: r.id,
      number: r.number,
      floor: r.floor,
      building: r.building,
      roomTypeId: r.roomTypeId,
      roomTypeName: r.roomType.name,
      hkStatus: r.hkStatus,
      status,
      occupancy: inHouse ? 'OCCUPIED' : 'VACANT',
      arrival: arr
        ? {
            reservationRoomId: arr.id,
            reservationNumber: arr.reservation.number,
            status: arr.status,
          }
        : null,
      departure: dep
        ? {
            reservationRoomId: dep.id,
            reservationNumber: dep.reservation.number,
            status: dep.status,
          }
        : null,
      priority: roomPriority({
        departureToday: !!dep && dep.status === 'CHECKED_IN',
        arrivalToday: !!arr,
        needsCleaning,
      }),
      readyForArrival: !out && isRoomReady(r.hkStatus, requireInspection),
      blockedUntil: block ? formatDay(block.toDate) : null,
      openMaintenance: maintByRoom.get(r.id) ?? 0,
      task: t
        ? {
            id: t.id,
            type: t.type,
            status: t.status,
            assignedToId: t.assignedToId,
            assignedToName: t.assignedTo?.name ?? null,
            sortOrder: t.sortOrder,
          }
        : null,
    };
  });
  const summary: Record<string, number> = {
    DIRTY: 0,
    IN_PROGRESS: 0,
    CLEAN: 0,
    INSPECTED: 0,
    OUT_OF_SERVICE: 0,
    total: out.length,
    arrivalsNotReady: 0,
  };
  for (const r of out) {
    summary[r.status] = (summary[r.status] ?? 0) + 1;
    if (r.arrival && !r.readyForArrival && r.status !== 'OUT_OF_SERVICE')
      summary.arrivalsNotReady!++;
  }
  return { propertyId: prop.id, date, requireInspection, summary, rooms: out };
}

// ───────────────────────────── transitions ─────────────────────────────

async function loadRoom(ctx: RCtx, roomId: string) {
  const room = must(
    await ctx.db.room.findFirst({
      where: { id: roomId, deletedAt: null },
      select: { id: true, propertyId: true, number: true, hkStatus: true },
    }),
    'Room',
  );
  const prop = await loadPropertyDay(ctx, room.propertyId);
  return { room, prop };
}

type Tx = TransactionClient;

/** Writes the status, its history row, the task of the day and the realtime event. */
async function applyStatus(
  tx: Tx,
  ctx: RCtx,
  room: { id: string; propertyId: string; number: string; hkStatus: string },
  prop: PropertyDay,
  to: HkManualStatus,
  reason: string | null,
): Promise<void> {
  const n = await tx.room.updateMany({
    where: { id: room.id, hkStatus: room.hkStatus as never },
    data: { hkStatus: to },
  });
  if (n.count !== 1) throw conflict('The room status changed meanwhile, retry');
  await tx.roomStatusHistory.create({
    data: {
      tenantId: ctx.tenantId,
      roomId: room.id,
      fromStatus: room.hkStatus as never,
      toStatus: to,
      userId: ctx.actorId,
      reason,
    },
  });
  const day = parseDay(prop.today);
  const at = new Date();
  const tasks = { roomId: room.id, date: day, status: { not: 'CANCELLED' as const } };
  if (to === 'IN_PROGRESS')
    await tx.hkTask.updateMany({
      where: { ...tasks, status: 'TODO' },
      data: { status: 'IN_PROGRESS', startedAt: at },
    });
  else if (to === 'CLEAN')
    await tx.hkTask.updateMany({
      where: { ...tasks, status: { in: ['TODO', 'IN_PROGRESS'] } },
      data: { status: 'DONE', completedAt: at },
    });
  else if (to === 'INSPECTED')
    await tx.hkTask.updateMany({
      where: { ...tasks, status: { in: ['DONE', 'IN_PROGRESS', 'TODO'] } },
      data: { status: 'INSPECTED', inspectedAt: at, inspectedBy: ctx.actorId },
    });
  else if (to === 'DIRTY')
    await tx.hkTask.updateMany({
      where: { ...tasks, status: { in: ['DONE', 'INSPECTED', 'IN_PROGRESS'] } },
      data: { status: 'TODO', completedAt: null, inspectedAt: null, inspectedBy: null },
    });
  await publishRoomStatusChanged(tx, {
    propertyId: room.propertyId,
    roomId: room.id,
    roomNumber: room.number,
    from: room.hkStatus,
    to,
    reason,
  });
}

async function assertCanAct(ctx: RCtx, roomId: string, today: string): Promise<void> {
  if (isSupervisor(ctx)) return;
  const own = await ctx.db.hkTask.count({
    where: {
      roomId,
      date: parseDay(today),
      assignedToId: ctx.userId,
      status: { not: 'CANCELLED' },
    },
  });
  if (!own) throw forbidden('This room is not assigned to you', { roomId });
}

async function assertNotOut(ctx: RCtx, room: { id: string; hkStatus: string }, today: string) {
  const block = await ctx.db.roomBlock.count({
    where: { roomId: room.id, fromDate: { lte: parseDay(today) }, toDate: { gt: parseDay(today) } },
  });
  if (block || OUT_STATUSES.includes(room.hkStatus))
    throw conflict('The room is out of service: lift the maintenance block first', {
      reason: 'ROOM_OUT_OF_SERVICE',
    });
}

export interface StatusInput {
  status: HkManualStatus;
  reason?: string | undefined;
}

/** Manual transition (agent buttons, supervisor): history kept, realtime to reception/housekeeping. */
export async function setRoomStatus(ctx: RCtx, roomId: string, input: StatusInput) {
  const { room, prop } = await loadRoom(ctx, roomId);
  if (input.status === 'INSPECTED') requirePermission(ctx, 'housekeeping.inspect');
  await assertCanAct(ctx, roomId, prop.today);
  await assertNotOut(ctx, room, prop.today);
  if (room.hkStatus === input.status) return { roomId, from: room.hkStatus, to: input.status };
  if (!canTransitionHk(room.hkStatus, input.status))
    throw conflict(`Transition ${room.hkStatus} → ${input.status} is not allowed`, {
      reason: 'INVALID_TRANSITION',
      from: room.hkStatus,
      to: input.status,
    });
  await ctx.db.$transaction(
    (tx) => applyStatus(tx, ctx, room, prop, input.status, input.reason ?? null),
    TX_OPTS,
  );
  await ctx.audit({
    action: 'housekeeping.room_status',
    entity: 'room',
    entityId: room.id,
    before: { hkStatus: room.hkStatus },
    after: { hkStatus: input.status },
  });
  return { roomId, from: room.hkStatus, to: input.status };
}

/** Supervisor inspection: a CLEAN room is passed (INSPECTED) or sent back (DIRTY). */
export async function inspectRoom(
  ctx: RCtx,
  roomId: string,
  input: { passed: boolean; note?: string | undefined },
) {
  requirePermission(ctx, 'housekeeping.inspect');
  const { room, prop } = await loadRoom(ctx, roomId);
  await assertNotOut(ctx, room, prop.today);
  if (room.hkStatus !== 'CLEAN')
    throw conflict('Only a CLEAN room can be inspected', {
      reason: 'INVALID_TRANSITION',
      from: room.hkStatus,
    });
  const to: HkManualStatus = input.passed ? 'INSPECTED' : 'DIRTY';
  const reason = input.passed
    ? (input.note ?? 'INSPECTION_PASSED')
    : `INSPECTION_FAILED${input.note ? `: ${input.note}` : ''}`;
  await ctx.db.$transaction((tx) => applyStatus(tx, ctx, room, prop, to, reason), TX_OPTS);
  await ctx.audit({
    action: input.passed ? 'housekeeping.inspect_pass' : 'housekeeping.inspect_fail',
    entity: 'room',
    entityId: room.id,
    after: { passed: input.passed, note: input.note ?? null },
  });
  return { roomId, from: room.hkStatus, to };
}

/**
 * Check-out hook (front-desk lot): the rooms leave the stay and go back to DIRTY. Rooms held by a
 * maintenance block keep their status. Idempotent (a DIRTY room is left alone).
 */
export async function markRoomsDirty(
  ctx: RCtx,
  propertyId: string,
  roomIds: readonly string[],
  reason = 'CHECK_OUT',
): Promise<string[]> {
  if (!roomIds.length) return [];
  const prop = await loadPropertyDay(ctx, propertyId);
  const rooms = await ctx.db.room.findMany({
    where: { id: { in: [...roomIds] }, propertyId, deletedAt: null },
    select: { id: true, propertyId: true, number: true, hkStatus: true },
  });
  const changed: string[] = [];
  for (const room of rooms) {
    if (room.hkStatus === 'DIRTY' || OUT_STATUSES.includes(room.hkStatus)) continue;
    await ctx.db.$transaction((tx) => applyStatus(tx, ctx, room, prop, 'DIRTY', reason), TX_OPTS);
    changed.push(room.id);
  }
  return changed;
}

/** Is the room ready to receive an arrival (CLEAN, or INSPECTED when required, not blocked)? */
export async function roomReadiness(ctx: RCtx, roomId: string) {
  const { room, prop } = await loadRoom(ctx, roomId);
  const requireInspection = await settingOf(ctx, housekeepingSettings.requireInspection, prop.id);
  const blocked = await ctx.db.roomBlock.count({
    where: {
      roomId,
      fromDate: { lte: parseDay(prop.today) },
      toDate: { gt: parseDay(prop.today) },
    },
  });
  const ready = !blocked && isRoomReady(room.hkStatus, requireInspection);
  return { roomId, hkStatus: room.hkStatus, requireInspection, ready };
}

/** Front-desk guard: refuses to put an arrival into a room that is not ready. */
export async function assertRoomReady(ctx: RCtx, roomId: string): Promise<void> {
  const r = await roomReadiness(ctx, roomId);
  if (!r.ready)
    throw new AppError('CONFLICT', undefined, {
      detail: `The room is not ready (${r.hkStatus})`,
      meta: { reason: 'ROOM_NOT_READY', ...r },
    });
}

export async function roomHistory(ctx: RCtx, roomId: string, limit = 100) {
  await loadRoom(ctx, roomId);
  const rows = await ctx.db.roomStatusHistory.findMany({
    where: { roomId },
    orderBy: [{ at: 'desc' }, { id: 'desc' }],
    take: limit,
  });
  const users = await ctx.db.user.findMany({
    where: { id: { in: [...new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])))] } },
    select: { id: true, name: true },
  });
  const names = new Map(users.map((u) => [u.id, u.name]));
  return {
    items: rows.map((r) => ({
      id: r.id,
      from: r.fromStatus,
      to: r.toStatus,
      at: r.at.toISOString(),
      userId: r.userId,
      userName: r.userId ? (names.get(r.userId) ?? null) : null,
      reason: r.reason,
    })),
  };
}

// ───────────────────────────── plan of the day ─────────────────────────────

export interface PlanTaskDto {
  id: string;
  roomId: string;
  roomNumber: string;
  floor: string | null;
  roomStatus: string;
  type: string;
  status: string;
  assignedToId: string | null;
  assignedToName: string | null;
  sortOrder: number;
  estimatedMinutes: number | null;
  notes: string | null;
}

const taskSelect = {
  id: true,
  roomId: true,
  type: true,
  status: true,
  assignedToId: true,
  sortOrder: true,
  estimatedMinutes: true,
  notes: true,
  room: { select: { number: true, floor: true, hkStatus: true } },
  assignedTo: { select: { name: true } },
} satisfies Prisma.HkTaskSelect;

const toTask = (t: Prisma.HkTaskGetPayload<{ select: typeof taskSelect }>): PlanTaskDto => ({
  id: t.id,
  roomId: t.roomId,
  roomNumber: t.room.number,
  floor: t.room.floor,
  roomStatus: t.room.hkStatus,
  type: t.type,
  status: t.status,
  assignedToId: t.assignedToId,
  assignedToName: t.assignedTo?.name ?? null,
  sortOrder: t.sortOrder,
  estimatedMinutes: t.estimatedMinutes,
  notes: t.notes,
});

export async function listPlan(
  ctx: RCtx,
  q: { propertyId: string; date?: string | undefined; assignedToId?: string | undefined },
) {
  const prop = await loadPropertyDay(ctx, q.propertyId);
  const date = q.date ?? prop.today;
  const rows = await ctx.db.hkTask.findMany({
    where: {
      propertyId: prop.id,
      date: parseDay(date),
      status: { not: 'CANCELLED' },
      ...(q.assignedToId ? { assignedToId: q.assignedToId } : {}),
    },
    select: taskSelect,
    orderBy: [{ assignedToId: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }],
  });
  const tasks = rows.map(toTask);
  const loads: Record<string, number> = {};
  for (const t of rows)
    if (t.assignedToId)
      loads[t.assignedToId] = (loads[t.assignedToId] ?? 0) + (t.estimatedMinutes ?? 0);
  return { propertyId: prop.id, date, tasks, loads };
}

export interface GenerateInput {
  propertyId: string;
  date?: string | undefined;
  agentIds: string[];
  includeStayovers?: boolean | undefined;
}

/**
 * Generates (or completes) the plan of the day: dirty rooms, rooms departing today and, when
 * enabled, occupied rooms (daily service) are split between the chosen agents so that the
 * estimated workloads stay balanced. Tasks already started or done are kept and counted;
 * idempotent: a second run only re-spreads the tasks still to do.
 */
export async function generatePlan(ctx: RCtx, input: GenerateInput) {
  const prop = await loadPropertyDay(ctx, input.propertyId);
  const date = input.date ?? prop.today;
  const day = parseDay(date);
  const [checkoutMin, stayoverMin, stayoverOn, cap] = await Promise.all([
    settingOf(ctx, housekeepingSettings.checkoutMinutes, prop.id),
    settingOf(ctx, housekeepingSettings.stayoverMinutes, prop.id),
    settingOf(ctx, housekeepingSettings.stayoverService, prop.id),
    settingOf(ctx, housekeepingSettings.maxMinutesPerAgent, prop.id),
  ]);
  const withStayovers = input.includeStayovers ?? stayoverOn;

  const eligible = await staffWith(ctx, prop.id, 'housekeeping.update');
  const eligibleIds = new Set(eligible.map((a) => a.id));
  const agentIds = [...new Set(input.agentIds)];
  const bad = agentIds.filter((id) => !eligibleIds.has(id));
  const presence = await withPresence(
    ctx,
    eligible.filter((a) => agentIds.includes(a.id)),
    date,
    prop.timezone,
  );
  const absent = presence.filter((a) => a.onLeave).map((a) => a.id);
  if (absent.length)
    throw new AppError('VALIDATION_ERROR', undefined, {
      errors: [
        {
          path: 'agentIds',
          message: 'An agent on approved leave cannot be assigned',
          code: 'AGENT_ON_LEAVE',
        },
      ],
      meta: { agents: absent },
    });
  if (bad.length)
    throw new AppError('VALIDATION_ERROR', undefined, {
      errors: [
        {
          path: 'agentIds',
          message: 'Every agent must be an active housekeeping user of the property',
          code: 'invalid_agent',
        },
      ],
      meta: { agents: bad },
    });

  const b = await board(ctx, { propertyId: prop.id, date });
  const existing = await ctx.db.hkTask.findMany({
    where: { propertyId: prop.id, date: day, status: { not: 'CANCELLED' } },
    select: {
      id: true,
      roomId: true,
      type: true,
      status: true,
      assignedToId: true,
      estimatedMinutes: true,
    },
  });
  const keyOf = (roomId: string, type: string) => `${roomId}:${type}`;
  const kept = new Map(
    existing.filter((t) => t.status !== 'TODO').map((t) => [keyOf(t.roomId, t.type), t]),
  );
  const todo = new Map(
    existing.filter((t) => t.status === 'TODO').map((t) => [keyOf(t.roomId, t.type), t]),
  );

  const candidates: PlanCandidate[] = [];
  const wanted = new Set<string>();
  for (const r of b.rooms) {
    if (r.status === 'OUT_OF_SERVICE') continue;
    const departing = r.departure?.status === 'CHECKED_IN';
    const dirty = r.hkStatus === 'DIRTY' || r.hkStatus === 'IN_PROGRESS';
    let type: 'CHECKOUT' | 'STAYOVER' | null = null;
    if (departing || (dirty && r.occupancy === 'VACANT')) type = 'CHECKOUT';
    else if (withStayovers && r.occupancy === 'OCCUPIED') type = 'STAYOVER';
    if (!type) continue;
    wanted.add(keyOf(r.roomId, type));
    if (kept.has(keyOf(r.roomId, type))) continue;
    candidates.push({
      roomId: r.roomId,
      number: r.number,
      floor: r.floor,
      type,
      minutes: type === 'CHECKOUT' ? checkoutMin : stayoverMin,
      rank: PRIORITY_RANK[r.priority] + (type === 'STAYOVER' ? 1 : 0),
    });
  }

  const loads = new Map<string, number>();
  const floors = new Map<string, string[]>();
  for (const t of kept.values())
    if (t.assignedToId)
      loads.set(t.assignedToId, (loads.get(t.assignedToId) ?? 0) + (t.estimatedMinutes ?? 0));
  const floorOf = new Map(b.rooms.map((r) => [r.roomId, r.floor]));
  for (const t of kept.values()) {
    const f = floorOf.get(t.roomId);
    if (t.assignedToId && f) floors.set(t.assignedToId, [...(floors.get(t.assignedToId) ?? []), f]);
  }
  if (!agentIds.length && candidates.length)
    throw new AppError('VALIDATION_ERROR', undefined, {
      errors: [{ path: 'agentIds', message: 'Choose at least one agent', code: 'too_small' }],
    });
  const result = agentIds.length
    ? balanceAssignments(
        candidates,
        agentIds.map((id) => ({ id, load: loads.get(id) ?? 0, floors: floors.get(id) ?? [] })),
        cap,
      )
    : { assignments: [], loads: {}, overloaded: [] as string[] };

  await ctx.db.$transaction(async (tx) => {
    // Tasks still TODO that are no longer needed are cancelled; the others are re-spread.
    for (const [k, t] of todo)
      if (!wanted.has(k))
        await tx.hkTask.update({ where: { id: t.id }, data: { status: 'CANCELLED' } });
    for (const a of result.assignments) {
      const data = {
        assignedToId: a.agentId,
        sortOrder: a.sortOrder,
        estimatedMinutes: a.minutes,
      };
      const cur = todo.get(keyOf(a.roomId, a.type));
      if (cur) await tx.hkTask.update({ where: { id: cur.id }, data });
      else
        await tx.hkTask.upsert({
          where: { roomId_date_type: { roomId: a.roomId, date: day, type: a.type } },
          create: {
            tenantId: ctx.tenantId,
            propertyId: prop.id,
            roomId: a.roomId,
            date: day,
            type: a.type,
            ...data,
          },
          update: { status: 'TODO', ...data },
        });
    }
    await publishPlanChanged(tx, { propertyId: prop.id, date, action: 'generated' });
  }, TX_OPTS);
  await ctx.audit({
    action: 'housekeeping.plan_generate',
    entity: 'hk_plan',
    after: { propertyId: prop.id, date, tasks: result.assignments.length, agents: agentIds.length },
  });
  return {
    date,
    created: result.assignments.length,
    kept: kept.size,
    loads: result.loads,
    overloaded: result.overloaded,
  };
}

export async function assignTask(ctx: RCtx, taskId: string, assignedToId: string | null) {
  const task = must(
    await ctx.db.hkTask.findUnique({
      where: { id: taskId },
      select: { id: true, propertyId: true, date: true, status: true },
    }),
    'Task',
  );
  const prop = await loadPropertyDay(ctx, task.propertyId);
  if (assignedToId) {
    const ok = (await staffWith(ctx, prop.id, 'housekeeping.update')).some(
      (a) => a.id === assignedToId,
    );
    if (!ok)
      throw new AppError('VALIDATION_ERROR', undefined, {
        errors: [
          {
            path: 'assignedToId',
            message: 'Not a housekeeping user of the property',
            code: 'invalid_agent',
          },
        ],
      });
  }
  if (task.status === 'DONE' || task.status === 'INSPECTED' || task.status === 'CANCELLED')
    throw conflict('A finished task cannot be reassigned');
  await ctx.db.$transaction(async (tx) => {
    await tx.hkTask.update({ where: { id: taskId }, data: { assignedToId } });
    await publishPlanChanged(tx, {
      propertyId: prop.id,
      date: formatDay(task.date),
      action: 'assigned',
    });
  }, TX_OPTS);
  const row = await ctx.db.hkTask.findUniqueOrThrow({ where: { id: taskId }, select: taskSelect });
  return toTask(row);
}

export async function listAgents(ctx: RCtx, propertyId: string) {
  const prop = await loadPropertyDay(ctx, propertyId);
  const staff = await staffWith(ctx, prop.id, 'housekeeping.update');
  return { items: await withPresence(ctx, staff, prop.today, prop.timezone) };
}

/** Mobile view of the agent: their rooms of the day, in order, with the next transitions. */
export async function myRooms(ctx: RCtx, q: { propertyId: string; date?: string | undefined }) {
  const prop = await loadPropertyDay(ctx, q.propertyId);
  const date = q.date ?? prop.today;
  const plan = await listPlan(ctx, { propertyId: prop.id, date, assignedToId: ctx.userId });
  const requireInspection = await settingOf(ctx, housekeepingSettings.requireInspection, prop.id);
  const b = await board(ctx, { propertyId: prop.id, date });
  const byRoom = new Map(b.rooms.map((r) => [r.roomId, r]));
  return {
    date,
    requireInspection,
    items: plan.tasks.map((t) => {
      const r = byRoom.get(t.roomId);
      return {
        ...t,
        priority: r?.priority ?? 'NORMAL',
        occupancy: r?.occupancy ?? 'VACANT',
        arrivalToday: !!r?.arrival,
        departureToday: !!r?.departure,
        outOfService: r?.status === 'OUT_OF_SERVICE',
        openMaintenance: r?.openMaintenance ?? 0,
      };
    }),
  };
}

/** Room of an issue report (scope checked): the maintenance request is created in its property. */
export async function roomForIssue(ctx: RCtx, roomId: string) {
  const { room } = await loadRoom(ctx, roomId);
  return { id: room.id, propertyId: room.propertyId };
}
