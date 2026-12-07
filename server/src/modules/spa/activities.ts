/**
 * Activities (OP-65): catalogue (excursions, sports, kids club…), slots with a capacity and a
 * guide, bookings per participant. The slot counter (`activity_slots.booked`) is updated under
 * `SELECT … FOR UPDATE`, so concurrent bookings are serialised and the capacity is never exceeded
 * (also a CHECK booked <= capacity in the database). Settlement: room charge or immediate payment
 * (shared with the spa), corrections by counter-entry.
 */
import type { Prisma } from '@hm/database';
import type { z } from 'zod';
import {
  assertPropertyAccess,
  conflict,
  invalid,
  must,
  num,
  parseDay,
} from '../property/common.js';
import { activeStay } from '../restaurant/orders.js';
import { now } from './clock.js';
import {
  ACTIVITY_DEPT,
  allows,
  departmentTaxes,
  i18nName,
  iso,
  loadProperty,
  requirePermission,
  SRC,
  TX_OPTS,
  type Ctx,
  type Tx,
} from './common.js';
import { consumeEntitlement, releaseEntitlement } from './entitlements.js';
import { publishActivityEvent } from './events.js';
import type {
  activityBody,
  activityUpdate,
  bookingBody,
  bookingCancelBody,
  bookingsQuery,
  payBody,
  roomChargeBody,
  slotBody,
  slotsQuery,
  slotUpdate,
} from './schemas.js';
import { chargeToRoom, payNow, reversePostings, type SettleOps } from './settle.js';
import { localDayRange, localStamp } from './time.js';

type Body<T extends z.ZodType> = z.infer<T>;

// ───────────────────────────── catalogue ─────────────────────────────

const activityInclude = {
  guideEmployee: { select: { id: true, firstName: true, lastName: true } },
} as const satisfies Prisma.ActivityInclude;
type ActivityRow = Prisma.ActivityGetPayload<{ include: typeof activityInclude }>;

const personName = (e: { firstName: string; lastName: string } | null | undefined) =>
  e ? `${e.firstName} ${e.lastName}`.trim() : null;

export const toActivity = (a: ActivityRow) => ({
  id: a.id,
  propertyId: a.propertyId,
  name: a.nameI18n as Record<string, string>,
  label: i18nName(a.nameI18n),
  description: (a.descriptionI18n as Record<string, string> | null) ?? null,
  category: a.category ?? 'OTHER',
  currency: a.currency,
  pricePerPerson: num(a.pricePerPerson),
  capacity: a.capacity,
  durationMin: a.durationMin,
  guideEmployeeId: a.guideEmployeeId,
  guideName: personName(a.guideEmployee),
  taxId: a.taxId,
  meetingPoint: a.meetingPoint,
  minAge: a.minAge,
  isActive: a.isActive,
});

async function loadActivity(ctx: Ctx, id: string) {
  const a = must(
    await ctx.db.activity.findFirst({ where: { id, deletedAt: null }, include: activityInclude }),
    'Activity',
  );
  assertPropertyAccess(ctx, a.propertyId);
  return a;
}

async function checkGuide(ctx: Ctx, id: string | null | undefined) {
  if (id) must(await ctx.db.employee.findFirst({ where: { id, deletedAt: null } }), 'Guide');
}

export async function listActivities(ctx: Ctx, propertyId?: string) {
  if (propertyId) assertPropertyAccess(ctx, propertyId);
  const rows = await ctx.db.activity.findMany({
    where: { deletedAt: null, ...(propertyId ? { propertyId } : {}) },
    include: activityInclude,
    orderBy: { createdAt: 'asc' },
  });
  return { items: rows.map(toActivity) };
}

export async function createActivity(ctx: Ctx, input: Body<typeof activityBody>) {
  await loadProperty(ctx, input.propertyId);
  await checkGuide(ctx, input.guideEmployeeId);
  if (input.taxId)
    must(await ctx.db.tax.findFirst({ where: { id: input.taxId, deletedAt: null } }), 'Tax');
  const a = await ctx.db.activity.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: input.propertyId,
      nameI18n: input.name,
      descriptionI18n: input.description ?? undefined,
      category: input.category,
      pricePerPerson: BigInt(input.pricePerPerson),
      capacity: input.capacity,
      durationMin: input.durationMin ?? null,
      guideEmployeeId: input.guideEmployeeId ?? null,
      taxId: input.taxId ?? null,
      meetingPoint: input.meetingPoint ?? null,
      minAge: input.minAge ?? null,
      isActive: input.isActive,
    },
    include: activityInclude,
  });
  await ctx.audit({
    action: 'activities.activity.create',
    entity: 'activity',
    entityId: a.id,
    after: toActivity(a),
  });
  return toActivity(a);
}

export async function updateActivity(ctx: Ctx, id: string, input: Body<typeof activityUpdate>) {
  const before = await loadActivity(ctx, id);
  await checkGuide(ctx, input.guideEmployeeId);
  const a = await ctx.db.activity.update({
    where: { id },
    data: {
      ...(input.name ? { nameI18n: input.name } : {}),
      ...(input.description !== undefined ? { descriptionI18n: input.description } : {}),
      ...(input.category ? { category: input.category } : {}),
      ...(input.pricePerPerson !== undefined
        ? { pricePerPerson: BigInt(input.pricePerPerson) }
        : {}),
      ...(input.capacity !== undefined ? { capacity: input.capacity } : {}),
      ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
      ...(input.guideEmployeeId !== undefined ? { guideEmployeeId: input.guideEmployeeId } : {}),
      ...(input.taxId !== undefined ? { taxId: input.taxId } : {}),
      ...(input.meetingPoint !== undefined ? { meetingPoint: input.meetingPoint } : {}),
      ...(input.minAge !== undefined ? { minAge: input.minAge } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    },
    include: activityInclude,
  });
  await ctx.audit({
    action: 'activities.activity.update',
    entity: 'activity',
    entityId: id,
    before: toActivity(before),
    after: toActivity(a),
  });
  return toActivity(a);
}

// ───────────────────────────── slots ─────────────────────────────

const slotInclude = {
  activity: { include: activityInclude },
  guideEmployee: { select: { id: true, firstName: true, lastName: true } },
} as const satisfies Prisma.ActivitySlotInclude;
type SlotRow = Prisma.ActivitySlotGetPayload<{ include: typeof slotInclude }>;

const toSlot = (s: SlotRow, timeZone?: string) => ({
  id: s.id,
  activityId: s.activityId,
  activityName: i18nName(s.activity.nameI18n),
  category: s.activity.category ?? 'OTHER',
  startAt: s.startAt.toISOString(),
  endAt: s.endAt.toISOString(),
  ...(timeZone
    ? { localStart: localStamp(s.startAt, timeZone), localEnd: localStamp(s.endAt, timeZone) }
    : {}),
  capacity: s.capacity,
  booked: s.booked,
  remaining: Math.max(0, s.capacity - s.booked),
  guideEmployeeId: s.guideEmployeeId ?? s.activity.guideEmployeeId,
  guideName: personName(s.guideEmployee) ?? personName(s.activity.guideEmployee),
  pricePerPerson: num(s.activity.pricePerPerson),
  currency: s.activity.currency,
  isCancelled: s.isCancelled,
  notes: s.notes,
});

/** `SELECT … FOR UPDATE` of a slot: the capacity counter is only changed under this lock. */
async function lockSlot(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM activity_slots WHERE id = ${id}::uuid FOR UPDATE`;
  return must(await tx.activitySlot.findFirst({ where: { id }, include: slotInclude }), 'Slot');
}

export async function listSlots(ctx: Ctx, q: Body<typeof slotsQuery>) {
  const p = await loadProperty(ctx, q.propertyId);
  const from = localDayRange(q.from, p.timezone).start;
  const to = localDayRange(q.to, p.timezone).end;
  const rows = await ctx.db.activitySlot.findMany({
    where: {
      startAt: { gte: from, lt: to },
      activity: { propertyId: p.id, deletedAt: null },
      ...(q.activityId ? { activityId: q.activityId } : {}),
    },
    include: slotInclude,
    orderBy: { startAt: 'asc' },
    take: 1000,
  });
  return { timezone: p.timezone, items: rows.map((s) => toSlot(s, p.timezone)) };
}

export async function createSlot(ctx: Ctx, activityId: string, input: Body<typeof slotBody>) {
  const a = await loadActivity(ctx, activityId);
  const startAt = new Date(input.startAt);
  const endAt = input.endAt
    ? new Date(input.endAt)
    : new Date(startAt.getTime() + (a.durationMin ?? 60) * 60_000);
  await checkGuide(ctx, input.guideEmployeeId);
  const s = await ctx.db.$transaction(async (tx) => {
    const row = await tx.activitySlot.create({
      data: {
        tenantId: ctx.tenantId,
        activityId,
        startAt,
        endAt,
        capacity: input.capacity ?? a.capacity,
        guideEmployeeId: input.guideEmployeeId ?? null,
        notes: input.notes ?? null,
      },
      include: slotInclude,
    });
    await publishActivityEvent(tx, a.propertyId, { slotId: row.id, action: 'created' });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'activities.slot.create',
    entity: 'activity_slot',
    entityId: s.id,
    after: toSlot(s),
  });
  return toSlot(s);
}

/** Capacity, guide, notes or cancellation of a slot (never below what is already booked). */
export async function updateSlot(ctx: Ctx, id: string, input: Body<typeof slotUpdate>) {
  const s0 = must(
    await ctx.db.activitySlot.findFirst({ where: { id }, include: slotInclude }),
    'Slot',
  );
  assertPropertyAccess(ctx, s0.activity.propertyId);
  await checkGuide(ctx, input.guideEmployeeId);
  const s = await ctx.db.$transaction(async (tx) => {
    const cur = await lockSlot(tx, id);
    if (input.capacity !== undefined && input.capacity < cur.booked)
      throw conflict('The capacity cannot go below the places already booked', {
        reason: 'CAPACITY_BELOW_BOOKED',
        booked: cur.booked,
      });
    if (input.isCancelled && cur.booked > 0)
      throw conflict('Cancel the bookings of the slot first', {
        reason: 'SLOT_HAS_BOOKINGS',
        booked: cur.booked,
      });
    const row = await tx.activitySlot.update({
      where: { id },
      data: {
        ...(input.capacity !== undefined ? { capacity: input.capacity } : {}),
        ...(input.guideEmployeeId !== undefined ? { guideEmployeeId: input.guideEmployeeId } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.isCancelled !== undefined ? { isCancelled: input.isCancelled } : {}),
      },
      include: slotInclude,
    });
    await publishActivityEvent(tx, cur.activity.propertyId, { slotId: id, action: 'updated' });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'activities.slot.update',
    entity: 'activity_slot',
    entityId: id,
    before: toSlot(s0),
    after: toSlot(s),
  });
  return toSlot(s);
}

// ───────────────────────────── bookings ─────────────────────────────

const bookingInclude = {
  slot: { include: slotInclude },
  guest: { select: { id: true, firstName: true, lastName: true } },
} as const satisfies Prisma.ActivityBookingInclude;
type BookingRow = Prisma.ActivityBookingGetPayload<{ include: typeof bookingInclude }>;

export const toBooking = (b: BookingRow) => ({
  id: b.id,
  slotId: b.slotId,
  activityId: b.slot.activityId,
  activityName: i18nName(b.slot.activity.nameI18n),
  propertyId: b.slot.activity.propertyId,
  startAt: b.slot.startAt.toISOString(),
  guestId: b.guestId,
  guestName: `${b.guest.firstName} ${b.guest.lastName}`.trim(),
  stayId: b.stayId,
  participants: b.participants,
  participantNames: (b.participantNames as string[] | null) ?? [],
  status: b.status,
  currency: b.currency,
  unitPrice: b.unitPrice === null ? null : num(b.unitPrice),
  amount: b.amount === null ? null : num(b.amount),
  packageEntitlementId: b.packageEntitlementId,
  settlement: b.settlement,
  settledAt: iso(b.settledAt),
  folioId: b.folioId,
  cancelledAt: iso(b.cancelledAt),
  cancelReason: b.cancelReason,
  notes: b.notes,
});

async function loadBooking(ctx: Ctx, id: string) {
  const b = must(
    await ctx.db.activityBooking.findFirst({ where: { id }, include: bookingInclude }),
    'Booking',
  );
  assertPropertyAccess(ctx, b.slot.activity.propertyId);
  return b;
}

async function lockBooking(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM activity_bookings WHERE id = ${id}::uuid FOR UPDATE`;
  return must(
    await tx.activityBooking.findFirst({ where: { id }, include: bookingInclude }),
    'Booking',
  );
}

export async function getBooking(ctx: Ctx, id: string) {
  return toBooking(await loadBooking(ctx, id));
}

export async function listBookings(ctx: Ctx, q: Body<typeof bookingsQuery>) {
  const p = await loadProperty(ctx, q.propertyId);
  const range =
    q.from && q.to
      ? { gte: localDayRange(q.from, p.timezone).start, lt: localDayRange(q.to, p.timezone).end }
      : undefined;
  const rows = await ctx.db.activityBooking.findMany({
    where: {
      slot: { activity: { propertyId: p.id }, ...(range ? { startAt: range } : {}) },
      ...(q.slotId ? { slotId: q.slotId } : {}),
      ...(q.guestId ? { guestId: q.guestId } : {}),
    },
    include: bookingInclude,
    orderBy: { createdAt: 'desc' },
    take: 500,
  });
  return {
    timezone: p.timezone,
    items: rows.map((r) => {
      const b = toBooking(r);
      return { ...b, localStart: localStamp(new Date(b.startAt), p.timezone) };
    }),
  };
}

/** Books places on a slot (capacity counter locked; 409 SLOT_FULL when it does not fit). */
export async function createBooking(ctx: Ctx, input: Body<typeof bookingBody>) {
  const s0 = must(
    await ctx.db.activitySlot.findFirst({ where: { id: input.slotId }, include: slotInclude }),
    'Slot',
  );
  assertPropertyAccess(ctx, s0.activity.propertyId);
  must(await ctx.db.guest.findFirst({ where: { id: input.guestId, deletedAt: null } }), 'Guest');
  if (input.participantNames && input.participantNames.length > input.participants)
    throw invalid('participantNames', 'More names than participants');
  let stayId: string | null = null;
  if (input.stayId) {
    const stay = await activeStay(ctx.db, { stayId: input.stayId });
    if (!stay || !stay.guestIds.includes(input.guestId))
      throw conflict('The guest is not in house on this stay', { reason: 'NO_ACTIVE_STAY' });
    stayId = stay.stayId;
  }
  const b = await ctx.db.$transaction(async (tx) => {
    const slot = await lockSlot(tx, input.slotId);
    if (slot.isCancelled || !slot.activity.isActive)
      throw conflict('The slot is cancelled', { reason: 'SLOT_CANCELLED' });
    if (slot.startAt.getTime() <= now().getTime())
      throw conflict('The slot has already started', { reason: 'SLOT_STARTED' });
    if (slot.booked + input.participants > slot.capacity)
      throw conflict('Not enough places left on this slot', {
        reason: 'SLOT_FULL',
        remaining: slot.capacity - slot.booked,
      });
    let covered = false;
    if (input.packageEntitlementId) {
      await consumeEntitlement(tx, input.packageEntitlementId, {
        type: 'ACTIVITY',
        refId: slot.activityId,
        guestId: input.guestId,
        units: input.participants,
      });
      covered = true;
    }
    await tx.activitySlot.update({
      where: { id: slot.id },
      data: { booked: { increment: input.participants } },
    });
    const unit = slot.activity.pricePerPerson;
    const row = await tx.activityBooking.create({
      data: {
        tenantId: ctx.tenantId,
        slotId: slot.id,
        guestId: input.guestId,
        stayId,
        participants: input.participants,
        participantNames: input.participantNames
          ? (input.participantNames as Prisma.InputJsonValue)
          : undefined,
        currency: slot.activity.currency,
        unitPrice: unit,
        amount: covered ? 0n : unit * BigInt(input.participants),
        packageEntitlementId: input.packageEntitlementId ?? null,
        ...(covered ? { settlement: 'PACKAGE', settledAt: now() } : {}),
        notes: input.notes ?? null,
        createdBy: ctx.actorId,
      },
      include: bookingInclude,
    });
    await publishActivityEvent(tx, slot.activity.propertyId, {
      slotId: slot.id,
      bookingId: row.id,
      action: 'booked',
    });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'activities.booking.create',
    entity: 'activity_booking',
    entityId: b.id,
    after: { slotId: b.slotId, participants: b.participants, amount: num(b.amount ?? 0n) },
  });
  return toBooking(b);
}

/**
 * Cancels a booking: the places go back to the slot (under the slot lock). A booking already
 * charged or paid is reversed (counter-entries, folio.reverse); a package booking gives its
 * rights back.
 */
export async function cancelBooking(ctx: Ctx, id: string, input: Body<typeof bookingCancelBody>) {
  const b0 = await loadBooking(ctx, id);
  if (b0.status === 'CANCELLED') return toBooking(b0);
  if (b0.status !== 'BOOKED')
    throw conflict('Only a booked place can be cancelled', {
      reason: 'NOT_CANCELLABLE',
      status: b0.status,
    });
  const posted =
    !!b0.folioId && (b0.settlement === 'ROOM' || b0.settlement === 'PAID' || !b0.settledAt);
  if (posted) {
    requirePermission(
      ctx,
      'folio.reverse',
      'Cancelling a settled booking reverses it: folio.reverse',
    );
    await reversePostings(ctx, b0.folioId!, b0.id, [SRC.booking, SRC.activityFee], input.reason);
  }
  const b = await ctx.db.$transaction(async (tx) => {
    const cur = await lockBooking(tx, id);
    if (cur.status === 'CANCELLED') return cur;
    await lockSlot(tx, cur.slotId);
    await tx.activitySlot.update({
      where: { id: cur.slotId },
      data: { booked: { decrement: cur.participants } },
    });
    if (cur.packageEntitlementId)
      await releaseEntitlement(tx, cur.packageEntitlementId, cur.participants);
    const row = await tx.activityBooking.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        cancelledAt: now(),
        cancelledBy: ctx.actorId,
        cancelReason: input.reason,
      },
      include: bookingInclude,
    });
    await publishActivityEvent(tx, cur.slot.activity.propertyId, {
      slotId: cur.slotId,
      bookingId: id,
      action: 'cancelled',
    });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'activities.booking.cancel',
    entity: 'activity_booking',
    entityId: id,
    after: { reason: input.reason, reversed: posted },
  });
  return toBooking(b);
}

/** Attendance after the slot: ATTENDED or NO_SHOW (the places stay counted). */
export async function setBookingStatus(ctx: Ctx, id: string, status: 'ATTENDED' | 'NO_SHOW') {
  const b0 = await loadBooking(ctx, id);
  if (b0.status === status) return toBooking(b0);
  if (b0.status !== 'BOOKED')
    throw conflict('The booking is closed', { reason: 'NOT_BOOKED', status: b0.status });
  const b = await ctx.db.activityBooking.update({
    where: { id },
    data: { status },
    include: bookingInclude,
  });
  await ctx.audit({
    action: `activities.booking.${status.toLowerCase()}`,
    entity: 'activity_booking',
    entityId: id,
  });
  return toBooking(b);
}

function opsFor(id: string): SettleOps {
  let row: BookingRow | null = null;
  return {
    name: 'activities.booking',
    async lock(tx) {
      row = await lockBooking(tx, id);
      return {
        id,
        propertyId: row.slot.activity.propertyId,
        guestId: row.guestId,
        currency: row.currency,
        folioId: row.folioId,
        settledAt: row.settledAt,
        stayId: row.stayId,
      };
    },
    async lines(tx) {
      const b = row!;
      if (b.status === 'CANCELLED')
        throw conflict('The booking is cancelled', { reason: 'CANCELLED' });
      if (!b.amount || b.amount <= 0n)
        throw conflict('Nothing to settle', { reason: 'NOTHING_DUE' });
      const a = b.slot.activity;
      return [
        {
          type: 'ACTIVITY',
          label: `Activité — ${i18nName(a.nameI18n)} (${b.participants} pers.)`,
          departmentCode: ACTIVITY_DEPT,
          qty: b.participants,
          gross: b.amount,
          taxes: await departmentTaxes(tx, a.propertyId, a.taxId, 'ACTIVITY'),
          sourceType: SRC.booking,
        },
      ];
    },
    async setFolio(tx, folioId) {
      await tx.activityBooking.update({ where: { id }, data: { folioId } });
    },
    async markSettled(tx, d) {
      await tx.activityBooking.update({
        where: { id },
        data: {
          folioId: d.folioId,
          settlement: d.settlement,
          settledAt: now(),
          businessDate: parseDay(d.businessDate),
          ...(d.stayId ? { stayId: d.stayId } : {}),
        },
      });
    },
    changed: (tx) =>
      publishActivityEvent(tx, row!.slot.activity.propertyId, { bookingId: id, action: 'settled' }),
  };
}

export async function chargeBooking(ctx: Ctx, id: string, input: Body<typeof roomChargeBody>) {
  await loadBooking(ctx, id);
  const r = await chargeToRoom(ctx, opsFor(id), input.stayId);
  return {
    booking: await getBooking(ctx, id),
    folioId: r.folioId,
    alreadyCharged: r.alreadySettled,
  };
}

export async function payBooking(ctx: Ctx, id: string, input: Body<typeof payBody>) {
  await loadBooking(ctx, id);
  const r = await payNow(ctx, opsFor(id), input);
  return { booking: await getBooking(ctx, id), ...r };
}

export { allows };
