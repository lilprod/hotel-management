import type { Prisma } from '@hm/database';
import { hhmmToMinutes } from '@hm/shared';
import type { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { publishSpaEvent } from '../spa/events.js';
import {
  addDaysTo,
  localDayOf,
  localMinutesOf,
  localStamp,
  localToInstant,
  weekdayOf,
} from '../spa/time.js';
import {
  blockingConflicts,
  detectConflicts,
  plannedMinutes,
  type Conflict,
  type ShiftSpan,
} from './conflicts.js';
import {
  conflict,
  day,
  invalid,
  iso,
  loadDepartment,
  loadEmployee,
  loadProperty,
  must,
  now,
  parseDay,
  propertyOfEmployee,
  settingAt,
  TX_OPTS,
  type Ctx,
  type EmployeeRow,
} from './common.js';
import { HR_EVENTS, notifyUsers, publish } from './events.js';
import type {
  copyWeekBody,
  publishBody,
  scheduleQuery,
  shiftBody,
  shiftTemplateBody,
  shiftTemplateUpdate,
  shiftUpdate,
} from './schemas.js';
import { hrSettings } from './settings.js';

type In<T extends z.ZodType> = z.infer<T>;

// ───────────────────────────── shift templates ─────────────────────────────

const toTemplate = (t: {
  id: string;
  departmentId: string;
  name: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  color: string | null;
  isActive: boolean;
}) => ({
  id: t.id,
  departmentId: t.departmentId,
  name: t.name,
  startTime: t.startTime,
  endTime: t.endTime,
  breakMinutes: t.breakMinutes,
  color: t.color,
  isActive: t.isActive,
  /** The shift ends on the next day. */
  overnight: hhmmToMinutes(t.endTime) <= hhmmToMinutes(t.startTime),
});

export async function listTemplates(
  ctx: Ctx,
  q: { departmentId?: string | undefined; active?: boolean | undefined },
) {
  if (q.departmentId) await loadDepartment(ctx, q.departmentId);
  const rows = await ctx.db.shiftTemplate.findMany({
    where: {
      ...(q.departmentId ? { departmentId: q.departmentId } : {}),
      ...(q.active !== undefined ? { isActive: q.active } : {}),
    },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  return { items: rows.map(toTemplate) };
}

export async function createTemplate(ctx: Ctx, input: In<typeof shiftTemplateBody>) {
  await loadDepartment(ctx, input.departmentId);
  const row = await ctx.db.shiftTemplate.create({
    data: { tenantId: ctx.tenantId, ...input, color: input.color ?? null },
  });
  await ctx.audit({
    action: 'hr.shift_template.create',
    entity: 'shift_template',
    entityId: row.id,
    after: toTemplate(row),
  });
  return toTemplate(row);
}

export async function updateTemplate(ctx: Ctx, id: string, input: In<typeof shiftTemplateUpdate>) {
  const before = must(await ctx.db.shiftTemplate.findFirst({ where: { id } }), 'Shift template');
  await loadDepartment(ctx, before.departmentId);
  const start = input.startTime ?? before.startTime;
  const end = input.endTime ?? before.endTime;
  if (start === end) throw invalid('endTime', 'A shift needs a duration', 'ZERO_DURATION');
  const row = await ctx.db.shiftTemplate.update({
    where: { id },
    data: { ...input, ...(input.color !== undefined ? { color: input.color ?? null } : {}) },
  });
  await ctx.audit({
    action: 'hr.shift_template.update',
    entity: 'shift_template',
    entityId: id,
    before: toTemplate(before),
    after: toTemplate(row),
  });
  return toTemplate(row);
}

/** Templates are never deleted (existing shifts reference them): they are deactivated. */
export async function deactivateTemplate(ctx: Ctx, id: string) {
  return updateTemplate(ctx, id, { isActive: false });
}

// ───────────────────────────── shift mapping ─────────────────────────────

const shiftInclude = {
  shiftTemplate: { select: { id: true, name: true, color: true } },
} as const satisfies Prisma.StaffScheduleInclude;
type ShiftRow = Prisma.StaffScheduleGetPayload<{ include: typeof shiftInclude }>;

export function toShift(s: ShiftRow, tz: string) {
  return {
    id: s.id,
    employeeId: s.employeeId,
    departmentId: s.departmentId,
    date: day(s.date)!,
    startAt: s.startAt.toISOString(),
    endAt: s.endAt.toISOString(),
    localStart: localStamp(s.startAt, tz),
    localEnd: localStamp(s.endAt, tz),
    breakMinutes: s.breakMinutes,
    plannedMinutes: plannedMinutes({
      start: s.startAt.getTime(),
      end: s.endAt.getTime(),
      breakMinutes: s.breakMinutes,
    }),
    status: s.status,
    note: s.note,
    shiftTemplateId: s.shiftTemplateId,
    templateName: s.shiftTemplate?.name ?? null,
    color: s.shiftTemplate?.color ?? null,
    publishedAt: iso(s.publishedAt),
  };
}

/** Instants of a local shift; an end at or before the start means the next day. */
export function shiftInstants(date: string, startTime: string, endTime: string, tz: string) {
  const s = hhmmToMinutes(startTime);
  const e = hhmmToMinutes(endTime);
  const startAt = localToInstant(date, s, tz);
  const endAt = e > s ? localToInstant(date, e, tz) : localToInstant(addDaysTo(date, 1), e, tz);
  return { startAt, endAt };
}

const weekStartOf = (date: string) => addDaysTo(date, -((weekdayOf(date) + 6) % 7));

// ───────────────────────────── conflicts ─────────────────────────────

interface CheckInput {
  employeeId: string;
  date: string;
  startAt: Date;
  endAt: Date;
  breakMinutes: number;
  excludeId?: string | undefined;
}

/** Conflicts of a candidate shift against the planning and the leaves of the employee. */
export async function checkShift(
  ctx: Ctx,
  propertyId: string,
  tz: string,
  c: CheckInput,
): Promise<Conflict[]> {
  const weekStart = weekStartOf(c.date);
  const weekEnd = addDaysTo(weekStart, 6);
  const others = await ctx.db.staffSchedule.findMany({
    where: {
      employeeId: c.employeeId,
      date: { gte: parseDay(addDaysTo(weekStart, -1)), lte: parseDay(addDaysTo(weekEnd, 1)) },
      ...(c.excludeId ? { id: { not: c.excludeId } } : {}),
    },
  });
  const spans: ShiftSpan[] = others.map((o) => ({
    id: o.id,
    employeeId: o.employeeId,
    date: day(o.date)!,
    start: o.startAt.getTime(),
    end: o.endAt.getTime(),
    breakMinutes: o.breakMinutes,
  }));
  const lastDay = localDayOf(new Date(c.endAt.getTime() - 1), tz);
  const coveredDays = lastDay > c.date ? [c.date, lastDay] : [c.date];
  const leaves = await ctx.db.leave.findMany({
    where: {
      employeeId: c.employeeId,
      status: { in: ['REQUESTED', 'APPROVED'] },
      fromDate: { lte: parseDay(lastDay) },
      toDate: { gte: parseDay(c.date) },
    },
  });
  const [restH, maxH] = await Promise.all([
    settingAt(ctx, hrSettings.minRestHours, propertyId),
    settingAt(ctx, hrSettings.maxWeeklyHours, propertyId),
  ]);
  return detectConflicts(
    {
      id: c.excludeId,
      employeeId: c.employeeId,
      date: c.date,
      start: c.startAt.getTime(),
      end: c.endAt.getTime(),
      breakMinutes: c.breakMinutes,
    },
    spans,
    leaves.map((l) => ({
      id: l.id,
      from: day(l.fromDate)!,
      to: day(l.toDate)!,
      status: l.status === 'APPROVED' ? ('APPROVED' as const) : ('REQUESTED' as const),
    })),
    {
      minRestMinutes: Math.round(restH * 60),
      maxWeeklyMinutes: maxH * 60,
      coveredDays,
      weekShifts: spans.filter((s) => s.date >= weekStart && s.date <= weekEnd),
    },
  );
}

function assertAllowed(conflicts: Conflict[], acknowledgeRest: boolean) {
  const blocking = blockingConflicts(conflicts, acknowledgeRest ? ['REST'] : []);
  if (blocking.length)
    throw conflict('The shift conflicts with the planning', {
      reason: 'SCHEDULE_CONFLICT',
      conflicts: blocking.map((b) => ({
        kind: b.kind,
        date: b.date,
        refId: b.refId,
        minutes: b.minutes,
        limit: b.limit,
      })),
    });
}

const warningsOf = (conflicts: Conflict[]) =>
  conflicts
    .filter((c) => !c.blocking)
    .map((c) => ({
      kind: c.kind,
      date: c.date,
      refId: c.refId,
      minutes: c.minutes,
      limit: c.limit,
    }));

// ───────────────────────────── week view ─────────────────────────────

export async function getSchedule(ctx: Ctx, q: In<typeof scheduleQuery>) {
  const dept = await loadDepartment(ctx, q.departmentId);
  const p = await loadProperty(ctx, dept.propertyId);
  const to = addDaysTo(q.from, q.days);
  const [employees, shifts, leaves, templates, restH, maxH] = await Promise.all([
    ctx.db.employee.findMany({
      where: { departmentId: dept.id, deletedAt: null },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    }),
    ctx.db.staffSchedule.findMany({
      where: {
        employee: { departmentId: dept.id },
        date: { gte: parseDay(q.from), lt: parseDay(to) },
      },
      include: shiftInclude,
      orderBy: [{ date: 'asc' }, { startAt: 'asc' }],
    }),
    ctx.db.leave.findMany({
      where: {
        employee: { departmentId: dept.id },
        status: { in: ['REQUESTED', 'APPROVED'] },
        fromDate: { lt: parseDay(to) },
        toDate: { gte: parseDay(q.from) },
      },
    }),
    ctx.db.shiftTemplate.findMany({
      where: { departmentId: dept.id, isActive: true },
      orderBy: { name: 'asc' },
    }),
    settingAt(ctx, hrSettings.minRestHours, p.id),
    settingAt(ctx, hrSettings.maxWeeklyHours, p.id),
  ]);
  const maxMinutes = maxH * 60 * Math.ceil(q.days / 7);
  const planned = new Map<string, number>();
  for (const s of shifts)
    planned.set(
      s.employeeId,
      (planned.get(s.employeeId) ?? 0) +
        plannedMinutes({
          start: s.startAt.getTime(),
          end: s.endAt.getTime(),
          breakMinutes: s.breakMinutes,
        }),
    );
  return {
    department: { id: dept.id, code: dept.code, name: dept.name },
    propertyId: p.id,
    timezone: p.timezone,
    from: q.from,
    to,
    days: Array.from({ length: q.days }, (_, i) => addDaysTo(q.from, i)),
    minRestHours: restH,
    maxWeeklyHours: maxH,
    employees: employees.map((e) => ({
      id: e.id,
      name: `${e.firstName} ${e.lastName}`.trim(),
      matricule: e.matricule,
      position: e.position,
      userId: e.userId,
      plannedMinutes: planned.get(e.id) ?? 0,
      overLimit: (planned.get(e.id) ?? 0) > maxMinutes,
    })),
    shifts: shifts.map((s) => toShift(s, p.timezone)),
    leaves: leaves.map((l) => ({
      id: l.id,
      employeeId: l.employeeId,
      type: l.type,
      from: day(l.fromDate)!,
      to: day(l.toDate)!,
      status: l.status,
    })),
    templates: templates.map(toTemplate),
    counts: {
      draft: shifts.filter((s) => s.status === 'DRAFT').length,
      published: shifts.filter((s) => s.status === 'PUBLISHED').length,
    },
  };
}

// ───────────────────────────── shifts ─────────────────────────────

async function resolveTimes(
  ctx: Ctx,
  date: string,
  tz: string,
  input: {
    shiftTemplateId?: string | null | undefined;
    startTime?: string | undefined;
    endTime?: string | undefined;
    breakMinutes?: number | undefined;
  },
) {
  let startTime = input.startTime;
  let endTime = input.endTime;
  let breakMinutes = input.breakMinutes;
  let templateId: string | null = null;
  if (input.shiftTemplateId) {
    const t = must(
      await ctx.db.shiftTemplate.findFirst({ where: { id: input.shiftTemplateId } }),
      'Shift template',
    );
    if (!t.isActive)
      throw conflict('This shift model is not used any more', { reason: 'TEMPLATE_INACTIVE' });
    templateId = t.id;
    startTime ??= t.startTime;
    endTime ??= t.endTime;
    breakMinutes ??= t.breakMinutes;
  }
  if (!startTime || !endTime) throw invalid('startTime', 'Start and end times are required');
  if (startTime === endTime) throw invalid('endTime', 'A shift needs a duration', 'ZERO_DURATION');
  const { startAt, endAt } = shiftInstants(date, startTime, endTime, tz);
  return { startAt, endAt, breakMinutes: breakMinutes ?? 0, templateId };
}

function assertSchedulable(e: EmployeeRow) {
  if (e.deletedAt || !e.isActive)
    throw conflict('This employee is deactivated', { reason: 'EMPLOYEE_INACTIVE' });
}

function duplicate(err: unknown): boolean {
  const text = `${(err as Error)?.message ?? ''} ${JSON.stringify((err as { meta?: unknown })?.meta ?? {})}`;
  return /P2002|unique|23505/i.test(text);
}

export async function createShift(ctx: Ctx, input: In<typeof shiftBody>) {
  const e = await loadEmployee(ctx, input.employeeId);
  assertSchedulable(e);
  const p = await propertyOfEmployee(ctx, e);
  const t = await resolveTimes(ctx, input.date, p.timezone, input);
  const conflicts = await checkShift(ctx, p.propertyId, p.timezone, {
    employeeId: e.id,
    date: input.date,
    startAt: t.startAt,
    endAt: t.endAt,
    breakMinutes: t.breakMinutes,
  });
  assertAllowed(conflicts, input.acknowledgeRest);
  try {
    const row = await ctx.db.$transaction(async (tx) => {
      const r = await tx.staffSchedule.create({
        data: {
          tenantId: ctx.tenantId,
          employeeId: e.id,
          departmentId: e.departmentId,
          shiftTemplateId: t.templateId,
          date: parseDay(input.date),
          startAt: t.startAt,
          endAt: t.endAt,
          breakMinutes: t.breakMinutes,
          note: input.note ?? null,
          createdBy: ctx.actorId,
        },
        include: shiftInclude,
      });
      await publish(tx, HR_EVENTS.planningChanged, {
        departmentId: e.departmentId,
        date: input.date,
      });
      return r;
    }, TX_OPTS);
    await ctx.audit({
      action: 'hr.shift.create',
      entity: 'staff_schedule',
      entityId: row.id,
      after: { employeeId: e.id, date: input.date },
    });
    return { shift: toShift(row, p.timezone), warnings: warningsOf(conflicts) };
  } catch (err) {
    if (duplicate(err))
      throw conflict('The employee already has a shift that day', {
        reason: 'SCHEDULE_CONFLICT',
        conflicts: [{ kind: 'DOUBLE_SHIFT', date: input.date }],
      });
    throw err;
  }
}

const shiftNotice = (kind: 'moved' | 'removed' | 'added', date: string) => ({
  type: 'hr.shift_changed',
  title:
    kind === 'removed'
      ? `Shift du ${date} supprimé`
      : kind === 'added'
        ? `Nouveau shift le ${date}`
        : `Shift du ${date} modifié`,
  link: '/staff',
});

async function notifyShiftChange(
  ctx: Ctx,
  tx: Pick<Prisma.TransactionClient, 'notification' | 'notificationPreference' | 'outboxEvent'>,
  userId: string | null,
  kind: 'moved' | 'removed' | 'added',
  date: string,
) {
  if (!userId) return;
  const n = shiftNotice(kind, date);
  await publish(tx, HR_EVENTS.shiftChanged, { userId, kind, date });
  await notifyUsers(tx, [{ tenantId: ctx.tenantId, userId, ...n }]);
}

export async function updateShift(ctx: Ctx, id: string, input: In<typeof shiftUpdate>) {
  const before = must(
    await ctx.db.staffSchedule.findFirst({
      where: { id },
      include: { ...shiftInclude, employee: { include: { department: true, user: true } } },
    }),
    'Shift',
  );
  const oldEmp = await loadEmployee(ctx, before.employeeId);
  const e =
    input.employeeId && input.employeeId !== before.employeeId
      ? await loadEmployee(ctx, input.employeeId)
      : oldEmp;
  assertSchedulable(e);
  const p = await propertyOfEmployee(ctx, e);
  const date = input.date ?? day(before.date)!;
  const oldStart = localMinutesOf(before.startAt, p.timezone);
  const oldEnd = localMinutesOf(before.endAt, p.timezone);
  const hhmm = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const t = await resolveTimes(ctx, date, p.timezone, {
    shiftTemplateId: input.shiftTemplateId === undefined ? undefined : input.shiftTemplateId,
    startTime: input.startTime ?? (input.shiftTemplateId ? undefined : hhmm(oldStart)),
    endTime: input.endTime ?? (input.shiftTemplateId ? undefined : hhmm(oldEnd)),
    breakMinutes: input.breakMinutes ?? (input.shiftTemplateId ? undefined : before.breakMinutes),
  });
  const templateId =
    input.shiftTemplateId === null ? null : (t.templateId ?? before.shiftTemplateId);
  const conflicts = await checkShift(ctx, p.propertyId, p.timezone, {
    employeeId: e.id,
    date,
    startAt: t.startAt,
    endAt: t.endAt,
    breakMinutes: t.breakMinutes,
    excludeId: id,
  });
  assertAllowed(conflicts, input.acknowledgeRest);
  try {
    const row = await ctx.db.$transaction(async (tx) => {
      const r = await tx.staffSchedule.update({
        where: { id },
        data: {
          employeeId: e.id,
          departmentId: e.departmentId,
          shiftTemplateId: templateId,
          date: parseDay(date),
          startAt: t.startAt,
          endAt: t.endAt,
          breakMinutes: t.breakMinutes,
          ...(input.note !== undefined ? { note: input.note ?? null } : {}),
        },
        include: shiftInclude,
      });
      if (before.status === 'PUBLISHED') {
        if (e.id !== oldEmp.id) {
          await notifyShiftChange(ctx, tx, oldEmp.userId, 'removed', day(before.date)!);
          await notifyShiftChange(ctx, tx, e.userId, 'added', date);
        } else await notifyShiftChange(ctx, tx, e.userId, 'moved', date);
      }
      await publish(tx, HR_EVENTS.planningChanged, { departmentId: e.departmentId, date });
      return r;
    }, TX_OPTS);
    await ctx.audit({
      action: 'hr.shift.update',
      entity: 'staff_schedule',
      entityId: id,
      before: { employeeId: before.employeeId, date: day(before.date) },
      after: { employeeId: e.id, date },
    });
    return { shift: toShift(row, p.timezone), warnings: warningsOf(conflicts) };
  } catch (err) {
    if (duplicate(err))
      throw conflict('The employee already has a shift that day', {
        reason: 'SCHEDULE_CONFLICT',
        conflicts: [{ kind: 'DOUBLE_SHIFT', date }],
      });
    throw err;
  }
}

export async function deleteShift(ctx: Ctx, id: string) {
  const s = must(await ctx.db.staffSchedule.findFirst({ where: { id } }), 'Shift');
  const e = await loadEmployee(ctx, s.employeeId, { includeInactive: true });
  await ctx.db.$transaction(async (tx) => {
    // A shift already worked keeps its entries: the link is released, the entries stay.
    await tx.timeEntry.updateMany({ where: { scheduleId: id }, data: { scheduleId: null } });
    await tx.staffSchedule.delete({ where: { id } });
    if (s.status === 'PUBLISHED')
      await notifyShiftChange(ctx, tx, e.userId, 'removed', day(s.date)!);
    await publish(tx, HR_EVENTS.planningChanged, {
      departmentId: e.departmentId,
      date: day(s.date),
    });
  }, TX_OPTS);
  await ctx.audit({
    action: 'hr.shift.delete',
    entity: 'staff_schedule',
    entityId: id,
    before: { employeeId: s.employeeId, date: day(s.date), status: s.status },
  });
  return { id };
}

// ───────────────────────────── copy / publish ─────────────────────────────

export async function copyWeek(ctx: Ctx, input: In<typeof copyWeekBody>) {
  const dept = await loadDepartment(ctx, input.departmentId);
  const p = await loadProperty(ctx, dept.propertyId);
  const fromTo = addDaysTo(input.fromWeek, input.days);
  const offset = Math.round(
    (Date.parse(`${input.toWeek}T00:00:00Z`) - Date.parse(`${input.fromWeek}T00:00:00Z`)) /
      86_400_000,
  );
  if (offset === 0) throw invalid('toWeek', 'The target must differ from the source', 'SAME_WEEK');
  const source = await ctx.db.staffSchedule.findMany({
    where: {
      employee: { departmentId: dept.id, deletedAt: null },
      date: { gte: parseDay(input.fromWeek), lt: parseDay(fromTo) },
    },
    include: shiftInclude,
    orderBy: [{ date: 'asc' }, { startAt: 'asc' }],
  });
  const created: string[] = [];
  const skipped: { employeeId: string; date: string; reason: string }[] = [];
  for (const s of source) {
    const date = addDaysTo(day(s.date)!, offset);
    const startMin = localMinutesOf(s.startAt, p.timezone);
    const endMin = localMinutesOf(s.endAt, p.timezone);
    const endDay = localDayOf(s.endAt, p.timezone) > day(s.date)! ? 1 : 0;
    const startAt = localToInstant(date, startMin, p.timezone);
    const endAt = localToInstant(addDaysTo(date, endDay), endMin, p.timezone);
    const conflicts = await checkShift(ctx, p.id, p.timezone, {
      employeeId: s.employeeId,
      date,
      startAt,
      endAt,
      breakMinutes: s.breakMinutes,
    });
    const blocking = blockingConflicts(conflicts);
    if (blocking.length) {
      skipped.push({ employeeId: s.employeeId, date, reason: blocking[0]!.kind });
      continue;
    }
    try {
      const r = await ctx.db.staffSchedule.create({
        data: {
          tenantId: ctx.tenantId,
          employeeId: s.employeeId,
          departmentId: s.departmentId,
          shiftTemplateId: s.shiftTemplateId,
          date: parseDay(date),
          startAt,
          endAt,
          breakMinutes: s.breakMinutes,
          note: s.note,
          createdBy: ctx.actorId,
        },
      });
      created.push(r.id);
    } catch (err) {
      if (!duplicate(err)) throw err;
      skipped.push({ employeeId: s.employeeId, date, reason: 'DOUBLE_SHIFT' });
    }
  }
  if (created.length)
    await ctx.db.$transaction(
      (tx) => publish(tx, HR_EVENTS.planningChanged, { departmentId: dept.id }),
      TX_OPTS,
    );
  await ctx.audit({
    action: 'hr.schedule.copy_week',
    entity: 'department',
    entityId: dept.id,
    after: {
      from: input.fromWeek,
      to: input.toWeek,
      created: created.length,
      skipped: skipped.length,
    },
  });
  return { created: created.length, skipped };
}

/** Publishes the draft shifts of a department range; every employee concerned is notified. */
export async function publishSchedule(ctx: Ctx, input: In<typeof publishBody>) {
  const dept = await loadDepartment(ctx, input.departmentId);
  const p = await loadProperty(ctx, dept.propertyId);
  const to = addDaysTo(input.from, input.days);
  const drafts = await ctx.db.staffSchedule.findMany({
    where: {
      status: 'DRAFT',
      employee: { departmentId: dept.id, deletedAt: null },
      date: { gte: parseDay(input.from), lt: parseDay(to) },
    },
    include: {
      employee: { select: { id: true, userId: true, therapist: { select: { id: true } } } },
    },
  });
  if (!drafts.length) return { published: 0, notified: 0 };
  const at = now();
  const byUser = new Map<string, number>();
  for (const s of drafts)
    if (s.employee.userId) byUser.set(s.employee.userId, (byUser.get(s.employee.userId) ?? 0) + 1);
  await ctx.db.$transaction(async (tx) => {
    await tx.staffSchedule.updateMany({
      where: { id: { in: drafts.map((d) => d.id) } },
      data: { status: 'PUBLISHED', publishedAt: at, publishedBy: ctx.actorId },
    });
    const range = { from: input.from, to: addDaysTo(to, -1) };
    for (const [userId, count] of byUser)
      await publish(tx, HR_EVENTS.schedulePublished, {
        userId,
        ...range,
        count,
        departmentId: dept.id,
      });
    await notifyUsers(
      tx,
      [...byUser].map(([userId, count]) => ({
        tenantId: ctx.tenantId,
        userId,
        type: 'hr.schedule_published',
        title: 'Planning publié',
        body: `${count} shift(s) du ${range.from} au ${range.to}`,
        link: '/staff',
      })),
    );
    await publish(tx, HR_EVENTS.planningChanged, { departmentId: dept.id });
    // Spa availabilities follow the published shifts of the therapists linked to HR.
    if (drafts.some((d) => d.employee.therapist))
      await publishSpaEvent(tx, 'spa.planning_changed', p.id, {});
  }, TX_OPTS);
  await ctx.audit({
    action: 'hr.schedule.publish',
    entity: 'department',
    entityId: dept.id,
    after: { from: input.from, days: input.days, published: drafts.length, notified: byUser.size },
  });
  return { published: drafts.length, notified: byUser.size };
}

// ───────────────────────────── own planning ─────────────────────────────

/** Published shifts and approved leaves of the caller's own file. */
export async function myPlanning(ctx: Ctx, e: EmployeeRow, from: string | undefined, days: number) {
  const p = await propertyOfEmployee(ctx, e);
  const start = from ?? localDayOf(now(), p.timezone);
  const to = addDaysTo(start, days);
  const [shifts, leaves] = await Promise.all([
    ctx.db.staffSchedule.findMany({
      where: {
        employeeId: e.id,
        status: 'PUBLISHED',
        date: { gte: parseDay(start), lt: parseDay(to) },
      },
      include: shiftInclude,
      orderBy: { startAt: 'asc' },
    }),
    ctx.db.leave.findMany({
      where: {
        employeeId: e.id,
        status: { in: ['REQUESTED', 'APPROVED'] },
        fromDate: { lt: parseDay(to) },
        toDate: { gte: parseDay(start) },
      },
    }),
  ]);
  return {
    from: start,
    to,
    timezone: p.timezone,
    shifts: shifts.map((s) => toShift(s, p.timezone)),
    leaves: leaves.map((l) => ({
      id: l.id,
      type: l.type,
      from: day(l.fromDate)!,
      to: day(l.toDate)!,
      status: l.status,
    })),
  };
}

export { AppError };
