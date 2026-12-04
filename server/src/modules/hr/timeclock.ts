import type { Prisma } from '@hm/database';
import type { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { addDaysTo, localDayOf, localStamp } from '../spa/time.js';
import {
  computeMetrics,
  matchShift,
  type ClockSettings,
  type EntryMetrics,
  type PlannedShift,
} from './clock-math.js';
import {
  assertPropertyAccess,
  conflict,
  day,
  fullName,
  iso,
  loadEmployee,
  must,
  now,
  parseDay,
  propertyOfEmployee,
  settingAt,
  TX_OPTS,
  type Ctx,
  type EmployeeRow,
  type PropertyClock,
  type Tx,
} from './common.js';
import { verifyPin } from './employees.js';
import { HR_EVENTS, publish } from './events.js';
import type {
  correctBody,
  entriesQuery,
  kioskPunchBody,
  manualEntryBody,
  timesheetQuery,
} from './schemas.js';
import { hrSettings } from './settings.js';

type In<T extends z.ZodType> = z.infer<T>;
type Source = 'WEB' | 'KIOSK' | 'MANUAL';

export async function clockSettings(ctx: Ctx, propertyId: string): Promise<ClockSettings> {
  const [lateGraceMinutes, overtimeMinMinutes, standardDayMinutes] = await Promise.all([
    settingAt(ctx, hrSettings.lateGraceMinutes, propertyId),
    settingAt(ctx, hrSettings.overtimeMinMinutes, propertyId),
    settingAt(ctx, hrSettings.standardDayMinutes, propertyId),
  ]);
  return { lateGraceMinutes, overtimeMinMinutes, standardDayMinutes };
}

const entryInclude = {
  schedule: true,
  employee: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      matricule: true,
      departmentId: true,
      department: { select: { id: true, code: true, name: true, propertyId: true } },
    },
  },
} as const satisfies Prisma.TimeEntryInclude;
type EntryRow = Prisma.TimeEntryGetPayload<{ include: typeof entryInclude }>;

const planned = (
  s: { startAt: Date; endAt: Date; breakMinutes: number } | null,
): PlannedShift | null =>
  s ? { startAt: s.startAt, endAt: s.endAt, breakMinutes: s.breakMinutes } : null;

export function toEntry(e: EntryRow, tz: string, openMaxHours: number, at: Date) {
  const open = !e.clockOutAt;
  const openTooLong = open && at.getTime() - e.clockInAt.getTime() > openMaxHours * 3_600_000;
  return {
    id: e.id,
    employeeId: e.employeeId,
    employeeName: fullName(e.employee),
    matricule: e.employee.matricule,
    departmentId: e.employee.departmentId,
    departmentName: e.employee.department?.name ?? null,
    clockInAt: e.clockInAt.toISOString(),
    clockOutAt: iso(e.clockOutAt),
    localIn: localStamp(e.clockInAt, tz),
    localOut: e.clockOutAt ? localStamp(e.clockOutAt, tz) : null,
    workDate: day(e.workDate),
    source: e.source,
    scheduleId: e.scheduleId,
    plannedStart: e.schedule ? localStamp(e.schedule.startAt, tz) : null,
    plannedEnd: e.schedule ? localStamp(e.schedule.endAt, tz) : null,
    lateMinutes: e.lateMinutes,
    earlyLeaveMinutes: e.earlyLeaveMinutes,
    workedMinutes: e.workedMinutes,
    overtimeMinutes: e.overtimeMinutes,
    anomaly: openTooLong ? 'MISSING_CLOCK_OUT' : e.anomaly,
    open,
    corrected: !!e.correctedAt,
    note: e.note,
  };
}

async function shiftsAround(ctx: Ctx, employeeId: string, at: Date, tz: string) {
  const d = localDayOf(at, tz);
  return ctx.db.staffSchedule.findMany({
    where: {
      employeeId,
      status: 'PUBLISHED',
      date: { gte: parseDay(addDaysTo(d, -1)), lte: parseDay(addDaysTo(d, 1)) },
    },
  });
}

async function metricsOf(
  ctx: Ctx,
  p: PropertyClock,
  clockIn: Date,
  clockOut: Date | null,
  shift: PlannedShift | null,
  at: Date,
): Promise<EntryMetrics> {
  const [s, openMax] = await Promise.all([
    clockSettings(ctx, p.propertyId),
    settingAt(ctx, hrSettings.openEntryMaxHours, p.propertyId),
  ]);
  return computeMetrics(clockIn, clockOut, shift, p.timezone, s, {
    openTooLong: !clockOut && at.getTime() - clockIn.getTime() > openMax * 3_600_000,
  });
}

const isDuplicate = (err: unknown) =>
  /P2002|unique|23505/i.test(`${(err as Error)?.message ?? ''} ${JSON.stringify(err)}`);

export async function openEntryOf(ctx: Ctx, employeeId: string) {
  return ctx.db.timeEntry.findFirst({
    where: { employeeId, clockOutAt: null },
    include: entryInclude,
    orderBy: { clockInAt: 'desc' },
  });
}

/**
 * Closes an entry forgotten open (more than `hr.open_entry_max_hours`): the exit is set at the end
 * of its shift, else at the maximum duration, and flagged so that a manager can correct it.
 */
async function closeStale(ctx: Ctx, p: PropertyClock, stale: EntryRow, at: Date) {
  const openMax = await settingAt(ctx, hrSettings.openEntryMaxHours, p.propertyId);
  if (at.getTime() - stale.clockInAt.getTime() <= openMax * 3_600_000) return false;
  const cap = new Date(stale.clockInAt.getTime() + openMax * 3_600_000);
  const out =
    stale.schedule && stale.schedule.endAt > stale.clockInAt && stale.schedule.endAt < cap
      ? stale.schedule.endAt
      : cap;
  const m = await metricsOf(ctx, p, stale.clockInAt, out, planned(stale.schedule), at);
  await ctx.db.timeEntry.update({
    where: { id: stale.id },
    data: {
      clockOutAt: out,
      workedMinutes: m.workedMinutes,
      earlyLeaveMinutes: m.earlyLeaveMinutes,
      overtimeMinutes: m.overtimeMinutes,
      anomaly: 'MISSING_CLOCK_OUT',
    },
  });
  await ctx.audit({
    action: 'hr.timeclock.auto_close',
    entity: 'time_entry',
    entityId: stale.id,
    after: { clockOutAt: out.toISOString() },
  });
  return true;
}

export async function clockIn(ctx: Ctx, e: EmployeeRow, source: Source) {
  if (e.deletedAt || !e.isActive)
    throw conflict('This employee is deactivated', { reason: 'EMPLOYEE_INACTIVE' });
  const p = await propertyOfEmployee(ctx, e);
  const at = now();
  const open = await openEntryOf(ctx, e.id);
  if (open && !(await closeStale(ctx, p, open, at)))
    throw conflict('Already clocked in', { reason: 'ALREADY_CLOCKED_IN' });
  const [shifts, window] = await Promise.all([
    shiftsAround(ctx, e.id, at, p.timezone),
    settingAt(ctx, hrSettings.shiftMatchWindowMinutes, p.propertyId),
  ]);
  const shift = matchShift(at, shifts, window);
  const m = await metricsOf(ctx, p, at, null, planned(shift), at);
  try {
    const row = await ctx.db.$transaction(async (tx) => {
      const r = await tx.timeEntry.create({
        data: {
          tenantId: ctx.tenantId,
          employeeId: e.id,
          scheduleId: shift?.id ?? null,
          clockInAt: at,
          source,
          workDate: parseDay(m.workDate),
          lateMinutes: m.lateMinutes,
          anomaly: m.anomaly,
          createdBy: ctx.actorId,
        },
        include: entryInclude,
      });
      await publish(tx, HR_EVENTS.clockChanged, { employeeId: e.id, kind: 'IN' });
      return r;
    }, TX_OPTS);
    return toEntry(row, p.timezone, 16, at);
  } catch (err) {
    if (isDuplicate(err)) throw conflict('Already clocked in', { reason: 'ALREADY_CLOCKED_IN' });
    throw err;
  }
}

export async function clockOut(ctx: Ctx, e: EmployeeRow) {
  const p = await propertyOfEmployee(ctx, e);
  const at = now();
  const open = await openEntryOf(ctx, e.id);
  if (!open) throw conflict('Not clocked in', { reason: 'NOT_CLOCKED_IN' });
  if (await closeStale(ctx, p, open, at))
    throw conflict('The previous entry was left open and has been closed: clock in again', {
      reason: 'STALE_ENTRY_CLOSED',
    });
  const m = await metricsOf(ctx, p, open.clockInAt, at, planned(open.schedule), at);
  const row = await ctx.db.$transaction(async (tx) => {
    const r = await tx.timeEntry.update({
      where: { id: open.id },
      data: {
        clockOutAt: at,
        workedMinutes: m.workedMinutes,
        earlyLeaveMinutes: m.earlyLeaveMinutes,
        overtimeMinutes: m.overtimeMinutes,
        anomaly: m.anomaly,
      },
      include: entryInclude,
    });
    await publish(tx, HR_EVENTS.clockChanged, { employeeId: e.id, kind: 'OUT' });
    return r;
  }, TX_OPTS);
  return toEntry(row, p.timezone, 16, at);
}

/** State of the caller's own clock: open entry, shift of the day, last entries. */
export async function myClock(ctx: Ctx, e: EmployeeRow) {
  const p = await propertyOfEmployee(ctx, e);
  const at = now();
  const [openMax, open, today, recent] = await Promise.all([
    settingAt(ctx, hrSettings.openEntryMaxHours, p.propertyId),
    openEntryOf(ctx, e.id),
    ctx.db.staffSchedule.findMany({
      where: { employeeId: e.id, status: 'PUBLISHED', date: parseDay(localDayOf(at, p.timezone)) },
    }),
    ctx.db.timeEntry.findMany({
      where: { employeeId: e.id },
      include: entryInclude,
      orderBy: { clockInAt: 'desc' },
      take: 10,
    }),
  ]);
  return {
    now: at.toISOString(),
    timezone: p.timezone,
    open: open ? toEntry(open, p.timezone, openMax, at) : null,
    todayShifts: today.map((s) => ({
      id: s.id,
      localStart: localStamp(s.startAt, p.timezone),
      localEnd: localStamp(s.endAt, p.timezone),
      breakMinutes: s.breakMinutes,
    })),
    recent: recent.map((r) => toEntry(r, p.timezone, openMax, at)),
  };
}

// ───────────────────────────── kiosk (shared tablet) ─────────────────────────────

const invalidPin = () =>
  new AppError('FORBIDDEN', undefined, {
    detail: 'Invalid staff number or PIN',
    meta: { reason: 'INVALID_PIN' },
  });

/**
 * PIN punch on the shared tablet: the tablet is a staff session holding `hr.timeclock.kiosk`,
 * the employee is designated by id (roster) or staff number and proves identity with the PIN.
 * Unknown employee, no PIN and wrong PIN answer the same way; a locked PIN answers 423.
 */
export async function kioskPunch(ctx: Ctx, input: In<typeof kioskPunchBody>) {
  const e = await ctx.db.employee.findFirst({
    where: {
      deletedAt: null,
      isActive: true,
      ...(input.employeeId ? { id: input.employeeId } : { matricule: input.matricule! }),
    },
    include: {
      department: { select: { id: true, code: true, name: true, propertyId: true } },
      user: { select: { id: true, name: true, email: true, status: true } },
    },
  });
  if (!e) throw invalidPin();
  if (
    e.department &&
    !ctx.grants.permissions.includes('*') &&
    !ctx.grants.propertyIds.includes(e.department.propertyId)
  )
    throw invalidPin();
  const check = await verifyPin(ctx, e, input.pin);
  if (!check.ok) {
    if (check.reason === 'LOCKED')
      throw new AppError('ACCOUNT_LOCKED', undefined, {
        detail: 'PIN locked after too many attempts',
        meta: { reason: 'PIN_LOCKED', lockedUntil: check.lockedUntil?.toISOString() },
      });
    throw new AppError('FORBIDDEN', undefined, {
      detail: 'Invalid staff number or PIN',
      meta: {
        reason: 'INVALID_PIN',
        ...(check.attemptsLeft !== undefined ? { attemptsLeft: check.attemptsLeft } : {}),
      },
    });
  }
  const open = await openEntryOf(ctx, e.id);
  const stale = open ? await closeStaleIfNeeded(ctx, e, open) : false;
  const clockedIn = open && !stale;
  const entry = clockedIn ? await clockOut(ctx, e) : await clockIn(ctx, e, 'KIOSK');
  await ctx.audit({
    action: clockedIn ? 'hr.timeclock.kiosk_out' : 'hr.timeclock.kiosk_in',
    entity: 'time_entry',
    entityId: entry.id,
    after: { employeeId: e.id },
  });
  return {
    action: clockedIn ? ('OUT' as const) : ('IN' as const),
    employeeName: fullName(e),
    entry,
  };
}

async function closeStaleIfNeeded(ctx: Ctx, e: EmployeeRow, open: EntryRow) {
  const p = await propertyOfEmployee(ctx, e);
  return closeStale(ctx, p, open, now());
}

/** Employees the tablet can punch for (with a PIN), with whether they are clocked in. */
export async function kioskRoster(ctx: Ctx) {
  const scope = ctx.grants.permissions.includes('*')
    ? {}
    : {
        OR: [
          { departmentId: null },
          { department: { propertyId: { in: ctx.grants.propertyIds } } },
        ],
      };
  const rows = await ctx.db.employee.findMany({
    where: { deletedAt: null, isActive: true, pinSetAt: { not: null }, ...scope },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      department: { select: { name: true } },
      timeEntries: { where: { clockOutAt: null }, select: { id: true }, take: 1 },
    },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
  });
  return {
    items: rows.map((r) => ({
      id: r.id,
      name: fullName(r),
      department: r.department?.name ?? null,
      clockedIn: r.timeEntries.length > 0,
    })),
  };
}

// ───────────────────────────── entries, timesheets ─────────────────────────────

async function scopeEmployees(
  ctx: Ctx,
  q: { departmentId?: string | undefined; employeeId?: string | undefined },
) {
  const scope = ctx.grants.permissions.includes('*')
    ? {}
    : {
        OR: [
          { departmentId: null },
          { department: { propertyId: { in: ctx.grants.propertyIds } } },
        ],
      };
  return {
    AND: [
      scope,
      q.departmentId ? { departmentId: q.departmentId } : {},
      q.employeeId ? { id: q.employeeId } : {},
    ],
  } satisfies Prisma.EmployeeWhereInput;
}

export async function listEntries(ctx: Ctx, q: In<typeof entriesQuery>) {
  const at = now();
  const rows = await ctx.db.timeEntry.findMany({
    where: {
      workDate: { gte: parseDay(q.from), lte: parseDay(q.to) },
      employee: await scopeEmployees(ctx, q),
      ...(q.anomaly ? { anomaly: q.anomaly } : {}),
    },
    include: entryInclude,
    orderBy: [{ clockInAt: 'desc' }, { id: 'asc' }],
    take: q.limit,
  });
  const tzOf = await timezoneResolver(ctx);
  const openMax = await settingAt(
    ctx,
    hrSettings.openEntryMaxHours,
    (await anyProperty(ctx)) ?? '',
  );
  return {
    items: await Promise.all(
      rows.map(async (r) => toEntry(r, await tzOf(r.employee), openMax, at)),
    ),
  };
}

async function anyProperty(ctx: Ctx) {
  return (
    await ctx.db.property.findFirst({
      where: { deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    })
  )?.id;
}

/** Time zone of an employee's property, memoised per department within one request. */
async function timezoneResolver(ctx: Ctx) {
  const props = await ctx.db.property.findMany({
    where: { deletedAt: null },
    select: { id: true, timezone: true },
    orderBy: { createdAt: 'asc' },
  });
  const byId = new Map(props.map((p) => [p.id, p.timezone]));
  const fallback = props[0]?.timezone ?? 'UTC';
  return async (e: { department: { propertyId: string } | null }) =>
    (e.department && byId.get(e.department.propertyId)) || fallback;
}

export async function entryHistory(ctx: Ctx, id: string) {
  const entry = must(
    await ctx.db.timeEntry.findFirst({ where: { id }, include: entryInclude }),
    'Time entry',
  );
  if (entry.employee.department) assertPropertyAccess(ctx, entry.employee.department.propertyId);
  const rows = await ctx.db.timeEntryCorrection.findMany({
    where: { timeEntryId: id },
    orderBy: { createdAt: 'asc' },
  });
  return {
    entryId: id,
    items: rows.map((r) => ({
      id: r.id,
      beforeClockInAt: r.beforeClockInAt.toISOString(),
      beforeClockOutAt: iso(r.beforeClockOutAt),
      afterClockInAt: r.afterClockInAt.toISOString(),
      afterClockOutAt: iso(r.afterClockOutAt),
      reason: r.reason,
      correctedBy: r.correctedBy,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

async function assertNoOverlap(
  ctx: Ctx,
  employeeId: string,
  from: Date,
  to: Date | null,
  exceptId?: string,
) {
  const other = await ctx.db.timeEntry.findFirst({
    where: {
      employeeId,
      ...(exceptId ? { id: { not: exceptId } } : {}),
      clockInAt: { lt: to ?? new Date(from.getTime() + 1) },
      OR: [{ clockOutAt: null }, { clockOutAt: { gt: from } }],
    },
    select: { id: true },
  });
  if (other)
    throw conflict('The entry overlaps another entry of the employee', {
      reason: 'ENTRY_OVERLAP',
      entryId: other.id,
    });
}

/**
 * Correction of an entry (`hr.timeclock.edit`, sensitive): a reason is mandatory, the original
 * times stay in the append-only `time_entry_corrections`, the delays and overtime are
 * recomputed and the change is audited.
 */
export async function correctEntry(ctx: Ctx, id: string, input: In<typeof correctBody>) {
  const before = must(
    await ctx.db.timeEntry.findFirst({ where: { id }, include: entryInclude }),
    'Time entry',
  );
  const e = await loadEmployee(ctx, before.employeeId, { includeInactive: true });
  const p = await propertyOfEmployee(ctx, e);
  const at = now();
  const newIn = input.clockInAt ? new Date(input.clockInAt) : before.clockInAt;
  const newOut =
    input.clockOutAt === undefined
      ? before.clockOutAt
      : input.clockOutAt
        ? new Date(input.clockOutAt)
        : null;
  if (newOut && newOut < newIn)
    throw conflict('The exit is before the entry', { reason: 'EXIT_BEFORE_ENTRY' });
  if (
    newIn.getTime() > at.getTime() + 5 * 60_000 ||
    (newOut && newOut.getTime() > at.getTime() + 5 * 60_000)
  )
    throw conflict('An entry cannot be in the future', { reason: 'FUTURE_ENTRY' });
  if (
    newIn.getTime() === before.clockInAt.getTime() &&
    newOut?.getTime() === before.clockOutAt?.getTime()
  )
    throw conflict('Nothing to correct', { reason: 'NO_CHANGE' });
  await assertNoOverlap(ctx, e.id, newIn, newOut, id);
  const [shifts, window] = await Promise.all([
    shiftsAround(ctx, e.id, newIn, p.timezone),
    settingAt(ctx, hrSettings.shiftMatchWindowMinutes, p.propertyId),
  ]);
  const shift = matchShift(newIn, shifts, window);
  const m = await metricsOf(ctx, p, newIn, newOut, planned(shift), at);
  const row = await ctx.db.$transaction(async (tx) => {
    await tx.timeEntryCorrection.create({
      data: {
        tenantId: ctx.tenantId,
        timeEntryId: id,
        beforeClockInAt: before.clockInAt,
        beforeClockOutAt: before.clockOutAt,
        afterClockInAt: newIn,
        afterClockOutAt: newOut,
        reason: input.reason,
        correctedBy: ctx.userId,
      },
    });
    const r = await tx.timeEntry.update({
      where: { id },
      data: {
        clockInAt: newIn,
        clockOutAt: newOut,
        scheduleId: shift?.id ?? null,
        workDate: parseDay(m.workDate),
        lateMinutes: m.lateMinutes,
        earlyLeaveMinutes: m.earlyLeaveMinutes,
        workedMinutes: m.workedMinutes,
        overtimeMinutes: m.overtimeMinutes,
        anomaly: m.anomaly,
        correctedAt: at,
        correctedBy: ctx.userId,
      },
      include: entryInclude,
    });
    await publish(tx, HR_EVENTS.clockChanged, { employeeId: e.id, kind: 'CORRECTED' });
    return r;
  }, TX_OPTS);
  await ctx.audit({
    action: 'hr.timeclock.correct',
    entity: 'time_entry',
    entityId: id,
    before: { clockInAt: before.clockInAt.toISOString(), clockOutAt: iso(before.clockOutAt) },
    after: { clockInAt: newIn.toISOString(), clockOutAt: iso(newOut), reason: input.reason },
  });
  return toEntry(row, p.timezone, 16, at);
}

/** Entry recorded by a manager for a forgotten punch (source MANUAL, reason kept and audited). */
export async function addManualEntry(ctx: Ctx, input: In<typeof manualEntryBody>) {
  const e = await loadEmployee(ctx, input.employeeId);
  const p = await propertyOfEmployee(ctx, e);
  const at = now();
  const newIn = new Date(input.clockInAt);
  const newOut = input.clockOutAt ? new Date(input.clockOutAt) : null;
  if (newOut && newOut < newIn)
    throw conflict('The exit is before the entry', { reason: 'EXIT_BEFORE_ENTRY' });
  if (
    newIn.getTime() > at.getTime() + 5 * 60_000 ||
    (newOut && newOut.getTime() > at.getTime() + 5 * 60_000)
  )
    throw conflict('An entry cannot be in the future', { reason: 'FUTURE_ENTRY' });
  await assertNoOverlap(ctx, e.id, newIn, newOut);
  const [shifts, window] = await Promise.all([
    shiftsAround(ctx, e.id, newIn, p.timezone),
    settingAt(ctx, hrSettings.shiftMatchWindowMinutes, p.propertyId),
  ]);
  const shift = matchShift(newIn, shifts, window);
  const m = await metricsOf(ctx, p, newIn, newOut, planned(shift), at);
  const row = await ctx.db.timeEntry.create({
    data: {
      tenantId: ctx.tenantId,
      employeeId: e.id,
      scheduleId: shift?.id ?? null,
      clockInAt: newIn,
      clockOutAt: newOut,
      source: 'MANUAL',
      workDate: parseDay(m.workDate),
      lateMinutes: m.lateMinutes,
      earlyLeaveMinutes: m.earlyLeaveMinutes,
      workedMinutes: m.workedMinutes,
      overtimeMinutes: m.overtimeMinutes,
      anomaly: m.anomaly,
      note: input.reason,
      createdBy: ctx.userId,
    },
    include: entryInclude,
  });
  await ctx.audit({
    action: 'hr.timeclock.manual_entry',
    entity: 'time_entry',
    entityId: row.id,
    after: {
      employeeId: e.id,
      clockInAt: newIn.toISOString(),
      clockOutAt: iso(newOut),
      reason: input.reason,
    },
  });
  return toEntry(row, p.timezone, 16, at);
}

// ───────────────────────────── timesheet ─────────────────────────────

export async function timesheet(ctx: Ctx, q: In<typeof timesheetQuery>) {
  const empWhere = await scopeEmployees(ctx, q);
  const [employees, entries, shifts] = await Promise.all([
    ctx.db.employee.findMany({
      where: { deletedAt: null, ...empWhere },
      include: { department: { select: { id: true, name: true, propertyId: true } } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    }),
    ctx.db.timeEntry.findMany({
      where: { workDate: { gte: parseDay(q.from), lte: parseDay(q.to) }, employee: empWhere },
      include: entryInclude,
      orderBy: { clockInAt: 'asc' },
    }),
    ctx.db.staffSchedule.findMany({
      where: {
        status: 'PUBLISHED',
        date: { gte: parseDay(q.from), lte: parseDay(q.to) },
        employee: empWhere,
      },
    }),
  ]);
  const tzOf = await timezoneResolver(ctx);
  const plannedBy = new Map<string, number>();
  for (const s of shifts) {
    const mins = Math.max(
      0,
      Math.round((s.endAt.getTime() - s.startAt.getTime()) / 60_000) - s.breakMinutes,
    );
    plannedBy.set(s.employeeId, (plannedBy.get(s.employeeId) ?? 0) + mins);
  }
  const at = now();
  const rows = await Promise.all(
    employees.map(async (e) => {
      const tz = await tzOf(e);
      const mine = entries.filter((x) => x.employeeId === e.id);
      const sum = (f: (x: EntryRow) => number) => mine.reduce((a, x) => a + f(x), 0);
      return {
        employeeId: e.id,
        name: fullName(e),
        matricule: e.matricule,
        department: e.department?.name ?? null,
        plannedMinutes: plannedBy.get(e.id) ?? 0,
        workedMinutes: sum((x) => x.workedMinutes ?? 0),
        lateMinutes: sum((x) => x.lateMinutes),
        lateCount: mine.filter((x) => x.lateMinutes > 0).length,
        earlyLeaveMinutes: sum((x) => x.earlyLeaveMinutes),
        overtimeMinutes: sum((x) => x.overtimeMinutes),
        anomalies: mine.filter((x) => x.anomaly).length,
        correctedCount: mine.filter((x) => x.correctedAt).length,
        entries: mine.map((x) => toEntry(x, tz, 16, at)),
      };
    }),
  );
  const totals = rows.reduce(
    (t, r) => ({
      plannedMinutes: t.plannedMinutes + r.plannedMinutes,
      workedMinutes: t.workedMinutes + r.workedMinutes,
      lateMinutes: t.lateMinutes + r.lateMinutes,
      overtimeMinutes: t.overtimeMinutes + r.overtimeMinutes,
    }),
    { plannedMinutes: 0, workedMinutes: 0, lateMinutes: 0, overtimeMinutes: 0 },
  );
  return { from: q.from, to: q.to, rows, totals };
}

/** Spreadsheet-safe CSV cell: quotes doubled, formulas neutralised. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Payroll export (EX-53 subset): one line per entry, minutes as integers, local times. */
export async function timesheetCsv(ctx: Ctx, q: In<typeof timesheetQuery>) {
  const t = await timesheet(ctx, q);
  const header = [
    'matricule',
    'employee',
    'department',
    'date',
    'clock_in',
    'clock_out',
    'planned_start',
    'planned_end',
    'worked_min',
    'late_min',
    'early_leave_min',
    'overtime_min',
    'anomaly',
    'corrected',
    'source',
  ];
  const lines = [header.join(',')];
  for (const r of t.rows)
    for (const x of r.entries)
      lines.push(
        [
          r.matricule,
          r.name,
          r.department,
          x.workDate,
          x.localIn,
          x.localOut,
          x.plannedStart,
          x.plannedEnd,
          x.workedMinutes,
          x.lateMinutes,
          x.earlyLeaveMinutes,
          x.overtimeMinutes,
          x.anomaly,
          x.corrected ? 'yes' : 'no',
          x.source,
        ]
          .map(csvCell)
          .join(','),
      );
  await ctx.audit({
    action: 'hr.timeclock.export',
    entity: 'timesheet',
    after: { from: q.from, to: q.to, lines: lines.length - 1 },
  });
  return `${lines.join('\r\n')}\r\n`;
}

export type { Tx };
