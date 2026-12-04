import type { Prisma } from '@hm/database';
import { allergyConflicts, ALLERGEN_LABELS, type Allergen } from '@hm/shared';
import type { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { loadAlerts, asTx } from '../guests/alerts.js';
import {
  assertPropertyAccess,
  conflict,
  invalid,
  must,
  num,
  parseDay,
} from '../property/common.js';
import { activeStay } from '../restaurant/orders.js';
import { hrAvailability } from '../hr/spa-link.js';
import { now, settingAt } from './clock.js';
import {
  allows,
  iso,
  i18nName,
  loadProperty,
  loadServiceRow,
  exclusionOf,
  SPA_DEPT,
  therapistInclude,
  therapistName,
  TX_OPTS,
  type Ctx,
  type TherapistRow,
  type Tx,
} from './common.js';
import {
  checkSlot,
  findSlots,
  type EngineRoom,
  type EngineService,
  type EngineTherapist,
  type Interval,
} from './engine.js';
import { publishSpaEvent, SPA_EVENTS } from './events.js';
import type {
  appointmentBody,
  availabilityQuery,
  cancelBody,
  listAppointmentsQuery,
  moveBody,
  noShowBody,
  planningQuery,
  statusBody,
} from './schemas.js';
import { spaSettings } from './settings.js';
import { spaStockOnCompleted } from './stock-hook.js';
import { addDaysTo, localDayOf, localDayRange, localStamp } from './time.js';
import { consumeEntitlement, releaseEntitlement } from './entitlements.js';

type Body<T extends z.ZodType> = z.infer<T>;

export const appointmentInclude = {
  spaService: {
    select: { id: true, nameI18n: true, durationMin: true, departmentCode: true, taxId: true },
  },
  therapist: { include: { employee: { select: { firstName: true, lastName: true } } } },
  treatmentRoom: { select: { id: true, name: true } },
  guest: {
    select: { id: true, firstName: true, lastName: true, phone: true, email: true, vip: true },
  },
  treatmentRecord: { select: { id: true } },
} as const satisfies Prisma.AppointmentInclude;
export type AppointmentRow = Prisma.AppointmentGetPayload<{ include: typeof appointmentInclude }>;

const LIVE = ['BOOKED', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED'] as const;
const OPEN = ['BOOKED', 'CONFIRMED'] as const;

export function toAppointment(a: AppointmentRow, timeZone?: string) {
  return {
    id: a.id,
    propertyId: a.propertyId,
    status: a.status,
    serviceId: a.spaServiceId,
    serviceName: i18nName(a.spaService.nameI18n),
    therapistId: a.therapistId,
    therapistName: `${a.therapist.employee.firstName} ${a.therapist.employee.lastName}`.trim(),
    treatmentRoomId: a.treatmentRoomId,
    treatmentRoomName: a.treatmentRoom?.name ?? null,
    guestId: a.guestId,
    guestName: `${a.guest.firstName} ${a.guest.lastName}`.trim(),
    guestVip: a.guest.vip,
    reservationId: a.reservationId,
    stayId: a.stayId,
    startAt: a.startAt.toISOString(),
    endAt: a.endAt.toISOString(),
    blockStartAt: iso(a.blockStartAt),
    blockEndAt: iso(a.blockEndAt),
    ...(timeZone
      ? { localStart: localStamp(a.startAt, timeZone), localEnd: localStamp(a.endAt, timeZone) }
      : {}),
    prepMin: a.prepMin,
    bufferMin: a.bufferMin,
    currency: a.currency,
    price: a.price === null ? null : num(a.price),
    preferences: (a.preferences as Record<string, unknown> | null) ?? {},
    notes: a.notes,
    allergyAlerts: (a.allergyAlerts as unknown[] | null) ?? [],
    packageEntitlementId: a.packageEntitlementId,
    settlement: a.settlement,
    settledAt: iso(a.settledAt),
    folioId: a.folioId,
    businessDate: a.businessDate ? a.businessDate.toISOString().slice(0, 10) : null,
    feeAmount: a.feeAmount === null ? null : num(a.feeAmount),
    cancelReason: a.cancelReason,
    cancelledAt: iso(a.cancelledAt),
    noShowAt: iso(a.noShowAt),
    startedAt: iso(a.startedAt),
    completedAt: iso(a.completedAt),
    reversedAt: iso(a.reversedAt),
    reversalReason: a.reversalReason,
    hasRecord: !!a.treatmentRecord,
    reminderSentAt: iso(a.reminderSentAt),
  };
}
export type AppointmentDto = ReturnType<typeof toAppointment>;

export async function loadAppointment(ctx: Ctx, id: string) {
  const a = must(
    await ctx.db.appointment.findFirst({ where: { id }, include: appointmentInclude }),
    'Appointment',
  );
  assertPropertyAccess(ctx, a.propertyId);
  return a;
}

/** `SELECT … FOR UPDATE` of an appointment (serialises its transitions and its settlement). */
export async function lockAppointment(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${id}::uuid FOR UPDATE`;
  return must(
    await tx.appointment.findFirst({ where: { id }, include: appointmentInclude }),
    'Appointment',
  );
}

export async function getAppointment(ctx: Ctx, id: string) {
  const a = await loadAppointment(ctx, id);
  const p = await loadProperty(ctx, a.propertyId);
  return toAppointment(a, p.timezone);
}

// ───────────────────────────── engine inputs ─────────────────────────────

const engineService = (s: {
  durationMin: number;
  prepMin: number;
  bufferMin: number;
  requiredSkill: string | null;
  roomTypeRequired: string | null;
  preferredTherapistGender: string | null;
}): EngineService => ({
  durationMin: s.durationMin,
  prepMin: s.prepMin,
  bufferMin: s.bufferMin,
  requiredSkill: s.requiredSkill,
  roomTypeRequired: s.roomTypeRequired,
  preferredTherapistGender: s.preferredTherapistGender,
});

/**
 * Therapists, rooms and closures of a property around a window, with their busy ranges
 * (live appointments, absences, maintenance). `excludeId` = appointment being moved.
 */
export async function loadResources(
  db: Ctx['db'] | Tx,
  propertyId: string,
  window: Interval,
  excludeId?: string,
) {
  const d = db as Tx;
  const from = new Date(window.start);
  const to = new Date(window.end);
  const [therapists, rooms, appts, unav, prop] = await Promise.all([
    d.therapist.findMany({
      where: { isActive: true, OR: [{ propertyId }, { propertyId: null }] },
      include: therapistInclude,
      orderBy: { createdAt: 'asc' },
    }),
    d.treatmentRoom.findMany({
      where: { propertyId, isActive: true, deletedAt: null },
      orderBy: [{ sort: 'asc' }, { name: 'asc' }],
    }),
    d.appointment.findMany({
      where: {
        propertyId,
        status: { in: [...LIVE] },
        blockStartAt: { lt: to },
        blockEndAt: { gt: from },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { therapistId: true, treatmentRoomId: true, blockStartAt: true, blockEndAt: true },
    }),
    d.spaUnavailability.findMany({
      where: { propertyId, startAt: { lt: to }, endAt: { gt: from } },
    }),
    d.property.findFirst({ where: { id: propertyId }, select: { timezone: true } }),
  ]);
  // L10: approved leaves block every linked therapist; HR-mode therapists work their published shifts.
  const hr = await hrAvailability(
    d,
    therapists.map((t) => t.employeeId),
    window,
    prop?.timezone ?? 'UTC',
  );
  const range = (a: { blockStartAt: Date | null; blockEndAt: Date | null }): Interval => ({
    start: a.blockStartAt!.getTime(),
    end: a.blockEndAt!.getTime(),
  });
  const span = (u: { startAt: Date; endAt: Date }): Interval => ({
    start: u.startAt.getTime(),
    end: u.endAt.getTime(),
  });
  const engineTherapists: EngineTherapist[] = therapists.map((t: TherapistRow) => ({
    id: t.id,
    name: therapistName(t),
    gender: t.gender,
    skills: t.skills,
    hours:
      t.hoursSource === 'HR'
        ? (hr.get(t.employeeId)?.hours ?? [])
        : t.hours.map((h) => ({ weekday: h.weekday, startMin: h.startMin, endMin: h.endMin })),
    busy: [
      ...appts.filter((a) => a.therapistId === t.id).map(range),
      ...unav.filter((u) => u.therapistId === t.id).map(span),
      ...(hr.get(t.employeeId)?.leaves ?? []),
    ],
  }));
  const engineRooms: EngineRoom[] = rooms.map((r) => ({
    id: r.id,
    name: r.name,
    capabilities: r.capabilities,
    busy: [
      ...appts.filter((a) => a.treatmentRoomId === r.id).map(range),
      ...unav.filter((u) => u.treatmentRoomId === r.id).map(span),
    ],
  }));
  const closures = unav.filter((u) => u.kind === 'CLOSURE').map(span);
  return { therapists: engineTherapists, rooms: engineRooms, closures };
}

/** Window large enough for the busy ranges of a local day (± the longest preparation). */
const dayWindow = (day: string, tz: string): Interval => {
  const r = localDayRange(day, tz);
  return { start: r.start.getTime() - 6 * 3_600_000, end: r.end.getTime() + 6 * 3_600_000 };
};

/** Free slots of a treatment on a day (OP-62), sorted (time, preference, fair load). */
export async function availability(ctx: Ctx, q: Body<typeof availabilityQuery>) {
  const p = await loadProperty(ctx, q.propertyId);
  const s = await loadServiceRow(ctx, q.serviceId, { active: true });
  if (s.propertyId !== p.id)
    throw invalid('serviceId', 'The treatment belongs to another property');
  const res = await loadResources(
    ctx.db,
    p.id,
    dayWindow(q.date, p.timezone),
    q.excludeAppointmentId,
  );
  const step = await settingAt(ctx, spaSettings.slotStepMin, p.id);
  const slots = findSlots(engineService(s), res.therapists, res.rooms, {
    day: q.date,
    timeZone: p.timezone,
    stepMin: step,
    notBefore: now().getTime(),
    gender: q.gender,
    strictGender: q.strictGender ?? false,
    therapistId: q.therapistId,
    roomId: q.roomId,
    closures: res.closures,
  });
  return {
    date: q.date,
    timezone: p.timezone,
    serviceId: s.id,
    durationMin: s.durationMin,
    slots: slots.slice(0, q.limit).map((x) => ({
      ...x,
      localStart: localStamp(new Date(x.start), p.timezone),
      localEnd: localStamp(new Date(x.end), p.timezone),
    })),
    total: slots.length,
  };
}

// ───────────────────────────── alerts (EX-44) ─────────────────────────────

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

export interface SpaAlert {
  kind: 'ALLERGY' | 'CONTRAINDICATION' | 'RECORDED_CONTRAINDICATION' | 'BLACKLIST';
  /** Allergen code or product (ALLERGY), contra-indication (CONTRAINDICATION). */
  item?: string;
  label?: string;
  /** The guest allergy text that raised the alert. */
  allergy?: string;
  /** RECORDED_CONTRAINDICATION: detail only for spa.records.read. */
  restricted?: boolean;
  detail?: string;
}

/** Guest allergies vs the products of the treatment: allergen codes and free words. */
export function allergyAlertsFor(
  guestAllergies: readonly string[],
  serviceAllergens: readonly string[],
) {
  const out: SpaAlert[] = [];
  for (const c of allergyConflicts(guestAllergies, serviceAllergens))
    out.push({
      kind: 'ALLERGY',
      item: c.allergen,
      label: ALLERGEN_LABELS[c.allergen as Allergen].fr,
      allergy: c.allergy,
    });
  for (const a of serviceAllergens) {
    if (out.some((o) => o.item === a)) continue;
    const word = norm(a.replace(/_/g, ' '));
    const hit = guestAllergies.find((g) => {
      const t = norm(g);
      return word.length >= 3 && t.length >= 3 && (t.includes(word) || word.includes(t));
    });
    if (hit) out.push({ kind: 'ALLERGY', item: a, label: a, allergy: hit });
  }
  return out;
}

async function alertsFor(
  ctx: Ctx,
  guestId: string,
  service: { allergens: string[]; contraindications: string[] },
) {
  const info = (await loadAlerts(asTx(ctx.db), [guestId])).get(guestId);
  const out: SpaAlert[] = [];
  if (info?.blacklisted) out.push({ kind: 'BLACKLIST', detail: info.blacklistReason ?? undefined });
  out.push(...allergyAlertsFor(info?.allergies ?? [], service.allergens));
  for (const c of service.contraindications)
    out.push({ kind: 'CONTRAINDICATION', item: c, label: c });
  const records = await ctx.db.treatmentRecord.findMany({
    where: { guestId, contraindications: { not: null } },
    select: { contraindications: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: 5,
  });
  const recorded = records.filter((r) => r.contraindications?.trim());
  if (recorded.length) {
    const canRead = allows(ctx, 'spa.records.read');
    out.push({
      kind: 'RECORDED_CONTRAINDICATION',
      restricted: !canRead,
      ...(canRead ? { detail: recorded.map((r) => r.contraindications).join(' | ') } : {}),
    });
  }
  return out;
}

/** Alerts a booking would raise (shown before confirming). */
export async function previewAlerts(ctx: Ctx, guestId: string, serviceId: string) {
  const s = await loadServiceRow(ctx, serviceId);
  must(await ctx.db.guest.findFirst({ where: { id: guestId, deletedAt: null } }), 'Guest');
  return { alerts: await alertsFor(ctx, guestId, s) };
}

// ───────────────────────────── booking ─────────────────────────────

function slotTaken(err: unknown): never {
  const which = exclusionOf(err);
  if (which)
    throw conflict(
      which === 'ROOM'
        ? 'The treatment room was just booked by someone else'
        : 'The therapist was just booked by someone else',
      { reason: 'SLOT_TAKEN', resource: which },
    );
  throw err;
}

/**
 * Books an appointment (OP-62). The therapist and the room are those picked from the proposals,
 * or the best free pair at that time; both are re-checked against the hours, closures and current
 * bookings, then the GiST exclusion on the busy range settles any race (409 SLOT_TAKEN).
 */
export async function createAppointment(ctx: Ctx, input: Body<typeof appointmentBody>) {
  const p = await loadProperty(ctx, input.propertyId);
  const s = await loadServiceRow(ctx, input.serviceId, { active: true });
  if (s.propertyId !== p.id)
    throw invalid('serviceId', 'The treatment belongs to another property');
  must(await ctx.db.guest.findFirst({ where: { id: input.guestId, deletedAt: null } }), 'Guest');
  const startAt = new Date(input.startAt);
  if (startAt.getTime() < now().getTime() - 5 * 60_000)
    throw invalid('startAt', 'The appointment would start in the past', 'IN_THE_PAST');

  const alerts = await alertsFor(ctx, input.guestId, s);
  if (alerts.length && !input.acknowledgeAlerts)
    throw new AppError('CONFLICT', undefined, {
      detail:
        'The client file raises alerts (allergies, contra-indications): acknowledge them to book',
      meta: { reason: 'ALERTS', alerts },
    });

  // Resident: the stay given, else the guest's in-house stay (charge to room later).
  let stay = input.stayId ? await activeStay(ctx.db, { stayId: input.stayId }) : null;
  if (input.stayId && (!stay || !stay.guestIds.includes(input.guestId)))
    throw conflict('The guest is not in house on this stay', { reason: 'NO_ACTIVE_STAY' });
  if (!stay) {
    const own = await ctx.db.stay.findFirst({
      where: {
        propertyId: p.id,
        checkedOutAt: null,
        reservationRoom: {
          status: 'CHECKED_IN',
          reservationGuests: { some: { guestId: input.guestId } },
        },
      },
      select: { id: true },
    });
    if (own) stay = await activeStay(ctx.db, { stayId: own.id });
  }

  const day = localDayOf(startAt, p.timezone);
  const res = await loadResources(ctx.db, p.id, dayWindow(day, p.timezone));
  const es = engineService(s);
  let therapistId = input.therapistId;
  let roomId: string | null = input.treatmentRoomId ?? null;
  if (!therapistId) {
    const pick = findSlots(es, res.therapists, res.rooms, {
      day,
      timeZone: p.timezone,
      stepMin: 1,
      gender: input.preferences?.gender,
      roomId: input.treatmentRoomId,
      closures: res.closures,
    }).find((x) => x.start === startAt.toISOString());
    if (!pick) throw conflict('No therapist and room are free at that time', { reason: 'NO_SLOT' });
    therapistId = pick.therapistId;
    roomId = pick.roomId;
  } else {
    const t = res.therapists.find((x) => x.id === therapistId);
    if (!t) throw invalid('therapistId', 'Unknown or inactive therapist', 'THERAPIST_UNKNOWN');
    if (!roomId && res.rooms.length) {
      const pick = findSlots(es, [t], res.rooms, {
        day,
        timeZone: p.timezone,
        stepMin: 1,
        closures: res.closures,
      }).find((x) => x.start === startAt.toISOString());
      roomId = pick?.roomId ?? null;
    }
    const room = roomId ? (res.rooms.find((r) => r.id === roomId) ?? null) : null;
    if (roomId && !room)
      throw invalid('treatmentRoomId', 'Unknown or inactive room', 'ROOM_UNKNOWN');
    const why = checkSlot(es, t, room, res.rooms.length > 0, startAt, {
      timeZone: p.timezone,
      closures: res.closures,
    });
    if (why) throw conflict('The slot is not available', { reason: why });
  }

  const endAt = new Date(startAt.getTime() + s.durationMin * 60_000);
  const a = await ctx.db
    .$transaction(async (tx) => {
      let entitlementId: string | null = null;
      if (input.packageEntitlementId) {
        await consumeEntitlement(tx, input.packageEntitlementId, {
          type: 'SPA',
          refId: s.id,
          guestId: input.guestId,
        });
        entitlementId = input.packageEntitlementId;
      }
      const row = await tx.appointment.create({
        data: {
          tenantId: ctx.tenantId,
          propertyId: p.id,
          reservationId: stay
            ? ((
                await tx.reservationRoom.findUnique({
                  where: { id: stay.reservationRoomId },
                  select: { reservationId: true },
                })
              )?.reservationId ?? null)
            : null,
          stayId: stay?.stayId ?? null,
          guestId: input.guestId,
          spaServiceId: s.id,
          therapistId: therapistId!,
          treatmentRoomId: roomId,
          startAt,
          endAt,
          prepMin: s.prepMin,
          bufferMin: s.bufferMin,
          status: 'BOOKED',
          preferences: (input.preferences ?? {}) as Prisma.InputJsonValue,
          currency: s.currency,
          price: entitlementId ? 0n : s.price,
          notes: input.notes ?? null,
          allergyAlerts: alerts.length ? (alerts as unknown as Prisma.InputJsonValue) : undefined,
          packageEntitlementId: entitlementId,
          createdBy: ctx.actorId,
        },
        include: appointmentInclude,
      });
      await publishSpaEvent(tx, SPA_EVENTS.appointmentChanged, p.id, {
        appointmentId: row.id,
        action: 'booked',
      });
      return row;
    }, TX_OPTS)
    .catch(slotTaken);
  await ctx.audit({
    action: 'spa.appointment.create',
    entity: 'appointment',
    entityId: a.id,
    after: {
      serviceId: s.id,
      therapistId,
      roomId,
      startAt: startAt.toISOString(),
      alerts: alerts.map((x) => x.kind),
    },
  });
  return toAppointment(a, p.timezone);
}

/** Moves an appointment (time, therapist, room) — drag and drop on the planning. */
export async function moveAppointment(ctx: Ctx, id: string, input: Body<typeof moveBody>) {
  const a0 = await loadAppointment(ctx, id);
  if (!OPEN.includes(a0.status as (typeof OPEN)[number]))
    throw conflict('Only a booked appointment can be moved', {
      reason: 'NOT_MOVABLE',
      status: a0.status,
    });
  const p = await loadProperty(ctx, a0.propertyId);
  const s = await loadServiceRow(ctx, a0.spaServiceId);
  const startAt = new Date(input.startAt);
  if (startAt.getTime() < now().getTime() - 5 * 60_000)
    throw invalid('startAt', 'The appointment would start in the past', 'IN_THE_PAST');
  const therapistId = input.therapistId ?? a0.therapistId;
  const day = localDayOf(startAt, p.timezone);
  const res = await loadResources(ctx.db, p.id, dayWindow(day, p.timezone), id);
  const t = res.therapists.find((x) => x.id === therapistId);
  if (!t) throw invalid('therapistId', 'Unknown or inactive therapist', 'THERAPIST_UNKNOWN');
  // Same prep / cleaning as booked (the catalogue may have changed since).
  const es: EngineService = { ...engineService(s), prepMin: a0.prepMin, bufferMin: a0.bufferMin };
  let roomId = input.treatmentRoomId === undefined ? a0.treatmentRoomId : input.treatmentRoomId;
  let room = roomId ? (res.rooms.find((r) => r.id === roomId) ?? null) : null;
  if (
    room &&
    checkSlot(es, t, room, true, startAt, { timeZone: p.timezone, closures: res.closures }) ===
      'ROOM_BUSY' &&
    input.treatmentRoomId === undefined
  ) {
    // The cabin is taken at the new time: another compatible one is picked.
    const pick = findSlots(es, [t], res.rooms, {
      day,
      timeZone: p.timezone,
      stepMin: 1,
      closures: res.closures,
    }).find((x) => x.start === startAt.toISOString());
    if (pick?.roomId) {
      roomId = pick.roomId;
      room = res.rooms.find((r) => r.id === roomId) ?? null;
    }
  }
  const why = checkSlot(es, t, room, res.rooms.length > 0, startAt, {
    timeZone: p.timezone,
    closures: res.closures,
  });
  if (why) throw conflict('The new slot is not available', { reason: why });
  const endAt = new Date(startAt.getTime() + (a0.endAt.getTime() - a0.startAt.getTime()));
  const a = await ctx.db
    .$transaction(async (tx) => {
      const cur = await lockAppointment(tx, id);
      if (!OPEN.includes(cur.status as (typeof OPEN)[number]))
        throw conflict('Only a booked appointment can be moved', { reason: 'NOT_MOVABLE' });
      const row = await tx.appointment.update({
        where: { id },
        data: { startAt, endAt, therapistId, treatmentRoomId: roomId, reminderSentAt: null },
        include: appointmentInclude,
      });
      await publishSpaEvent(tx, SPA_EVENTS.appointmentChanged, p.id, {
        appointmentId: id,
        action: 'moved',
      });
      return row;
    }, TX_OPTS)
    .catch(slotTaken);
  await ctx.audit({
    action: 'spa.appointment.move',
    entity: 'appointment',
    entityId: id,
    before: {
      startAt: a0.startAt.toISOString(),
      therapistId: a0.therapistId,
      roomId: a0.treatmentRoomId,
    },
    after: { startAt: startAt.toISOString(), therapistId, roomId },
  });
  return toAppointment(a, p.timezone);
}

const NEXT: Record<string, readonly string[]> = {
  CONFIRMED: ['BOOKED'],
  IN_PROGRESS: ['BOOKED', 'CONFIRMED'],
  COMPLETED: ['BOOKED', 'CONFIRMED', 'IN_PROGRESS'],
};

/**
 * Confirm, start or complete. Completing freezes the appointment (database guard): a package
 * treatment is settled at once (its revenue was posted with the package), the products of the
 * treatment leave the spa store (L12 hook).
 */
export async function setStatus(ctx: Ctx, id: string, input: Body<typeof statusBody>) {
  const a0 = await loadAppointment(ctx, id);
  if (a0.status === input.status) return getAppointment(ctx, id);
  const p = await loadProperty(ctx, a0.propertyId);
  const a = await ctx.db.$transaction(async (tx) => {
    const cur = await lockAppointment(tx, id);
    if (cur.status === input.status) return cur;
    if (!NEXT[input.status]!.includes(cur.status))
      throw conflict(`An appointment ${cur.status} cannot become ${input.status}`, {
        reason: 'BAD_TRANSITION',
        status: cur.status,
      });
    const at = now();
    const data: Prisma.AppointmentUncheckedUpdateInput = { status: input.status };
    if (input.status === 'IN_PROGRESS') data.startedAt = at;
    if (input.status === 'COMPLETED') {
      data.completedAt = at;
      if (!cur.startedAt) data.startedAt = cur.startAt < at ? cur.startAt : at;
      const prop = await tx.property.findFirstOrThrow({
        where: { id: cur.propertyId },
        select: { businessDate: true },
      });
      data.businessDate = prop.businessDate;
      if (cur.packageEntitlementId || (cur.price ?? 0n) === 0n) {
        data.settlement = cur.packageEntitlementId ? 'PACKAGE' : 'NONE';
        data.settledAt = at;
      }
      await spaStockOnCompleted(ctx, tx, {
        id: cur.id,
        propertyId: cur.propertyId,
        serviceId: cur.spaServiceId,
        label: i18nName(cur.spaService.nameI18n),
      });
    }
    const row = await tx.appointment.update({ where: { id }, data, include: appointmentInclude });
    await publishSpaEvent(tx, SPA_EVENTS.appointmentChanged, cur.propertyId, {
      appointmentId: id,
      action: input.status.toLowerCase(),
    });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: `spa.appointment.${input.status.toLowerCase()}`,
    entity: 'appointment',
    entityId: id,
    before: { status: a0.status },
    after: { status: a.status },
  });
  return toAppointment(a, p.timezone);
}

/** Fee of a late cancellation / no-show (integer, percent of the price), 0 when waived. */
export function feeOf(price: bigint, percent: number): bigint {
  return (price * BigInt(percent)) / 100n;
}

/**
 * Cancels a booked appointment with the policy: free until `spa.free_cancellation_hours` before
 * the start, then `spa.late_cancellation_fee_percent` of the price (recorded on the appointment,
 * charged with the usual settlement). Waiving the fee needs spa.services.manage. The slot is
 * released at once (the exclusion constraint ignores cancelled appointments).
 */
export async function cancelAppointment(ctx: Ctx, id: string, input: Body<typeof cancelBody>) {
  const a0 = await loadAppointment(ctx, id);
  if (a0.status === 'CANCELLED') return getAppointment(ctx, id);
  if (!OPEN.includes(a0.status as (typeof OPEN)[number]))
    throw conflict('Only a booked appointment can be cancelled', {
      reason: 'NOT_CANCELLABLE',
      status: a0.status,
    });
  if (input.waiveFee && !allows(ctx, 'spa.services.manage'))
    throw new AppError('FORBIDDEN', undefined, {
      detail: 'Waiving the fee needs spa.services.manage',
      meta: { permission: 'spa.services.manage' },
    });
  const p = await loadProperty(ctx, a0.propertyId);
  const [freeHours, percent] = await Promise.all([
    settingAt(ctx, spaSettings.freeCancellationHours, p.id),
    settingAt(ctx, spaSettings.lateCancellationFeePercent, p.id),
  ]);
  const late = a0.startAt.getTime() - now().getTime() < freeHours * 3_600_000;
  const fee =
    late && !input.waiveFee && !a0.packageEntitlementId ? feeOf(a0.price ?? 0n, percent) : 0n;
  const a = await ctx.db.$transaction(async (tx) => {
    const cur = await lockAppointment(tx, id);
    if (!OPEN.includes(cur.status as (typeof OPEN)[number]))
      throw conflict('Only a booked appointment can be cancelled', { reason: 'NOT_CANCELLABLE' });
    if (cur.packageEntitlementId) await releaseEntitlement(tx, cur.packageEntitlementId);
    const row = await tx.appointment.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        cancelledAt: now(),
        cancelledBy: ctx.actorId,
        cancelReason: input.reason,
        feeAmount: fee,
        ...(fee === 0n ? { settlement: 'NONE', settledAt: now() } : {}),
      },
      include: appointmentInclude,
    });
    await publishSpaEvent(tx, SPA_EVENTS.appointmentChanged, cur.propertyId, {
      appointmentId: id,
      action: 'cancelled',
    });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.appointment.cancel',
    entity: 'appointment',
    entityId: id,
    before: { status: a0.status },
    after: { reason: input.reason, late, fee: num(fee), waived: input.waiveFee },
  });
  return toAppointment(a, p.timezone);
}

/** No-show once the start time has passed: fee `spa.no_show_fee_percent` (waivable). */
export async function markNoShow(ctx: Ctx, id: string, input: Body<typeof noShowBody>) {
  const a0 = await loadAppointment(ctx, id);
  if (a0.status === 'NO_SHOW') return getAppointment(ctx, id);
  if (!OPEN.includes(a0.status as (typeof OPEN)[number]))
    throw conflict('Only a booked appointment can be a no-show', {
      reason: 'NOT_CANCELLABLE',
      status: a0.status,
    });
  if (a0.startAt.getTime() > now().getTime())
    throw conflict('The appointment has not started yet', { reason: 'TOO_EARLY' });
  if (input.waiveFee && !allows(ctx, 'spa.services.manage'))
    throw new AppError('FORBIDDEN', undefined, {
      detail: 'Waiving the fee needs spa.services.manage',
      meta: { permission: 'spa.services.manage' },
    });
  const p = await loadProperty(ctx, a0.propertyId);
  const percent = await settingAt(ctx, spaSettings.noShowFeePercent, p.id);
  const fee = !input.waiveFee && !a0.packageEntitlementId ? feeOf(a0.price ?? 0n, percent) : 0n;
  const a = await ctx.db.$transaction(async (tx) => {
    const cur = await lockAppointment(tx, id);
    if (!OPEN.includes(cur.status as (typeof OPEN)[number]))
      throw conflict('Only a booked appointment can be a no-show', { reason: 'NOT_CANCELLABLE' });
    const row = await tx.appointment.update({
      where: { id },
      data: {
        status: 'NO_SHOW',
        noShowAt: now(),
        feeAmount: fee,
        ...(fee === 0n ? { settlement: 'NONE', settledAt: now() } : {}),
      },
      include: appointmentInclude,
    });
    await publishSpaEvent(tx, SPA_EVENTS.appointmentChanged, cur.propertyId, {
      appointmentId: id,
      action: 'no_show',
    });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.appointment.no_show',
    entity: 'appointment',
    entityId: id,
    after: { fee: num(fee), waived: input.waiveFee },
  });
  return toAppointment(a, p.timezone);
}

// ───────────────────────────── lists & planning ─────────────────────────────

export async function listAppointments(ctx: Ctx, q: Body<typeof listAppointmentsQuery>) {
  const p = await loadProperty(ctx, q.propertyId);
  const from = localDayRange(q.from, p.timezone).start;
  const to = localDayRange(q.to, p.timezone).end;
  const rows = await ctx.db.appointment.findMany({
    where: {
      propertyId: p.id,
      startAt: { gte: from, lt: to },
      ...(q.therapistId ? { therapistId: q.therapistId } : {}),
      ...(q.guestId ? { guestId: q.guestId } : {}),
      ...(q.status ? { status: q.status } : {}),
    },
    include: appointmentInclude,
    orderBy: { startAt: 'asc' },
    take: 1000,
  });
  return { items: rows.map((a) => toAppointment(a, p.timezone)) };
}

/** Planning of a day: therapists × hours and rooms, appointments and unavailabilities (local). */
export async function planning(ctx: Ctx, q: Body<typeof planningQuery>) {
  const p = await loadProperty(ctx, q.propertyId);
  const range = localDayRange(q.date, p.timezone);
  const [therapists, rooms, appts, unav] = await Promise.all([
    ctx.db.therapist.findMany({
      where: { isActive: true, OR: [{ propertyId: p.id }, { propertyId: null }] },
      include: therapistInclude,
      orderBy: { createdAt: 'asc' },
    }),
    ctx.db.treatmentRoom.findMany({
      where: { propertyId: p.id, isActive: true, deletedAt: null },
      orderBy: [{ sort: 'asc' }, { name: 'asc' }],
    }),
    ctx.db.appointment.findMany({
      where: { propertyId: p.id, startAt: { gte: range.start, lt: range.end } },
      include: appointmentInclude,
      orderBy: { startAt: 'asc' },
    }),
    ctx.db.spaUnavailability.findMany({
      where: { propertyId: p.id, startAt: { lt: range.end }, endAt: { gt: range.start } },
    }),
  ]);
  const weekday = new Date(`${q.date}T00:00:00Z`).getUTCDay();
  // L10: shifts and leaves of the therapists linked to HR.
  const hr = await hrAvailability(
    ctx.db,
    therapists.map((t) => t.employeeId),
    { start: range.start.getTime(), end: range.end.getTime() },
    p.timezone,
  );
  const leaveSpans = therapists.flatMap((t) =>
    (hr.get(t.employeeId)?.leaves ?? []).map((l, i) => ({
      id: `leave:${t.id}:${i}`,
      kind: 'ABSENCE',
      therapistId: t.id,
      treatmentRoomId: null,
      localStart: localStamp(Math.max(l.start, range.start.getTime()), p.timezone),
      localEnd: localStamp(Math.min(l.end, range.end.getTime() - 60_000), p.timezone),
      reason: 'LEAVE',
    })),
  );
  return {
    date: q.date,
    timezone: p.timezone,
    businessDate: p.businessDate.toISOString().slice(0, 10),
    therapists: therapists.map((t) => ({
      id: t.id,
      name: therapistName(t),
      gender: t.gender,
      skills: t.skills,
      color: t.color,
      hoursSource: t.hoursSource,
      hours: (t.hoursSource === 'HR' ? (hr.get(t.employeeId)?.hours ?? []) : t.hours)
        .filter((h) => h.weekday === weekday)
        .map((h) => ({ startMin: h.startMin, endMin: h.endMin })),
    })),
    rooms: rooms.map((r) => ({ id: r.id, name: r.name, capabilities: r.capabilities })),
    appointments: appts.map((a) => toAppointment(a, p.timezone)),
    unavailabilities: unav
      .map((u) => ({
        id: u.id,
        kind: u.kind,
        therapistId: u.therapistId,
        treatmentRoomId: u.treatmentRoomId,
        localStart: localStamp(u.startAt < range.start ? range.start : u.startAt, p.timezone),
        localEnd: localStamp(
          u.endAt > range.end ? new Date(range.end.getTime() - 60_000) : u.endAt,
          p.timezone,
        ),
        reason: u.reason,
      }))
      .concat(leaveSpans.map((l) => ({ ...l, reason: l.reason as string | null }))),
    nextDay: addDaysTo(q.date, 1),
  };
}

export { parseDay, SPA_DEPT };
