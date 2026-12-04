import type { z } from 'zod';
import { addDaysTo, localDayOf, localToInstant } from '../spa/time.js';
import { fullName, now, parseDay, propertyOfEmployee, type Ctx } from './common.js';
import type { performanceQuery } from './schemas.js';

type In<T extends z.ZodType> = z.infer<T>;

/**
 * Simple staff aggregates for the performance lot (L16): planned vs clocked hours, delays,
 * overtime, missed shifts and tasks done. No dashboard here, only figures per employee.
 */
export async function staffPerformance(ctx: Ctx, q: In<typeof performanceQuery>) {
  const scope = ctx.grants.permissions.includes('*')
    ? {}
    : {
        OR: [
          { departmentId: null },
          { department: { propertyId: { in: ctx.grants.propertyIds } } },
        ],
      };
  const empWhere = {
    deletedAt: null,
    AND: [
      scope,
      q.departmentId ? { departmentId: q.departmentId } : {},
      q.employeeId ? { id: q.employeeId } : {},
    ],
  };
  const employees = await ctx.db.employee.findMany({
    where: empWhere,
    include: { department: { select: { id: true, name: true, propertyId: true } } },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  });
  const ids = employees.map((e) => e.id);
  const [shifts, entries, leaves] = await Promise.all([
    ctx.db.staffSchedule.findMany({
      where: {
        employeeId: { in: ids },
        status: 'PUBLISHED',
        date: { gte: parseDay(q.from), lte: parseDay(q.to) },
      },
      include: { timeEntries: { select: { id: true } } },
    }),
    ctx.db.timeEntry.findMany({
      where: { employeeId: { in: ids }, workDate: { gte: parseDay(q.from), lte: parseDay(q.to) } },
    }),
    ctx.db.leave.findMany({
      where: {
        employeeId: { in: ids },
        status: 'APPROVED',
        fromDate: { lte: parseDay(q.to) },
        toDate: { gte: parseDay(q.from) },
      },
    }),
  ]);
  const rows = [];
  for (const e of employees) {
    const p = await propertyOfEmployee(ctx, e);
    const today = localDayOf(now(), p.timezone);
    const mine = shifts.filter((s) => s.employeeId === e.id);
    const myEntries = entries.filter((x) => x.employeeId === e.id);
    const myLeaves = leaves.filter((l) => l.employeeId === e.id);
    const onLeave = (date: string) =>
      myLeaves.some(
        (l) =>
          l.fromDate.toISOString().slice(0, 10) <= date &&
          l.toDate.toISOString().slice(0, 10) >= date,
      );
    const missedShifts = mine.filter((s) => {
      const d = s.date.toISOString().slice(0, 10);
      return d < today && s.timeEntries.length === 0 && !onLeave(d);
    }).length;
    const plannedMinutes = mine.reduce(
      (a, s) =>
        a +
        Math.max(
          0,
          Math.round((s.endAt.getTime() - s.startAt.getTime()) / 60_000) - s.breakMinutes,
        ),
      0,
    );
    let tasks = { assigned: 0, done: 0, doneOnTime: 0, overdueOpen: 0 };
    if (e.userId) {
      const from = localToInstant(q.from, 0, p.timezone);
      const to = localToInstant(addDaysTo(q.to, 1), 0, p.timezone);
      const [assigned, done] = await Promise.all([
        ctx.db.task.findMany({
          where: {
            assignedToId: e.userId,
            createdAt: { lt: to },
            OR: [{ completedAt: null }, { completedAt: { gte: from } }],
          },
          select: { status: true, dueAt: true },
        }),
        ctx.db.task.findMany({
          where: { assignedToId: e.userId, status: 'DONE', completedAt: { gte: from, lt: to } },
          select: { dueAt: true, completedAt: true },
        }),
      ]);
      tasks = {
        assigned: assigned.length,
        done: done.length,
        doneOnTime: done.filter((t) => !t.dueAt || (t.completedAt && t.completedAt <= t.dueAt))
          .length,
        overdueOpen: assigned.filter(
          (t) => (t.status === 'TODO' || t.status === 'IN_PROGRESS') && t.dueAt && t.dueAt < now(),
        ).length,
      };
    }
    const worked = myEntries.reduce((a, x) => a + (x.workedMinutes ?? 0), 0);
    const lateCount = myEntries.filter((x) => x.lateMinutes > 0).length;
    rows.push({
      employeeId: e.id,
      name: fullName(e),
      department: e.department?.name ?? null,
      plannedMinutes,
      workedMinutes: worked,
      /** Worked ÷ planned, in basis points (10000 = 100 %); null when nothing was planned. */
      attendanceBp: plannedMinutes ? Math.round((worked * 10_000) / plannedMinutes) : null,
      shifts: mine.length,
      missedShifts,
      lateCount,
      lateMinutes: myEntries.reduce((a, x) => a + x.lateMinutes, 0),
      overtimeMinutes: myEntries.reduce((a, x) => a + x.overtimeMinutes, 0),
      tasks,
    });
  }
  return { from: q.from, to: q.to, rows };
}
