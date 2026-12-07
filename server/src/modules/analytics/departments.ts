/**
 * KPI per department (OP-101, `analytics.advanced`): restaurant, spa, activities, maintenance,
 * housekeeping and stock. A block is only computed (and returned) when the feature of its module
 * is part of the plan; the existing reports of each module are reused, not duplicated.
 *
 * Definitions: covers = guests served; average ticket = settled sales (incl. tax) / settled orders;
 * practitioner / cabin occupancy = booked minutes / opening minutes; fill rate = participants /
 * capacity of the non-cancelled slots; resolution time = resolved_at - created_at of the requests
 * resolved in the period; stock value = quantity x weighted average cost; stock-out = item whose
 * total quantity is zero or negative.
 */
import { activitiesReport, spaOccupancy, spaRevenue } from '../spa/reports.js';
import { salesReport } from '../restaurant/reports.js';
import { valuation } from '../inventory/reports.js';
import { localDayRange } from '../spa/time.js';
import {
  checkRange,
  hasFeature,
  inTx,
  n,
  parseDay,
  Prisma,
  scopedProperties,
  type Ctx,
} from './common.js';

export const DEPARTMENT_BLOCKS = [
  { key: 'restaurant', feature: 'restaurant' },
  { key: 'spa', feature: 'spa' },
  { key: 'activities', feature: 'activities' },
  { key: 'maintenance', feature: 'maintenance.preventive' },
  { key: 'housekeeping', feature: 'housekeeping' },
  { key: 'inventory', feature: 'inventory' },
] as const;
export type DepartmentKey = (typeof DEPARTMENT_BLOCKS)[number]['key'];

interface Q {
  propertyId: string;
  from: string;
  to: string;
}

async function property(ctx: Ctx, propertyId: string) {
  const [p] = await scopedProperties(ctx, propertyId);
  if (!p) throw new Error('Property not found');
  return p;
}

export async function restaurantBlock(ctx: Ctx, q: Q) {
  const r = await salesReport(ctx, q);
  return {
    currency: r.currency,
    covers: r.totals.covers,
    orders: r.totals.orders,
    revenue: r.totals.total,
    revenueNet: r.totals.net,
    averageTicket: r.totals.averageTicket,
    revenuePerCover: r.totals.covers ? Math.round(r.totals.total / r.totals.covers) : 0,
    byOutlet: r.byOutlet.map((o) => ({
      id: o.key,
      name: o.label,
      orders: o.orders,
      covers: o.covers,
      revenue: o.total,
    })),
    byWaiter: r.byWaiter
      .filter((w) => w.key !== 'none')
      .map((w) => ({
        id: w.key,
        name: w.label,
        orders: w.orders,
        covers: w.covers,
        revenue: w.total,
      })),
    byDay: r.byDay.map((d) => ({
      date: d.key,
      orders: d.orders,
      covers: d.covers,
      revenue: d.total,
    })),
  };
}

export async function spaBlock(ctx: Ctx, q: Q) {
  const p = await property(ctx, q.propertyId);
  const start = localDayRange(q.from, p.timezone).start;
  const end = localDayRange(q.to, p.timezone).end;
  const [revenue, occupancy, byStatus] = await Promise.all([
    spaRevenue(ctx, q),
    spaOccupancy(ctx, q),
    ctx.db.appointment.groupBy({
      by: ['status'],
      where: { propertyId: q.propertyId, startAt: { gte: start, lt: end } },
      _count: { _all: true },
    }),
  ]);
  const count = (s: string) => byStatus.find((x) => x.status === s)?._count._all ?? 0;
  return {
    currency: revenue.currency,
    appointments: byStatus.reduce((t, x) => t + x._count._all, 0),
    completed: count('COMPLETED'),
    cancelled: count('CANCELLED'),
    noShows: count('NO_SHOW'),
    revenue: revenue.total,
    therapistOccupancyPct: occupancy.therapistRate,
    roomOccupancyPct: occupancy.roomRate,
    byTherapist: revenue.byTherapist.map((t) => ({
      id: t.id,
      name: t.name,
      appointments: t.count,
      revenue: t.revenue,
      occupancyPct: occupancy.therapists.find((x) => x.id === t.id)?.rate ?? 0,
    })),
    byService: revenue.byService.map((s) => ({
      id: s.id,
      name: s.name,
      count: s.count,
      revenue: s.revenue,
    })),
    rooms: occupancy.rooms.map((r) => ({ id: r.id, name: r.name, occupancyPct: r.rate })),
    byDay: revenue.byDay,
  };
}

export async function activitiesBlock(ctx: Ctx, q: Q) {
  const p = await property(ctx, q.propertyId);
  const start = localDayRange(q.from, p.timezone).start;
  const end = localDayRange(q.to, p.timezone).end;
  const [report, slots] = await Promise.all([
    activitiesReport(ctx, q),
    ctx.db.activitySlot.aggregate({
      where: {
        isCancelled: false,
        startAt: { gte: start, lt: end },
        activity: { propertyId: q.propertyId },
      },
      _sum: { capacity: true },
      _count: { _all: true },
    }),
  ]);
  const capacity = slots._sum.capacity ?? 0;
  return {
    currency: report.currency,
    bookings: report.bookings,
    participants: report.participants,
    slots: slots._count._all,
    capacity,
    fillRatePct: capacity ? Math.round((report.participants / capacity) * 1000) / 10 : 0,
    revenue: report.revenue,
    byActivity: report.byActivity.map((a) => ({
      id: a.id,
      name: a.name,
      bookings: a.bookings,
      participants: a.participants,
      revenue: a.revenue,
    })),
  };
}

const OPEN_STATUSES = Prisma.sql`('OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD')`;
const PRIORITIES = ['URGENT', 'HIGH', 'NORMAL', 'LOW'];

export async function maintenanceBlock(ctx: Ctx, q: Q) {
  const start = parseDay(q.from);
  const end = new Date(parseDay(q.to).getTime() + 86_400_000);
  const rows = await inTx(
    ctx,
    (tx) =>
      tx.$queryRaw<
        {
          priority: string;
          open: number;
          created: number;
          resolved: number;
          avg_minutes: number | null;
        }[]
      >`
      SELECT priority::text AS priority,
             count(*) FILTER (WHERE status::text IN ${OPEN_STATUSES})::int AS open,
             count(*) FILTER (WHERE created_at >= ${start} AND created_at < ${end})::int AS created,
             count(*) FILTER (WHERE resolved_at >= ${start} AND resolved_at < ${end})::int AS resolved,
             avg(extract(epoch FROM (resolved_at - created_at)) / 60)
               FILTER (WHERE resolved_at >= ${start} AND resolved_at < ${end})::float8 AS avg_minutes
        FROM maintenance_requests
       WHERE property_id = ${q.propertyId}::uuid
       GROUP BY 1`,
  );
  const by = PRIORITIES.map((p) => {
    const r = rows.find((x) => x.priority === p);
    return {
      priority: p,
      open: r?.open ?? 0,
      created: r?.created ?? 0,
      resolved: r?.resolved ?? 0,
      avgResolutionMinutes: r?.avg_minutes == null ? null : Math.round(r.avg_minutes),
    };
  });
  const resolved = by.reduce((s, r) => s + r.resolved, 0);
  const weighted = by.reduce((s, r) => s + (r.avgResolutionMinutes ?? 0) * r.resolved, 0);
  return {
    open: by.reduce((s, r) => s + r.open, 0),
    created: by.reduce((s, r) => s + r.created, 0),
    resolved,
    avgResolutionMinutes: resolved ? Math.round(weighted / resolved) : null,
    byPriority: by,
  };
}

export async function housekeepingBlock(ctx: Ctx, q: Q) {
  const from = parseDay(q.from);
  const to = parseDay(q.to);
  const rows = await inTx(
    ctx,
    (tx) =>
      tx.$queryRaw<
        {
          user_id: string | null;
          name: string | null;
          cleaned: number;
          assigned: number;
          avg_minutes: number | null;
        }[]
      >`
      SELECT t.assigned_to_id AS user_id, u.name AS name,
             count(*) FILTER (WHERE t.status::text IN ('DONE', 'INSPECTED'))::int AS cleaned,
             count(*)::int AS assigned,
             avg(extract(epoch FROM (t.completed_at - t.started_at)) / 60)
               FILTER (WHERE t.completed_at IS NOT NULL AND t.started_at IS NOT NULL)::float8 AS avg_minutes
        FROM hk_tasks t LEFT JOIN users u ON u.id = t.assigned_to_id
       WHERE t.property_id = ${q.propertyId}::uuid AND t.date BETWEEN ${from} AND ${to}
         AND t.status::text <> 'CANCELLED'
       GROUP BY 1, 2
       ORDER BY cleaned DESC, name`,
  );
  const byAgent = rows.map((r) => ({
    userId: r.user_id,
    name: r.name ?? '',
    cleaned: r.cleaned,
    assigned: r.assigned,
    avgMinutes: r.avg_minutes == null ? null : Math.round(r.avg_minutes),
  }));
  const cleaned = byAgent.reduce((s, r) => s + r.cleaned, 0);
  const timed = byAgent.filter((r) => r.avgMinutes != null);
  const agents = byAgent.filter((r) => r.userId && r.cleaned > 0).length;
  return {
    roomsCleaned: cleaned,
    agents,
    cleanedPerAgent: agents ? Math.round((cleaned / agents) * 10) / 10 : 0,
    avgMinutes: timed.length
      ? Math.round(
          timed.reduce((s, r) => s + (r.avgMinutes ?? 0) * r.cleaned, 0) /
            Math.max(
              1,
              timed.reduce((s, r) => s + r.cleaned, 0),
            ),
        )
      : null,
    byAgent,
  };
}

export async function inventoryBlock(ctx: Ctx, q: Pick<Q, 'propertyId'>) {
  const [value, items] = await Promise.all([
    valuation(ctx, { propertyId: q.propertyId }),
    inTx(
      ctx,
      (tx) =>
        tx.$queryRaw<{ id: string; sku: string; name: string; qty: number; min_qty: number }[]>`
        SELECT i.id, i.sku, i.name, sum(l.qty)::float8 AS qty, i.min_qty::float8 AS min_qty
          FROM stock_levels l
          JOIN inventory_items i ON i.id = l.item_id
          JOIN warehouses w ON w.id = l.warehouse_id
         WHERE w.property_id = ${q.propertyId}::uuid AND w.deleted_at IS NULL
           AND i.is_active AND i.deleted_at IS NULL
         GROUP BY i.id, i.sku, i.name, i.min_qty
        HAVING sum(l.qty) <= 0 OR sum(l.qty) < i.min_qty
         ORDER BY sum(l.qty), i.name`,
    ),
  ]);
  const out = items.filter((i) => i.qty <= 0);
  return {
    currency: value.currency,
    stockValue: value.total,
    stockOuts: out.length,
    belowMinimum: items.length - out.length,
    stores: value.items.map((s) => ({
      id: s.warehouseId,
      name: s.name,
      items: s.items,
      value: s.value,
    })),
    alerts: items.slice(0, 20).map((i) => ({
      id: i.id,
      sku: i.sku,
      name: i.name,
      qty: Math.round(i.qty * 1000) / 1000,
      minQty: Math.round(i.min_qty * 1000) / 1000,
      stockOut: i.qty <= 0,
    })),
  };
}

const BUILDERS: Record<DepartmentKey, (ctx: Ctx, q: Q) => Promise<unknown>> = {
  restaurant: restaurantBlock,
  spa: spaBlock,
  activities: activitiesBlock,
  maintenance: maintenanceBlock,
  housekeeping: housekeepingBlock,
  inventory: inventoryBlock,
};

/** Departments of the plan: only the blocks whose module feature is entitled are returned. */
export async function departments(ctx: Ctx, q: Q) {
  checkRange(q.from, q.to);
  const p = await property(ctx, q.propertyId);
  const entitled: DepartmentKey[] = [];
  for (const b of DEPARTMENT_BLOCKS) if (await hasFeature(ctx, b.feature)) entitled.push(b.key);
  const blocks: Record<string, unknown> = {};
  for (const key of entitled) blocks[key] = await BUILDERS[key](ctx, q);
  return {
    propertyId: p.id,
    currency: p.currency,
    from: q.from,
    to: q.to,
    available: entitled,
    blocks,
  };
}

export { n };
