import type { Prisma } from '@hm/database';
import type { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { staffWith } from '../housekeeping/common.js';
import { publishSpaEvent } from '../spa/events.js';
import { addDaysTo, localDayOf, localToInstant } from '../spa/time.js';
import {
  allows,
  conflict,
  day,
  fullName,
  invalid,
  iso,
  loadEmployee,
  must,
  myEmployee,
  now,
  parseDay,
  propertyOfEmployee,
  requirePermission,
  settingAt,
  TX_OPTS,
  type Ctx,
  type EmployeeRow,
} from './common.js';
import { HR_EVENTS, notifyUsers, publish } from './events.js';
import { balanceOf, countInYear, countLeaveDays, overlapsRange } from './leave-math.js';
import type {
  balanceBody,
  balancesQuery,
  leaveBody,
  leaveDecisionBody,
  leaveTypeBody,
  leaveTypeUpdate,
  listLeavesQuery,
} from './schemas.js';
import { hrSettings } from './settings.js';

type In<T extends z.ZodType> = z.infer<T>;

// ───────────────────────────── leave types ─────────────────────────────

const DEFAULT_TYPES = [
  {
    code: 'ANNUAL',
    fr: 'Congé annuel',
    en: 'Annual leave',
    paid: true,
    annualDays: 30,
    color: '#2563eb',
  },
  { code: 'SICK', fr: 'Maladie', en: 'Sick leave', paid: true, annualDays: null, color: '#dc2626' },
  {
    code: 'SPECIAL',
    fr: 'Permission exceptionnelle',
    en: 'Special leave',
    paid: true,
    annualDays: 10,
    color: '#7c3aed',
  },
  {
    code: 'MATERNITY',
    fr: 'Maternité / paternité',
    en: 'Maternity / paternity',
    paid: true,
    annualDays: null,
    color: '#db2777',
  },
  {
    code: 'UNPAID',
    fr: 'Sans solde',
    en: 'Unpaid leave',
    paid: false,
    annualDays: null,
    color: '#6b7280',
  },
] as const;

const toType = (t: {
  code: string;
  nameI18n: unknown;
  color: string | null;
  paid: boolean;
  annualDays: number | null;
  requiresApproval: boolean;
  isActive: boolean;
  sort: number;
}) => {
  const name = (t.nameI18n ?? {}) as { fr?: string; en?: string };
  return {
    code: t.code,
    name: { fr: name.fr ?? t.code, ...(name.en ? { en: name.en } : {}) },
    label: name.fr ?? name.en ?? t.code,
    color: t.color,
    paid: t.paid,
    annualDays: t.annualDays,
    requiresApproval: t.requiresApproval,
    isActive: t.isActive,
    sort: t.sort,
  };
};

/** Types of the tenant; the usual Togolese set is created the first time none exists. */
export async function listLeaveTypes(ctx: Ctx) {
  await ensureLeaveTypes(ctx);
  const rows = await ctx.db.leaveType.findMany({ orderBy: [{ sort: 'asc' }, { code: 'asc' }] });
  return { items: rows.map(toType) };
}

/** Creates the default set when the tenant has no type yet (first listing or first request). */
async function ensureLeaveTypes(ctx: Ctx) {
  if (!(await ctx.db.leaveType.findFirst({ select: { id: true } }))) {
    await ctx.db.leaveType.createMany({
      data: DEFAULT_TYPES.map((t, i) => ({
        tenantId: ctx.tenantId,
        code: t.code,
        nameI18n: { fr: t.fr, en: t.en },
        paid: t.paid,
        annualDays: t.annualDays,
        color: t.color,
        sort: i,
      })),
      skipDuplicates: true,
    });
  }
}

export async function createLeaveType(ctx: Ctx, input: In<typeof leaveTypeBody>) {
  if (await ctx.db.leaveType.findFirst({ where: { code: input.code } }))
    throw conflict('This leave type already exists', { reason: 'CODE_TAKEN' });
  const row = await ctx.db.leaveType.create({
    data: {
      tenantId: ctx.tenantId,
      code: input.code,
      nameI18n: input.name,
      color: input.color ?? null,
      paid: input.paid,
      annualDays: input.annualDays ?? null,
      requiresApproval: input.requiresApproval,
      isActive: input.isActive,
      sort: input.sort,
    },
  });
  await ctx.audit({
    action: 'hr.leave_type.create',
    entity: 'leave_type',
    entityId: row.id,
    after: toType(row),
  });
  return toType(row);
}

export async function updateLeaveType(ctx: Ctx, code: string, input: In<typeof leaveTypeUpdate>) {
  const before = must(await ctx.db.leaveType.findFirst({ where: { code } }), 'Leave type');
  const row = await ctx.db.leaveType.update({
    where: { id: before.id },
    data: {
      ...(input.name ? { nameI18n: input.name } : {}),
      ...(input.color !== undefined ? { color: input.color ?? null } : {}),
      ...(input.paid !== undefined ? { paid: input.paid } : {}),
      ...(input.annualDays !== undefined ? { annualDays: input.annualDays ?? null } : {}),
      ...(input.requiresApproval !== undefined ? { requiresApproval: input.requiresApproval } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      ...(input.sort !== undefined ? { sort: input.sort } : {}),
    },
  });
  await ctx.audit({
    action: 'hr.leave_type.update',
    entity: 'leave_type',
    entityId: row.id,
    before: toType(before),
    after: toType(row),
  });
  return toType(row);
}

// ───────────────────────────── leaves ─────────────────────────────

const leaveInclude = {
  employee: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      userId: true,
      departmentId: true,
      department: { select: { propertyId: true } },
    },
  },
} as const satisfies Prisma.LeaveInclude;
type LeaveRow = Prisma.LeaveGetPayload<{ include: typeof leaveInclude }>;

const toLeave = (l: LeaveRow) => ({
  id: l.id,
  employeeId: l.employeeId,
  employeeName: fullName(l.employee),
  departmentId: l.employee.departmentId,
  type: l.type,
  fromDate: day(l.fromDate)!,
  toDate: day(l.toDate)!,
  days: l.days,
  status: l.status,
  reason: l.reason,
  decisionNote: l.decisionNote,
  decidedAt: iso(l.decidedAt),
  createdAt: l.createdAt.toISOString(),
});

const excludedDays = async (ctx: Ctx, propertyId: string) =>
  settingAt(ctx, hrSettings.leaveExcludedWeekdays, propertyId);

async function loadLeave(ctx: Ctx, id: string) {
  const l = must(await ctx.db.leave.findFirst({ where: { id }, include: leaveInclude }), 'Leave');
  if (
    l.employee.department &&
    !ctx.grants.permissions.includes('*') &&
    !ctx.grants.propertyIds.includes(l.employee.department.propertyId)
  )
    throw new AppError('FORBIDDEN', undefined, { detail: 'Property not in your scope' });
  return l;
}

/** Approved days of an employee and type in a year (excluding `exceptId`). */
async function usedDays(
  ctx: Ctx,
  employeeId: string,
  typeCode: string,
  year: number,
  excluded: readonly number[],
  statuses: ('APPROVED' | 'REQUESTED')[],
  exceptId?: string,
) {
  const rows = await ctx.db.leave.findMany({
    where: {
      employeeId,
      type: typeCode,
      status: { in: statuses },
      fromDate: { lte: parseDay(`${year}-12-31`) },
      toDate: { gte: parseDay(`${year}-01-01`) },
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
  });
  return rows.reduce(
    (s, l) => s + countInYear(day(l.fromDate)!, day(l.toDate)!, year, excluded),
    0,
  );
}

async function allowanceOf(
  ctx: Ctx,
  employeeId: string,
  typeCode: string,
  year: number,
  fallback: number | null,
) {
  const o = await ctx.db.leaveBalance.findFirst({ where: { employeeId, typeCode, year } });
  return o ? o.allowanceDays : fallback;
}

/** Shifts planned during a leave (the planning impact). */
async function shiftsInRange(ctx: Ctx, employeeId: string, from: string, to: string) {
  return ctx.db.staffSchedule.findMany({
    where: { employeeId, date: { gte: parseDay(from), lte: parseDay(to) } },
    orderBy: { date: 'asc' },
  });
}

/** Booked spa appointments of the therapist profile of the employee during the leave. */
async function spaAppointmentsInRange(
  ctx: Ctx,
  employeeId: string,
  from: string,
  to: string,
  tz: string,
) {
  const t = await ctx.db.therapist.findFirst({ where: { employeeId }, select: { id: true } });
  if (!t) return [];
  const rows = await ctx.db.appointment.findMany({
    where: {
      therapistId: t.id,
      status: { in: ['BOOKED', 'CONFIRMED'] },
      startAt: { gte: localToInstant(from, 0, tz), lt: localToInstant(addDaysTo(to, 1), 0, tz) },
    },
    select: { id: true, startAt: true },
    orderBy: { startAt: 'asc' },
  });
  return rows.map((r) => ({ id: r.id, startAt: r.startAt.toISOString() }));
}

export async function createLeave(ctx: Ctx, input: In<typeof leaveBody>) {
  const mine = await myEmployee(ctx);
  const manager = allows(ctx, 'hr.leaves.manage');
  let e: EmployeeRow;
  if (input.employeeId && input.employeeId !== mine?.id) {
    requirePermission(ctx, 'hr.leaves.manage', 'Only a manager records leaves for somebody else');
    e = await loadEmployee(ctx, input.employeeId);
  } else {
    if (!mine)
      throw new AppError('FORBIDDEN', undefined, {
        detail: 'Your account is not linked to an employee file',
        meta: { reason: 'NO_EMPLOYEE_FILE' },
      });
    e = mine;
  }
  if (input.approve) requirePermission(ctx, 'hr.leaves.manage', 'Only a manager approves a leave');
  await ensureLeaveTypes(ctx);
  const type = must(
    await ctx.db.leaveType.findFirst({ where: { code: input.type } }),
    'Leave type',
  );
  if (!type.isActive)
    throw conflict('This leave type is not used any more', { reason: 'TYPE_INACTIVE' });
  const p = await propertyOfEmployee(ctx, e);
  const excluded = await excludedDays(ctx, p.propertyId);
  const days = countLeaveDays(input.fromDate, input.toDate, excluded);
  if (days < 1) throw invalid('toDate', 'The period has no counted day', 'NO_COUNTED_DAY');
  const clash = await ctx.db.leave.findFirst({
    where: {
      employeeId: e.id,
      status: { in: ['REQUESTED', 'APPROVED'] },
      fromDate: { lte: parseDay(input.toDate) },
      toDate: { gte: parseDay(input.fromDate) },
    },
  });
  if (clash)
    throw conflict('A leave already covers this period', {
      reason: 'LEAVE_OVERLAP',
      leaveId: clash.id,
    });
  const row = await ctx.db.leave.create({
    data: {
      tenantId: ctx.tenantId,
      employeeId: e.id,
      type: type.code,
      fromDate: parseDay(input.fromDate),
      toDate: parseDay(input.toDate),
      days,
      reason: input.reason ?? null,
      status: 'REQUESTED',
      createdBy: ctx.actorId,
    },
    include: leaveInclude,
  });
  await ctx.audit({
    action: 'hr.leave.request',
    entity: 'leave',
    entityId: row.id,
    after: { employeeId: e.id, type: type.code, from: input.fromDate, to: input.toDate, days },
  });
  const auto = (manager && input.approve) || !type.requiresApproval;
  const impactShifts = await shiftsInRange(ctx, e.id, input.fromDate, input.toDate);
  if (auto) {
    try {
      return await decide(
        ctx,
        row,
        'APPROVED',
        { note: null, removeShifts: input.removeShifts },
        { auto: true },
      );
    } catch (err) {
      // The refused automatic approval must not leave a pending request behind.
      await ctx.db.leave.delete({ where: { id: row.id } });
      throw err;
    }
  }
  // Notify the managers (in-app) that a request waits.
  const managers = await staffWith(ctx, p.propertyId, 'hr.leaves.manage');
  await ctx.db.$transaction(
    (tx) =>
      notifyUsers(
        tx,
        managers
          .filter((m) => m.id !== ctx.userId)
          .map((m) => ({
            tenantId: ctx.tenantId,
            userId: m.id,
            type: 'hr.leave_requested',
            title: `Demande de congé : ${fullName(e)}`,
            body: `${input.fromDate} → ${input.toDate}`,
            link: '/staff',
          })),
      ),
    TX_OPTS,
  );
  return { ...toLeave(row), planningImpact: impactShifts.length };
}

/** Decision (approval or refusal) with its effects on the planning, the balance and the spa. */
async function decide(
  ctx: Ctx,
  l: LeaveRow,
  to: 'APPROVED' | 'REJECTED',
  input: { note?: string | null | undefined; removeShifts: boolean },
  opts: { auto?: boolean } = {},
) {
  if (l.status !== 'REQUESTED')
    throw conflict('This leave was already decided', { reason: 'NOT_PENDING' });
  const e = await loadEmployee(ctx, l.employeeId, { includeInactive: true });
  const p = await propertyOfEmployee(ctx, e);
  const from = day(l.fromDate)!;
  const end = day(l.toDate)!;
  const at = now();
  let removed = 0;
  let affected: { id: string; startAt: string }[] = [];
  if (to === 'APPROVED') {
    const type = must(await ctx.db.leaveType.findFirst({ where: { code: l.type } }), 'Leave type');
    const excluded = await excludedDays(ctx, p.propertyId);
    for (let y = Number(from.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
      const allowance = await allowanceOf(ctx, e.id, type.code, y, type.annualDays);
      if (allowance === null) continue;
      const used = await usedDays(ctx, e.id, type.code, y, excluded, ['APPROVED'], l.id);
      const need = countInYear(from, end, y, excluded);
      if (used + need > allowance)
        throw conflict('The leave balance is insufficient', {
          reason: 'INSUFFICIENT_BALANCE',
          year: y,
          allowance,
          used,
          requested: need,
        });
    }
    const shifts = await shiftsInRange(ctx, e.id, from, end);
    if (shifts.length && !input.removeShifts)
      throw conflict('Shifts are planned during this leave', {
        reason: 'PLANNING_CONFLICT',
        shifts: shifts.map((s) => ({ id: s.id, date: day(s.date), status: s.status })),
      });
    affected = await spaAppointmentsInRange(ctx, e.id, from, end, p.timezone);
    removed = shifts.length;
    await ctx.db.$transaction(async (tx) => {
      if (shifts.length) {
        const ids = shifts.map((s) => s.id);
        await tx.timeEntry.updateMany({
          where: { scheduleId: { in: ids } },
          data: { scheduleId: null },
        });
        await tx.staffSchedule.deleteMany({ where: { id: { in: ids } } });
        await publish(tx, HR_EVENTS.planningChanged, { departmentId: e.departmentId });
      }
      await tx.leave.update({
        where: { id: l.id },
        data: {
          status: 'APPROVED',
          decidedAt: at,
          approvedBy: ctx.actorId,
          decisionNote: input.note ?? null,
        },
      });
      if (e.userId && !opts.auto) {
        await publish(tx, HR_EVENTS.leaveDecided, {
          userId: e.userId,
          leaveId: l.id,
          status: 'APPROVED',
        });
        await notifyUsers(tx, [
          {
            tenantId: ctx.tenantId,
            userId: e.userId,
            type: 'hr.leave_decided',
            title: 'Congé accepté',
            body: `${from} → ${end}`,
            link: '/staff',
          },
        ]);
      }
      // Spa availabilities of a therapist follow the leaves (absence).
      await publishSpaEvent(tx, 'spa.planning_changed', p.propertyId, { employeeId: e.id });
    }, TX_OPTS);
  } else {
    await ctx.db.$transaction(async (tx) => {
      await tx.leave.update({
        where: { id: l.id },
        data: {
          status: 'REJECTED',
          decidedAt: at,
          approvedBy: ctx.actorId,
          decisionNote: input.note ?? null,
        },
      });
      if (e.userId) {
        await publish(tx, HR_EVENTS.leaveDecided, {
          userId: e.userId,
          leaveId: l.id,
          status: 'REJECTED',
        });
        await notifyUsers(tx, [
          {
            tenantId: ctx.tenantId,
            userId: e.userId,
            type: 'hr.leave_decided',
            title: 'Congé refusé',
            body: input.note ?? `${from} → ${end}`,
            link: '/staff',
          },
        ]);
      }
    }, TX_OPTS);
  }
  await ctx.audit({
    action: to === 'APPROVED' ? 'hr.leave.approve' : 'hr.leave.reject',
    entity: 'leave',
    entityId: l.id,
    after: { employeeId: e.id, removedShifts: removed, note: input.note ?? null },
  });
  const fresh = await loadLeave(ctx, l.id);
  return { ...toLeave(fresh), removedShifts: removed, affectedAppointments: affected };
}

export async function approveLeave(ctx: Ctx, id: string, input: In<typeof leaveDecisionBody>) {
  return decide(ctx, await loadLeave(ctx, id), 'APPROVED', input);
}

export async function rejectLeave(ctx: Ctx, id: string, input: In<typeof leaveDecisionBody>) {
  return decide(ctx, await loadLeave(ctx, id), 'REJECTED', input);
}

export async function cancelLeave(ctx: Ctx, id: string) {
  const l = await loadLeave(ctx, id);
  const mine = await myEmployee(ctx);
  const manager = allows(ctx, 'hr.leaves.manage');
  if (!manager && l.employeeId !== mine?.id)
    throw new AppError('FORBIDDEN', undefined, { detail: 'You can only cancel your own leaves' });
  if (l.status !== 'REQUESTED' && l.status !== 'APPROVED')
    throw conflict('This leave cannot be cancelled', { reason: 'NOT_CANCELLABLE' });
  const e = await loadEmployee(ctx, l.employeeId, { includeInactive: true });
  const p = await propertyOfEmployee(ctx, e);
  if (!manager && l.status === 'APPROVED' && day(l.fromDate)! <= localDayOf(now(), p.timezone))
    throw conflict('A leave already started can only be cancelled by a manager', {
      reason: 'ALREADY_STARTED',
    });
  await ctx.db.$transaction(async (tx) => {
    await tx.leave.update({ where: { id }, data: { status: 'CANCELLED', decidedAt: now() } });
    if (l.status === 'APPROVED')
      await publishSpaEvent(tx, 'spa.planning_changed', p.propertyId, { employeeId: e.id });
    if (manager && e.userId && e.userId !== ctx.userId)
      await notifyUsers(tx, [
        {
          tenantId: ctx.tenantId,
          userId: e.userId,
          type: 'hr.leave_decided',
          title: 'Congé annulé',
          body: `${day(l.fromDate)} → ${day(l.toDate)}`,
          link: '/staff',
        },
      ]);
  }, TX_OPTS);
  await ctx.audit({
    action: 'hr.leave.cancel',
    entity: 'leave',
    entityId: id,
    before: { status: l.status },
  });
  return toLeave(await loadLeave(ctx, id));
}

export async function listLeaves(
  ctx: Ctx,
  q: In<typeof listLeavesQuery>,
  opts: { own?: boolean } = {},
) {
  const mine = await myEmployee(ctx);
  const all = !opts.own && (allows(ctx, 'hr.leaves.manage') || allows(ctx, 'hr.read'));
  if (!all && !mine) return { items: [] };
  const scope = ctx.grants.permissions.includes('*')
    ? {}
    : {
        OR: [
          { departmentId: null },
          { department: { propertyId: { in: ctx.grants.propertyIds } } },
        ],
      };
  const rows = await ctx.db.leave.findMany({
    where: {
      ...(all
        ? { employee: { AND: [scope, q.departmentId ? { departmentId: q.departmentId } : {}] } }
        : { employeeId: mine!.id }),
      ...(all && q.employeeId ? { employeeId: q.employeeId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.from ? { toDate: { gte: parseDay(q.from) } } : {}),
      ...(q.to ? { fromDate: { lte: parseDay(q.to) } } : {}),
    },
    include: leaveInclude,
    orderBy: [{ fromDate: 'desc' }, { id: 'asc' }],
    take: q.limit,
  });
  return { items: rows.map(toLeave) };
}

// ───────────────────────────── balances ─────────────────────────────

export async function balances(ctx: Ctx, q: In<typeof balancesQuery>) {
  const mine = await myEmployee(ctx);
  let e: EmployeeRow;
  if (q.employeeId && q.employeeId !== mine?.id) {
    if (!allows(ctx, 'hr.leaves.manage') && !allows(ctx, 'hr.read'))
      throw new AppError('FORBIDDEN', undefined, { detail: 'Missing permission hr.leaves.manage' });
    e = await loadEmployee(ctx, q.employeeId, { includeInactive: true });
  } else {
    if (!mine)
      throw new AppError('FORBIDDEN', undefined, {
        detail: 'Your account is not linked to an employee file',
        meta: { reason: 'NO_EMPLOYEE_FILE' },
      });
    e = mine;
  }
  const p = await propertyOfEmployee(ctx, e);
  const year = q.year ?? Number(localDayOf(now(), p.timezone).slice(0, 4));
  const excluded = await excludedDays(ctx, p.propertyId);
  const types = (await listLeaveTypes(ctx)).items.filter((t) => t.isActive);
  const lines = [];
  for (const t of types) {
    const allowance = await allowanceOf(ctx, e.id, t.code, year, t.annualDays);
    const [used, pending] = await Promise.all([
      usedDays(ctx, e.id, t.code, year, excluded, ['APPROVED']),
      usedDays(ctx, e.id, t.code, year, excluded, ['REQUESTED']),
    ]);
    lines.push({
      typeCode: t.code,
      label: t.label,
      name: t.name,
      paid: t.paid,
      color: t.color,
      ...balanceOf(allowance, used, pending),
    });
  }
  return { employeeId: e.id, year, items: lines };
}

export async function setBalance(ctx: Ctx, input: In<typeof balanceBody>) {
  await loadEmployee(ctx, input.employeeId);
  await ensureLeaveTypes(ctx);
  must(await ctx.db.leaveType.findFirst({ where: { code: input.typeCode } }), 'Leave type');
  const row = await ctx.db.leaveBalance.upsert({
    where: {
      employeeId_typeCode_year: {
        employeeId: input.employeeId,
        typeCode: input.typeCode,
        year: input.year,
      },
    },
    create: { tenantId: ctx.tenantId, ...input },
    update: { allowanceDays: input.allowanceDays },
  });
  await ctx.audit({
    action: 'hr.leave_balance.set',
    entity: 'leave_balance',
    entityId: row.id,
    after: input,
  });
  return {
    employeeId: input.employeeId,
    typeCode: input.typeCode,
    year: input.year,
    allowanceDays: row.allowanceDays,
  };
}

export { overlapsRange };
