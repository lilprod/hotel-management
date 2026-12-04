import type { Prisma } from '@hm/database';
import { hhmmToMinutes, minutesToHhmm } from '@hm/shared';
import type { z } from 'zod';
import { assertPropertyAccess, conflict, invalid, must, parseDay } from '../property/common.js';
import {
  i18nName,
  iso,
  loadProperty,
  loadServiceRow,
  num,
  SPA_DEPT,
  therapistInclude,
  therapistName,
  TX_OPTS,
  type Ctx,
  type TherapistRow,
} from './common.js';
import { publishSpaEvent, SPA_EVENTS } from './events.js';
import type {
  hoursBody,
  listServicesQuery,
  roomBody,
  roomUpdate,
  serviceBody,
  serviceUpdate,
  therapistBody,
  therapistUpdate,
  unavailabilityBody,
  unavailabilityQuery,
} from './schemas.js';
import { localDayRange, localStamp } from './time.js';

type Body<T extends z.ZodType> = z.infer<T>;
type ServiceRow = Prisma.SpaServiceGetPayload<object>;

// ───────────────────────────── services ─────────────────────────────

export const toService = (s: ServiceRow) => ({
  id: s.id,
  propertyId: s.propertyId,
  name: s.nameI18n as Record<string, string>,
  label: i18nName(s.nameI18n),
  description: (s.descriptionI18n as Record<string, string> | null) ?? null,
  category: s.category,
  durationMin: s.durationMin,
  prepMin: s.prepMin,
  bufferMin: s.bufferMin,
  currency: s.currency,
  price: num(s.price),
  taxId: s.taxId,
  requiredSkill: s.requiredSkill,
  roomTypeRequired: s.roomTypeRequired,
  preferredTherapistGender: s.preferredTherapistGender,
  allergens: s.allergens,
  contraindications: s.contraindications,
  departmentCode: s.departmentCode ?? SPA_DEPT,
  recipeId: s.recipeId,
  sort: s.sort,
  isActive: s.isActive,
});

async function checkRefs(
  ctx: Ctx,
  propertyId: string,
  taxId?: string | null,
  recipeId?: string | null,
) {
  if (taxId) must(await ctx.db.tax.findFirst({ where: { id: taxId, deletedAt: null } }), 'Tax');
  if (recipeId) {
    const r = must(await ctx.db.recipe.findFirst({ where: { id: recipeId } }), 'Recipe');
    if (r.kind !== 'SPA_SERVICE')
      throw invalid('recipeId', 'The recipe must be a spa recipe', 'RECIPE_KIND');
  }
  void propertyId;
}

export async function listServices(ctx: Ctx, q: Body<typeof listServicesQuery>) {
  if (q.propertyId) assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.spaService.findMany({
    where: {
      deletedAt: null,
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      ...(q.active !== undefined ? { isActive: q.active } : {}),
    },
    orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }],
  });
  return { items: rows.map(toService) };
}

export async function createService(ctx: Ctx, input: Body<typeof serviceBody>) {
  await loadProperty(ctx, input.propertyId);
  await checkRefs(ctx, input.propertyId, input.taxId, input.recipeId);
  const s = await ctx.db.$transaction(async (tx) => {
    const row = await tx.spaService.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: input.propertyId,
        nameI18n: input.name,
        descriptionI18n: input.description ?? undefined,
        category: input.category ?? null,
        durationMin: input.durationMin,
        prepMin: input.prepMin,
        bufferMin: input.bufferMin,
        price: BigInt(input.price),
        taxId: input.taxId ?? null,
        requiredSkill: input.requiredSkill ?? null,
        roomTypeRequired: input.roomTypeRequired ?? null,
        preferredTherapistGender: input.preferredTherapistGender ?? null,
        allergens: input.allergens,
        contraindications: input.contraindications,
        departmentCode: input.departmentCode ?? null,
        recipeId: input.recipeId ?? null,
        sort: input.sort,
        isActive: input.isActive,
      },
    });
    await publishSpaEvent(tx, SPA_EVENTS.planningChanged, row.propertyId, { serviceId: row.id });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.service.create',
    entity: 'spa_service',
    entityId: s.id,
    after: toService(s),
  });
  return toService(s);
}

export async function updateService(ctx: Ctx, id: string, input: Body<typeof serviceUpdate>) {
  const before = await loadServiceRow(ctx, id);
  await checkRefs(ctx, before.propertyId, input.taxId, input.recipeId);
  const data: Prisma.SpaServiceUncheckedUpdateInput = {};
  if (input.name) data.nameI18n = input.name;
  if (input.description !== undefined) data.descriptionI18n = input.description;
  if (input.category !== undefined) data.category = input.category;
  if (input.durationMin !== undefined) data.durationMin = input.durationMin;
  if (input.prepMin !== undefined) data.prepMin = input.prepMin;
  if (input.bufferMin !== undefined) data.bufferMin = input.bufferMin;
  if (input.price !== undefined) data.price = BigInt(input.price);
  if (input.taxId !== undefined) data.taxId = input.taxId;
  if (input.requiredSkill !== undefined) data.requiredSkill = input.requiredSkill;
  if (input.roomTypeRequired !== undefined) data.roomTypeRequired = input.roomTypeRequired;
  if (input.preferredTherapistGender !== undefined)
    data.preferredTherapistGender = input.preferredTherapistGender;
  if (input.allergens !== undefined) data.allergens = input.allergens;
  if (input.contraindications !== undefined) data.contraindications = input.contraindications;
  if (input.departmentCode !== undefined) data.departmentCode = input.departmentCode;
  if (input.recipeId !== undefined) data.recipeId = input.recipeId;
  if (input.sort !== undefined) data.sort = input.sort;
  if (input.isActive !== undefined) data.isActive = input.isActive;
  const s = await ctx.db.spaService.update({ where: { id }, data });
  await ctx.audit({
    action: 'spa.service.update',
    entity: 'spa_service',
    entityId: id,
    before: toService(before),
    after: toService(s),
  });
  return toService(s);
}

/** Retires a treatment (kept for the history of its appointments). */
export async function deleteService(ctx: Ctx, id: string) {
  await loadServiceRow(ctx, id);
  await ctx.db.spaService.update({
    where: { id },
    data: { deletedAt: new Date(), isActive: false },
  });
  await ctx.audit({ action: 'spa.service.delete', entity: 'spa_service', entityId: id });
  return { id, deleted: true };
}

// ───────────────────────────── therapists ─────────────────────────────

export const toTherapist = (t: TherapistRow) => ({
  id: t.id,
  propertyId: t.propertyId,
  employeeId: t.employeeId,
  userId: t.employee.userId,
  name: therapistName(t),
  firstName: t.employee.firstName,
  lastName: t.employee.lastName,
  gender: t.gender,
  skills: t.skills,
  color: t.color,
  hoursSource: t.hoursSource,
  isActive: t.isActive,
  hours: t.hours.map((h) => ({
    weekday: h.weekday,
    start: minutesToHhmm(h.startMin),
    end: minutesToHhmm(h.endMin),
  })),
});

export async function loadTherapist(ctx: Ctx, id: string) {
  const t = must(
    await ctx.db.therapist.findFirst({ where: { id }, include: therapistInclude }),
    'Therapist',
  );
  if (t.propertyId) assertPropertyAccess(ctx, t.propertyId);
  return t;
}

export async function listTherapists(ctx: Ctx, propertyId: string | undefined) {
  if (propertyId) assertPropertyAccess(ctx, propertyId);
  const rows = await ctx.db.therapist.findMany({
    where: propertyId ? { OR: [{ propertyId }, { propertyId: null }] } : {},
    include: therapistInclude,
    orderBy: { createdAt: 'asc' },
  });
  return { items: rows.map(toTherapist) };
}

export async function createTherapist(ctx: Ctx, input: Body<typeof therapistBody>) {
  await loadProperty(ctx, input.propertyId);
  if (!input.employeeId && (!input.firstName || !input.lastName))
    throw invalid('firstName', 'A name is required to create the employee', 'NAME_REQUIRED');
  const t = await ctx.db.$transaction(async (tx) => {
    let employeeId = input.employeeId;
    if (employeeId) {
      must(await tx.employee.findFirst({ where: { id: employeeId, deletedAt: null } }), 'Employee');
      if (await tx.therapist.findFirst({ where: { employeeId } }))
        throw conflict('This employee is already a therapist', { reason: 'ALREADY_THERAPIST' });
    } else {
      const dept = await tx.department.findFirst({
        where: { propertyId: input.propertyId, code: SPA_DEPT },
      });
      const e = await tx.employee.create({
        data: {
          tenantId: ctx.tenantId,
          departmentId: dept?.id ?? null,
          firstName: input.firstName!,
          lastName: input.lastName!,
          position: 'Praticien(ne) spa',
          skills: input.skills,
        },
      });
      employeeId = e.id;
    }
    const row = await tx.therapist.create({
      data: {
        tenantId: ctx.tenantId,
        employeeId,
        propertyId: input.propertyId,
        gender: input.gender ?? null,
        skills: input.skills,
        color: input.color ?? null,
        isActive: input.isActive,
        ...(input.hoursSource ? { hoursSource: input.hoursSource } : {}),
      },
      include: therapistInclude,
    });
    await publishSpaEvent(tx, SPA_EVENTS.planningChanged, input.propertyId, {
      therapistId: row.id,
    });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.therapist.create',
    entity: 'therapist',
    entityId: t.id,
    after: toTherapist(t),
  });
  return toTherapist(t);
}

export async function updateTherapist(ctx: Ctx, id: string, input: Body<typeof therapistUpdate>) {
  const before = await loadTherapist(ctx, id);
  const t = await ctx.db.$transaction(async (tx) => {
    if (input.firstName || input.lastName)
      await tx.employee.update({
        where: { id: before.employeeId },
        data: {
          ...(input.firstName ? { firstName: input.firstName } : {}),
          ...(input.lastName ? { lastName: input.lastName } : {}),
        },
      });
    return tx.therapist.update({
      where: { id },
      data: {
        ...(input.gender !== undefined ? { gender: input.gender } : {}),
        ...(input.skills !== undefined ? { skills: input.skills } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.hoursSource !== undefined ? { hoursSource: input.hoursSource } : {}),
      },
      include: therapistInclude,
    });
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.therapist.update',
    entity: 'therapist',
    entityId: id,
    before: toTherapist(before),
    after: toTherapist(t),
  });
  return toTherapist(t);
}

/**
 * Weekly hours of a therapist (replaces the plan). Hook for L10: when HR shifts exist, a later
 * lot can derive these intervals from the published `staff_schedules` instead.
 */
export async function setHours(ctx: Ctx, id: string, input: Body<typeof hoursBody>) {
  const t = await loadTherapist(ctx, id);
  const rows = input.hours.map((h) => ({
    weekday: h.weekday,
    startMin: hhmmToMinutes(h.start),
    endMin: hhmmToMinutes(h.end),
  }));
  for (const d of [0, 1, 2, 3, 4, 5, 6]) {
    const day = rows.filter((r) => r.weekday === d).sort((a, b) => a.startMin - b.startMin);
    for (let i = 1; i < day.length; i++)
      if (day[i]!.startMin < day[i - 1]!.endMin)
        throw invalid('hours', 'Two intervals of the same day overlap', 'HOURS_OVERLAP');
  }
  const out = await ctx.db.$transaction(async (tx) => {
    await tx.therapistHour.deleteMany({ where: { therapistId: id } });
    if (rows.length)
      await tx.therapistHour.createMany({
        data: rows.map((r) => ({ tenantId: ctx.tenantId, therapistId: id, ...r })),
      });
    if (t.propertyId)
      await publishSpaEvent(tx, SPA_EVENTS.planningChanged, t.propertyId, { therapistId: id });
    return tx.therapist.findFirstOrThrow({ where: { id }, include: therapistInclude });
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.therapist.hours',
    entity: 'therapist',
    entityId: id,
    before: toTherapist(t).hours,
    after: input.hours,
  });
  return toTherapist(out);
}

// ───────────────────────────── treatment rooms ─────────────────────────────

type RoomRow = Prisma.TreatmentRoomGetPayload<object>;
export const toRoom = (r: RoomRow) => ({
  id: r.id,
  propertyId: r.propertyId,
  name: r.name,
  capabilities: r.capabilities,
  sort: r.sort,
  isActive: r.isActive,
});

async function loadRoom(ctx: Ctx, id: string) {
  const r = must(
    await ctx.db.treatmentRoom.findFirst({ where: { id, deletedAt: null } }),
    'Treatment room',
  );
  assertPropertyAccess(ctx, r.propertyId);
  return r;
}

export async function listRooms(ctx: Ctx, propertyId: string | undefined) {
  if (propertyId) assertPropertyAccess(ctx, propertyId);
  const rows = await ctx.db.treatmentRoom.findMany({
    where: { deletedAt: null, ...(propertyId ? { propertyId } : {}) },
    orderBy: [{ sort: 'asc' }, { name: 'asc' }],
  });
  return { items: rows.map(toRoom) };
}

export async function createRoom(ctx: Ctx, input: Body<typeof roomBody>) {
  await loadProperty(ctx, input.propertyId);
  const r = await ctx.db.$transaction(async (tx) => {
    const row = await tx.treatmentRoom.create({
      data: { tenantId: ctx.tenantId, ...input },
    });
    await publishSpaEvent(tx, SPA_EVENTS.planningChanged, row.propertyId, { roomId: row.id });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.room.create',
    entity: 'treatment_room',
    entityId: r.id,
    after: toRoom(r),
  });
  return toRoom(r);
}

export async function updateRoom(ctx: Ctx, id: string, input: Body<typeof roomUpdate>) {
  const before = await loadRoom(ctx, id);
  const r = await ctx.db.treatmentRoom.update({ where: { id }, data: input });
  await ctx.audit({
    action: 'spa.room.update',
    entity: 'treatment_room',
    entityId: id,
    before: toRoom(before),
    after: toRoom(r),
  });
  return toRoom(r);
}

// ───────────────────────────── unavailabilities ─────────────────────────────

type UnavRow = Prisma.SpaUnavailabilityGetPayload<object>;
const toUnavailability = (u: UnavRow) => ({
  id: u.id,
  propertyId: u.propertyId,
  kind: u.kind,
  therapistId: u.therapistId,
  treatmentRoomId: u.treatmentRoomId,
  startAt: iso(u.startAt)!,
  endAt: iso(u.endAt)!,
  reason: u.reason,
});

export async function listUnavailabilities(ctx: Ctx, q: Body<typeof unavailabilityQuery>) {
  const p = await loadProperty(ctx, q.propertyId);
  const from = localDayRange(q.from, p.timezone).start;
  const to = localDayRange(q.to, p.timezone).end;
  const rows = await ctx.db.spaUnavailability.findMany({
    where: { propertyId: p.id, startAt: { lt: to }, endAt: { gt: from } },
    orderBy: { startAt: 'asc' },
  });
  return {
    timezone: p.timezone,
    items: rows.map((u) => ({
      ...toUnavailability(u),
      localStart: localStamp(u.startAt, p.timezone),
      localEnd: localStamp(u.endAt, p.timezone),
    })),
  };
}

/**
 * Absence of a therapist, maintenance of a cabin or closure of the spa. Appointments already
 * booked in the period are not moved silently: they are returned so the desk can reschedule them.
 */
export async function createUnavailability(ctx: Ctx, input: Body<typeof unavailabilityBody>) {
  await loadProperty(ctx, input.propertyId);
  const therapistId = input.kind === 'ABSENCE' ? input.therapistId : null;
  const treatmentRoomId = input.kind === 'MAINTENANCE' ? input.treatmentRoomId : null;
  if (input.kind === 'ABSENCE' && !therapistId)
    throw invalid('therapistId', 'An absence names a therapist', 'THERAPIST_REQUIRED');
  if (input.kind === 'MAINTENANCE' && !treatmentRoomId)
    throw invalid('treatmentRoomId', 'A maintenance names a room', 'ROOM_REQUIRED');
  if (therapistId) await loadTherapist(ctx, therapistId);
  if (treatmentRoomId) await loadRoom(ctx, treatmentRoomId);
  const startAt = new Date(input.startAt);
  const endAt = new Date(input.endAt);
  const u = await ctx.db.$transaction(async (tx) => {
    const row = await tx.spaUnavailability.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: input.propertyId,
        kind: input.kind,
        therapistId: therapistId ?? null,
        treatmentRoomId: treatmentRoomId ?? null,
        startAt,
        endAt,
        reason: input.reason ?? null,
        createdBy: ctx.actorId,
      },
    });
    await publishSpaEvent(tx, SPA_EVENTS.planningChanged, input.propertyId, {
      unavailabilityId: row.id,
    });
    return row;
  }, TX_OPTS);
  const affected = await ctx.db.appointment.findMany({
    where: {
      propertyId: input.propertyId,
      status: { in: ['BOOKED', 'CONFIRMED'] },
      blockStartAt: { lt: endAt },
      blockEndAt: { gt: startAt },
      ...(therapistId ? { therapistId } : {}),
      ...(treatmentRoomId ? { treatmentRoomId } : {}),
    },
    select: { id: true, startAt: true },
  });
  await ctx.audit({
    action: 'spa.unavailability.create',
    entity: 'spa_unavailability',
    entityId: u.id,
    after: toUnavailability(u),
  });
  return {
    ...toUnavailability(u),
    affectedAppointments: affected.map((a) => ({ id: a.id, startAt: a.startAt.toISOString() })),
  };
}

export async function deleteUnavailability(ctx: Ctx, id: string) {
  const u = must(await ctx.db.spaUnavailability.findFirst({ where: { id } }), 'Unavailability');
  assertPropertyAccess(ctx, u.propertyId);
  await ctx.db.spaUnavailability.delete({ where: { id } });
  await ctx.audit({
    action: 'spa.unavailability.delete',
    entity: 'spa_unavailability',
    entityId: id,
    before: toUnavailability(u),
  });
  return { id, deleted: true };
}

export { parseDay };
