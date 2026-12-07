/**
 * Staff performance (OP-103, `analytics.advanced` + `analytics.staff`): tasks done and their
 * delays, punctuality (timeclock of L10), and sales per waiter / per practitioner. Built on the
 * HR aggregates (`hr/performance.ts`) and the sales reports; individual data: access restricted
 * to the dedicated permission, never given to the front desk.
 *
 * Definitions: punctuality = clocked shifts without lateness / clocked shifts; on-time tasks =
 * tasks done by their due date / tasks done; task delay = completion - creation.
 */
import { staffPerformance } from '../hr/performance.js';
import { salesReport } from '../restaurant/reports.js';
import { spaRevenue } from '../spa/reports.js';
import { hasFeature, checkRange, inTx, parseDay, scopedProperties, type Ctx } from './common.js';

interface Q {
  propertyId: string;
  from: string;
  to: string;
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

export async function staff(ctx: Ctx, q: Q) {
  checkRange(q.from, q.to);
  const [property] = await scopedProperties(ctx, q.propertyId);
  if (!property) throw new Error('Property not found');
  const perf = await staffPerformance(ctx, { from: q.from, to: q.to });
  const ids = perf.rows.map((r) => r.employeeId);
  const employees = ids.length
    ? await ctx.db.employee.findMany({
        where: { id: { in: ids } },
        select: { id: true, userId: true, department: { select: { propertyId: true } } },
      })
    : [];
  const userOf = new Map(employees.map((e) => [e.id, e.userId]));
  // Employees of this property only (their department belongs to it).
  const inProperty = new Set(
    employees
      .filter((e) => !e.department || e.department.propertyId === q.propertyId)
      .map((e) => e.id),
  );
  const userIds = employees.flatMap((e) => (e.userId ? [e.userId] : []));
  const from = parseDay(q.from);
  const to = new Date(parseDay(q.to).getTime() + 86_400_000);
  const delays = userIds.length
    ? await inTx(
        ctx,
        (tx) =>
          tx.$queryRaw<{ user_id: string; avg_minutes: number }[]>`
          SELECT assigned_to_id AS user_id,
                 avg(extract(epoch FROM (completed_at - created_at)) / 60)::float8 AS avg_minutes
            FROM tasks
           WHERE status::text = 'DONE' AND completed_at >= ${from} AND completed_at < ${to}
             AND assigned_to_id = ANY(${userIds}::uuid[])
           GROUP BY 1`,
      )
    : [];
  const delayOf = new Map(delays.map((d) => [d.user_id, Math.round(d.avg_minutes)]));

  const [restaurant, spa] = await Promise.all([
    (await hasFeature(ctx, 'restaurant'))
      ? salesReport(ctx, { propertyId: q.propertyId, from: q.from, to: q.to })
      : null,
    (await hasFeature(ctx, 'spa')) ? spaRevenue(ctx, q) : null,
  ]);

  const rows = perf.rows
    .filter((r) => inProperty.has(r.employeeId))
    .map((r) => {
      const worked = Math.max(0, r.shifts - r.missedShifts);
      const uid = userOf.get(r.employeeId) ?? null;
      return {
        employeeId: r.employeeId,
        name: r.name,
        department: r.department,
        plannedMinutes: r.plannedMinutes,
        workedMinutes: r.workedMinutes,
        shifts: r.shifts,
        missedShifts: r.missedShifts,
        lateCount: r.lateCount,
        lateMinutes: r.lateMinutes,
        overtimeMinutes: r.overtimeMinutes,
        punctualityPct: pct(worked - Math.min(worked, r.lateCount), worked),
        tasksAssigned: r.tasks.assigned,
        tasksDone: r.tasks.done,
        tasksDoneOnTime: r.tasks.doneOnTime,
        tasksOnTimePct: pct(r.tasks.doneOnTime, r.tasks.done),
        tasksOverdueOpen: r.tasks.overdueOpen,
        avgTaskMinutes: uid ? (delayOf.get(uid) ?? null) : null,
      };
    });
  return {
    propertyId: q.propertyId,
    currency: property.currency,
    from: q.from,
    to: q.to,
    totals: {
      employees: rows.length,
      tasksDone: rows.reduce((s, r) => s + r.tasksDone, 0),
      lateCount: rows.reduce((s, r) => s + r.lateCount, 0),
      missedShifts: rows.reduce((s, r) => s + r.missedShifts, 0),
    },
    rows,
    waiters: restaurant
      ? restaurant.byWaiter
          .filter((w) => w.key !== 'none')
          .map((w) => ({
            id: w.key,
            name: w.label,
            orders: w.orders,
            covers: w.covers,
            revenue: w.total,
            averageTicket: w.orders ? Math.round(w.total / w.orders) : 0,
          }))
      : null,
    practitioners: spa
      ? spa.byTherapist.map((t) => ({
          id: t.id,
          name: t.name,
          appointments: t.count,
          revenue: t.revenue,
        }))
      : null,
  };
}
