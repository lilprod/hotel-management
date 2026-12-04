import type { Prisma } from '@hm/database';
import type { z } from 'zod';
import { conflict, invalid, must, parseDay } from '../property/common.js';
import { zonedMidnight } from '../night-audit/stats.js';
import {
  allows,
  businessDateOf,
  iso,
  loadOutlet,
  outletRef,
  reservationConfigOf,
  TX_OPTS,
  type Ctx,
  type OutletRow,
} from './common.js';
import { publishRestaurantEvent, RESTAURANT_EVENTS } from './events.js';
import { activeStay, createOrder, type OrderDto } from './orders.js';
import type {
  availabilityQuery,
  listTableReservationsQuery,
  reservationStatusBody,
  tableReservationBody,
  updateTableReservationBody,
} from './schemas.js';

const MIN = 60_000;
const ACTIVE = ['BOOKED', 'SEATED'] as const;

type Row = Prisma.TableReservationGetPayload<{
  include: {
    table: { select: { number: true } };
    guest: { select: { firstName: true; lastName: true } };
  };
}>;
const include = {
  table: { select: { number: true } },
  guest: { select: { firstName: true, lastName: true } },
} as const;

export const toReservation = (r: Row) => ({
  id: r.id,
  outletId: r.outletId,
  guestId: r.guestId,
  stayId: r.stayId,
  guestName: r.guestName ?? (r.guest ? `${r.guest.firstName} ${r.guest.lastName}` : null),
  phone: r.phone,
  partySize: r.partySize,
  startAt: r.startAt.toISOString(),
  endAt: r.endAt.toISOString(),
  tableId: r.tableId,
  tableNumber: r.table?.number ?? null,
  isResident: r.isResident,
  status: r.status,
  notes: r.notes,
  createdAt: r.createdAt.toISOString(),
});
export type TableReservationDto = ReturnType<typeof toReservation>;

// ───────────────────────────── time helpers ─────────────────────────────

/** Calendar day (YYYY-MM-DD) of an instant in a time zone. */
export function localDay(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

function localMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at);
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return v('hour') * 60 + v('minute');
}

const parseRange = (r: string) => {
  const m = /^(\d\d):(\d\d)-(\d\d):(\d\d)$/.exec(r);
  return m
    ? { from: Number(m[1]) * 60 + Number(m[2]), to: Number(m[3]) * 60 + Number(m[4]) }
    : null;
};

function ranges(o: OutletRow) {
  const hours = (o.openingHours as Record<string, string> | null) ?? {};
  return Object.values(hours).flatMap((r) => {
    const x = parseRange(r);
    return x ? [x] : [];
  });
}

async function timeZoneOf(ctx: Ctx, propertyId: string) {
  return must(await ctx.db.property.findFirst({ where: { id: propertyId } }), 'Property').timezone;
}

// ───────────────────────────── capacity and priority ─────────────────────────────

async function capacityOf(ctx: Ctx, o: OutletRow): Promise<number> {
  const cfg = reservationConfigOf(o);
  if (cfg.maxCoversPerSlot) return cfg.maxCoversPerSlot;
  const agg = await ctx.db.diningTable.aggregate({
    where: { outletId: o.id, isActive: true, status: { not: 'OUT_OF_SERVICE' } },
    _sum: { capacity: true },
  });
  return agg._sum.capacity ?? 0;
}

interface SlotLoad {
  total: number;
  residents: number;
}

async function loadOf(
  ctx: Ctx,
  outletId: string,
  start: Date,
  end: Date,
  excludeId?: string,
): Promise<SlotLoad> {
  const rows = await ctx.db.tableReservation.findMany({
    where: {
      outletId,
      status: { in: [...ACTIVE] },
      startAt: { lt: end },
      endAt: { gt: start },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { partySize: true, isResident: true },
  });
  return {
    total: rows.reduce((s, r) => s + r.partySize, 0),
    residents: rows.filter((r) => r.isResident).reduce((s, r) => s + r.partySize, 0),
  };
}

/** Covers a booking may still take, by resident status (quota kept back until its release). */
export function remainingCovers(
  capacity: number,
  load: SlotLoad,
  cfg: ReturnType<typeof reservationConfigOf>['residentPriority'],
  slotStart: Date,
  now: Date,
) {
  const free = Math.max(0, capacity - load.total);
  let kept = 0;
  if (cfg.mode === 'QUOTA' && now.getTime() < slotStart.getTime() - cfg.quotaReleaseMinutes * MIN) {
    const quota = Math.floor((capacity * cfg.quotaPercent) / 100);
    kept = Math.max(0, quota - load.residents);
  }
  return {
    resident: free,
    public: Math.max(0, free - kept),
    keptForResidents: Math.min(kept, free),
  };
}

/** Resident: in house (checked in, not checked out), by stay or by guest. */
async function residentStay(
  ctx: Ctx,
  propertyId: string,
  stayId?: string | null,
  guestId?: string | null,
) {
  if (stayId) {
    const s = await activeStay(ctx.db, { stayId });
    if (!s || s.propertyId !== propertyId)
      throw conflict('The guest is not in house', { reason: 'NO_ACTIVE_STAY', stayId });
    if (guestId && !s.guestIds.includes(guestId))
      throw conflict('The guest is not part of this stay', { reason: 'GUEST_NOT_IN_STAY' });
    return s;
  }
  if (guestId) {
    const stay = await ctx.db.stay.findFirst({
      where: {
        propertyId,
        checkedOutAt: null,
        reservationRoom: { status: 'CHECKED_IN', reservationGuests: { some: { guestId } } },
      },
      select: { id: true },
    });
    if (stay) return activeStay(ctx.db, { stayId: stay.id });
  }
  return null;
}

async function assertTableFree(
  ctx: Ctx,
  o: OutletRow,
  tableId: string,
  partySize: number,
  start: Date,
  end: Date,
  excludeId?: string,
) {
  const t = must(
    await ctx.db.diningTable.findFirst({ where: { id: tableId, outletId: o.id, isActive: true } }),
    'Table',
  );
  if (t.status === 'OUT_OF_SERVICE')
    throw conflict('The table is out of service', { reason: 'TABLE_OUT_OF_SERVICE' });
  if (t.capacity < partySize)
    throw conflict('The table is too small for this party', {
      reason: 'TABLE_TOO_SMALL',
      capacity: t.capacity,
    });
  const clash = await ctx.db.tableReservation.findFirst({
    where: {
      tableId,
      status: { in: [...ACTIVE] },
      startAt: { lt: end },
      endAt: { gt: start },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  });
  if (clash) throw conflict('The table is already booked for this slot', { reason: 'TABLE_TAKEN' });
}

// ───────────────────────────── create / update ─────────────────────────────

async function checkRules(
  ctx: Ctx,
  o: OutletRow,
  input: { partySize: number; start: Date; resident: boolean; excludeId?: string },
  now: Date,
) {
  const cfg = reservationConfigOf(o);
  const end = new Date(input.start.getTime() + cfg.slotMinutes * MIN);
  const tz = await timeZoneOf(ctx, o.propertyId);
  if (input.start.getTime() < now.getTime() - 15 * MIN)
    throw invalid('startAt', 'The slot is in the past', 'SLOT_PAST');
  const hours = ranges(o);
  if (hours.length) {
    const m = localMinutes(input.start, tz);
    if (!hours.some((h) => m >= h.from && m + 1 <= h.to))
      throw conflict('The outlet is closed at this time', { reason: 'OUTLET_CLOSED' });
  }
  const rp = cfg.residentPriority;
  if (rp.mode === 'ADVANCE_WINDOW') {
    const today = await businessDateOf(ctx.db, o.propertyId);
    const days = Math.round(
      (parseDay(localDay(input.start, tz)).getTime() - parseDay(today).getTime()) / 86_400_000,
    );
    const max = input.resident ? rp.residentAdvanceDays : rp.publicAdvanceDays;
    if (days > max)
      throw conflict('Booking is not open that far ahead for this guest', {
        reason: 'BOOKING_WINDOW',
        maxDays: max,
        resident: input.resident,
      });
  }
  const capacity = await capacityOf(ctx, o);
  const load = await loadOf(ctx, o.id, input.start, end, input.excludeId);
  const left = remainingCovers(capacity, load, rp, input.start, now);
  const allowed = input.resident ? left.resident : left.public;
  if (input.partySize > allowed)
    throw conflict('Not enough covers left for this slot', {
      reason:
        !input.resident && left.public < left.resident ? 'RESERVED_FOR_RESIDENTS' : 'SLOT_FULL',
      remaining: allowed,
      capacity,
    });
  return { end, tz };
}

export async function createTableReservation(
  ctx: Ctx,
  input: z.infer<typeof tableReservationBody>,
  now: Date = new Date(),
) {
  const o = await loadOutlet(ctx, input.outletId, { active: true });
  if (!input.guestId && !input.stayId && !input.guestName)
    throw invalid('guestName', 'A guest or a name is required', 'GUEST_REQUIRED');
  if (input.guestId)
    must(await ctx.db.guest.findFirst({ where: { id: input.guestId, deletedAt: null } }), 'Guest');
  const stay = await residentStay(ctx, o.propertyId, input.stayId, input.guestId);
  const start = new Date(input.startAt);
  const { end } = await checkRules(
    ctx,
    o,
    { partySize: input.partySize, start, resident: !!stay },
    now,
  );
  if (input.tableId) await assertTableFree(ctx, o, input.tableId, input.partySize, start, end);
  const r = await ctx.db.$transaction(async (tx) => {
    const row = await tx.tableReservation.create({
      data: {
        tenantId: ctx.tenantId,
        outletId: o.id,
        guestId: input.guestId ?? stay?.primaryGuestId ?? null,
        stayId: stay?.stayId ?? null,
        reservationId: stay
          ? ((
              await tx.reservationRoom.findFirst({
                where: { id: stay.reservationRoomId },
                select: { reservationId: true },
              })
            )?.reservationId ?? null)
          : null,
        guestName: input.guestName ?? null,
        phone: input.phone ?? null,
        partySize: input.partySize,
        startAt: start,
        endAt: end,
        tableId: input.tableId ?? null,
        isResident: !!stay,
        notes: input.notes ?? null,
        createdBy: ctx.userId || null,
      },
      include,
    });
    await publishRestaurantEvent(tx, RESTAURANT_EVENTS.reservationChanged, outletRef(o), {
      reservationId: row.id,
      action: 'created',
    });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.table_reservation.create',
    entity: 'table_reservation',
    entityId: r.id,
    after: { partySize: r.partySize, startAt: r.startAt.toISOString(), isResident: r.isResident },
  });
  return toReservation(r);
}

async function loadReservation(ctx: Ctx, id: string) {
  const r = must(
    await ctx.db.tableReservation.findFirst({ where: { id }, include }),
    'Reservation',
  );
  const o = await loadOutlet(ctx, r.outletId);
  return { r, o };
}

export async function updateTableReservation(
  ctx: Ctx,
  id: string,
  input: z.infer<typeof updateTableReservationBody>,
  now: Date = new Date(),
) {
  const { r, o } = await loadReservation(ctx, id);
  if (r.status !== 'BOOKED')
    throw conflict('Only a booked table can change', { reason: 'NOT_BOOKED' });
  const start = input.startAt ? new Date(input.startAt) : r.startAt;
  const partySize = input.partySize ?? r.partySize;
  let end = r.endAt;
  if (input.startAt || input.partySize !== undefined) {
    ({ end } = await checkRules(
      ctx,
      o,
      { partySize, start, resident: r.isResident, excludeId: r.id },
      now,
    ));
  }
  const tableId = input.tableId === undefined ? r.tableId : input.tableId;
  if (tableId) await assertTableFree(ctx, o, tableId, partySize, start, end, r.id);
  const u = await ctx.db.$transaction(async (tx) => {
    const row = await tx.tableReservation.update({
      where: { id },
      data: {
        partySize,
        startAt: start,
        endAt: end,
        tableId,
        ...(input.guestName !== undefined ? { guestName: input.guestName } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
      include,
    });
    await publishRestaurantEvent(tx, RESTAURANT_EVENTS.reservationChanged, outletRef(o), {
      reservationId: id,
      action: 'updated',
    });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.table_reservation.update',
    entity: 'table_reservation',
    entityId: id,
    before: toReservation(r),
    after: toReservation(u),
  });
  return toReservation(u);
}

const NEXT: Record<string, readonly string[]> = {
  BOOKED: ['SEATED', 'CANCELLED', 'NO_SHOW'],
  SEATED: ['COMPLETED'],
};

/** Status change; seating a booked table opens its order (guest and covers carried over). */
export async function setReservationStatus(
  ctx: Ctx,
  id: string,
  input: z.infer<typeof reservationStatusBody>,
) {
  const { r, o } = await loadReservation(ctx, id);
  if (r.status === input.status)
    return { reservation: toReservation(r), order: null as OrderDto | null };
  if (!(NEXT[r.status] ?? []).includes(input.status))
    throw conflict(`A ${r.status} booking cannot become ${input.status}`, {
      reason: 'BAD_TRANSITION',
      from: r.status,
    });
  let order: OrderDto | null = null;
  const tableId = input.tableId ?? r.tableId;
  if (input.status === 'SEATED' && tableId && allows(ctx, 'restaurant.orders.create'))
    order = await createOrder(ctx, {
      outletId: o.id,
      type: 'DINE_IN',
      tableId,
      guestId: r.guestId,
      covers: r.partySize,
    });
  const u = await ctx.db.$transaction(async (tx) => {
    const row = await tx.tableReservation.update({
      where: { id },
      data: { status: input.status, ...(tableId && !r.tableId ? { tableId } : {}) },
      include,
    });
    await publishRestaurantEvent(tx, RESTAURANT_EVENTS.reservationChanged, outletRef(o), {
      reservationId: id,
      action: input.status.toLowerCase(),
    });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.table_reservation.status',
    entity: 'table_reservation',
    entityId: id,
    before: { status: r.status },
    after: { status: input.status },
  });
  return { reservation: toReservation(u), order };
}

/** The day's list, in the property time zone (residents are flagged, soonest first). */
export async function listTableReservations(
  ctx: Ctx,
  q: z.infer<typeof listTableReservationsQuery>,
) {
  const o = await loadOutlet(ctx, q.outletId);
  const tz = await timeZoneOf(ctx, o.propertyId);
  const from = zonedMidnight(q.date, tz);
  const to = new Date(from.getTime() + 24 * 60 * MIN);
  const rows = await ctx.db.tableReservation.findMany({
    where: {
      outletId: q.outletId,
      startAt: { gte: from, lt: to },
      ...(q.status ? { status: q.status } : {}),
    },
    include,
    orderBy: [{ startAt: 'asc' }, { createdAt: 'asc' }],
  });
  const active = rows.filter((r) => (ACTIVE as readonly string[]).includes(r.status));
  return {
    outletId: q.outletId,
    date: q.date,
    items: rows.map(toReservation),
    covers: active.reduce((s, r) => s + r.partySize, 0),
    residentCovers: active.filter((r) => r.isResident).reduce((s, r) => s + r.partySize, 0),
  };
}

/** Slots of a day with the covers left for residents and for the public. */
export async function availability(
  ctx: Ctx,
  q: z.infer<typeof availabilityQuery>,
  now: Date = new Date(),
) {
  const o = await loadOutlet(ctx, q.outletId);
  const cfg = reservationConfigOf(o);
  const tz = await timeZoneOf(ctx, o.propertyId);
  const capacity = await capacityOf(ctx, o);
  const midnight = zonedMidnight(q.date, tz);
  const slots: {
    startAt: string;
    endAt: string;
    covers: number;
    remainingResident: number;
    remainingPublic: number;
    keptForResidents: number;
    bookable: boolean;
  }[] = [];
  const seen = new Set<number>();
  for (const h of ranges(o)) {
    for (let m = h.from; m + cfg.slotMinutes <= h.to; m += cfg.slotMinutes) {
      if (seen.has(m)) continue;
      seen.add(m);
      const start = new Date(midnight.getTime() + m * MIN);
      const end = new Date(start.getTime() + cfg.slotMinutes * MIN);
      const load = await loadOf(ctx, o.id, start, end);
      const left = remainingCovers(capacity, load, cfg.residentPriority, start, now);
      slots.push({
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        covers: load.total,
        remainingResident: left.resident,
        remainingPublic: left.public,
        keptForResidents: left.keptForResidents,
        bookable:
          start.getTime() >= now.getTime() - 15 * MIN &&
          q.partySize <= (q.resident === 'true' ? left.resident : left.public),
      });
    }
  }
  slots.sort((a, b) => a.startAt.localeCompare(b.startAt));
  return { outletId: q.outletId, date: q.date, capacity, slotMinutes: cfg.slotMinutes, slots };
}

export { iso };
