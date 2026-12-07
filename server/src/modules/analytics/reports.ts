/**
 * Report catalogue (OP-100..104): every report is built once as a neutral table
 * (`TabularReport`), then rendered to JSON (screen), CSV, Excel or PDF by `export.ts`. Amounts are
 * integers in minor units (XOF), percentages are basis points or one-decimal numbers, dates are
 * business dates of the property (its own time zone).
 */
import { REPORTS } from '@hm/shared';
import { invalid } from '../property/common.js';
import { addDays } from '../availability/dates.js';
import { closedLedger, sumLedger } from './dashboard.js';
import {
  activitiesBlock,
  housekeepingBlock,
  inventoryBlock,
  maintenanceBlock,
  restaurantBlock,
  spaBlock,
} from './departments.js';
import { forecast } from './forecast.js';
import { kpiOf, n1Of, shiftYear } from './kpi.js';
import {
  DEPT_FALLBACK,
  labelsFor,
  langOf,
  METHOD_FALLBACK,
  PRIORITY_LABELS,
  type LabelKey,
} from './labels.js';
import { staff } from './staff.js';
import {
  assertReportAccess,
  checkRange,
  inTx,
  scopedProperties,
  type Ctx,
  type PropertyInfo,
} from './common.js';

export type Cell = string | number | null;
export type ColumnType = 'text' | 'date' | 'int' | 'money' | 'bp' | 'pct' | 'decimal';

export interface Column {
  label: string;
  type: ColumnType;
}

export interface Section {
  title?: string;
  columns: Column[];
  rows: Cell[][];
  totals?: Cell[];
}

export interface SummaryLine {
  label: string;
  value: Cell;
  type: ColumnType;
}

export interface TabularReport {
  key: string;
  title: string;
  subtitle: string;
  locale: string;
  property: { id: string; name: string } | null;
  currency: string;
  timezone: string;
  from: string | null;
  to: string | null;
  generatedAt: string;
  summary: SummaryLine[];
  sections: Section[];
  notes: string[];
}

export interface ReportParams {
  propertyId?: string | undefined;
  from: string;
  to: string;
  locale?: string | undefined;
}

type L = (k: LabelKey) => string;

const col = (label: string, type: ColumnType = 'text'): Column => ({ label, type });

/** Tenant-scoped department names of the properties (code → name), French fallbacks. */
async function departmentNames(ctx: Ctx, properties: readonly PropertyInfo[], locale: string) {
  const rows = await ctx.db.department.findMany({
    where: { propertyId: { in: properties.map((p) => p.id) }, deletedAt: null },
    select: { code: true, name: true },
  });
  const names = new Map(rows.map((r) => [r.code, r.name]));
  const fb = DEPT_FALLBACK[langOf(locale)];
  return (code: string) => names.get(code) ?? fb[code] ?? code;
}

interface Base {
  properties: PropertyInfo[];
  L: L;
  locale: string;
}

type Builder = (ctx: Ctx, p: ReportParams, base: Base) => Promise<Partial<TabularReport>>;

const single = (b: Base) => (b.properties.length === 1 ? b.properties[0]! : null);

// ───────────────────────────── base reports ─────────────────────────────

async function kpiReport(ctx: Ctx, p: ReportParams, b: Base): Promise<Partial<TabularReport>> {
  const { L } = b;
  const { ledger } = await inTx(ctx, (tx) =>
    closedLedger(tx, b.properties, shiftYear(p.from, -1), p.to),
  );
  const days: string[] = [];
  for (let d = p.from; d <= p.to; d = addDays(d, 1)) if (ledger.has(d)) days.push(d);
  const rows = days.map((d) => {
    const r = ledger.get(d)!;
    const k = kpiOf({ ...r, days: 1 });
    return [d, r.sold, r.available, k.occupancyBp, k.adr, k.revpar, r.roomRevenue, r.totalRevenue];
  });
  const cur = sumLedger(ledger, { from: p.from, to: p.to });
  const k = kpiOf(cur.totals);
  const prev = kpiOf(sumLedger(ledger, n1Of({ from: p.from, to: p.to })).totals);
  return {
    summary: [
      { label: L('occupancy'), value: k.occupancyBp, type: 'bp' },
      { label: L('adr'), value: k.adr, type: 'money' },
      { label: L('revpar'), value: k.revpar, type: 'money' },
      { label: L('roomRevenue'), value: k.roomRevenue, type: 'money' },
      { label: L('totalRevenue'), value: k.totalRevenue, type: 'money' },
      { label: `${L('occupancy')} ${L('n1')}`, value: prev.occupancyBp, type: 'bp' },
      { label: `${L('adr')} ${L('n1')}`, value: prev.adr, type: 'money' },
      { label: `${L('revpar')} ${L('n1')}`, value: prev.revpar, type: 'money' },
    ],
    sections: [
      {
        columns: [
          col(L('date'), 'date'),
          col(L('sold'), 'int'),
          col(L('available'), 'int'),
          col(L('occupancy'), 'bp'),
          col(L('adr'), 'money'),
          col(L('revpar'), 'money'),
          col(L('roomRevenue'), 'money'),
          col(L('totalRevenue'), 'money'),
        ],
        rows,
        totals: [
          L('total'),
          k.sold,
          k.available,
          k.occupancyBp,
          k.adr,
          k.revpar,
          k.roomRevenue,
          k.totalRevenue,
        ],
      },
    ],
    notes: [L('noteClosed'), L('noteDefinitions')],
  };
}

async function revenueReport(ctx: Ctx, p: ReportParams, b: Base): Promise<Partial<TabularReport>> {
  const { L } = b;
  const [{ ledger }, name] = await Promise.all([
    inTx(ctx, (tx) => closedLedger(tx, b.properties, p.from, p.to)),
    departmentNames(ctx, b.properties, b.locale),
  ]);
  const codes = [...new Set([...ledger.values()].flatMap((r) => Object.keys(r.byDept)))].sort();
  const days = [...ledger.keys()].sort();
  const rows = days.map((d) => {
    const r = ledger.get(d)!;
    return [d, ...codes.map((c) => r.byDept[c] ?? 0), r.totalRevenue];
  });
  const total = sumLedger(ledger, { from: p.from, to: p.to });
  const grand = total.totals.totalRevenue;
  const share = (code: string) =>
    grand ? Math.round(((total.byDept[code] ?? 0) * 10_000) / grand) : 0;
  return {
    summary: [{ label: L('totalRevenue'), value: grand, type: 'money' }],
    sections: [
      {
        title: L('department'),
        columns: [col(L('department')), col(L('amount'), 'money'), col(L('share'), 'bp')],
        rows: codes.map((c) => [name(c), total.byDept[c] ?? 0, share(c)]),
        totals: [L('total'), grand, grand ? 10_000 : 0],
      },
      {
        title: L('byDay'),
        columns: [
          col(L('date'), 'date'),
          ...codes.map((c) => col(name(c), 'money')),
          col(L('total'), 'money'),
        ],
        rows,
        totals: [L('total'), ...codes.map((c) => total.byDept[c] ?? 0), grand],
      },
    ],
    notes: [L('noteClosed')],
  };
}

async function paymentsReport(ctx: Ctx, p: ReportParams, b: Base): Promise<Partial<TabularReport>> {
  const { L } = b;
  const { rows } = await inTx(ctx, (tx) => closedLedger(tx, b.properties, p.from, p.to));
  const by = new Map<string, number>();
  for (const r of rows)
    for (const x of (r.paymentsByMethod ?? []) as { method: string; amount: number }[])
      by.set(x.method, (by.get(x.method) ?? 0) + x.amount);
  const fb = METHOD_FALLBACK[langOf(b.locale)];
  const total = [...by.values()].reduce((s, v) => s + v, 0);
  return {
    summary: [{ label: L('total'), value: total, type: 'money' }],
    sections: [
      {
        columns: [col(L('method')), col(L('amount'), 'money'), col(L('share'), 'bp')],
        rows: [...by.entries()]
          .sort((a, c) => c[1] - a[1])
          .map(([m, v]) => [fb[m] ?? m, v, total ? Math.round((v * 10_000) / total) : 0]),
        totals: [L('total'), total, total ? 10_000 : 0],
      },
    ],
    notes: [L('noteClosed')],
  };
}

async function taxesReport(ctx: Ctx, p: ReportParams, b: Base): Promise<Partial<TabularReport>> {
  const { L } = b;
  const { rows } = await inTx(ctx, (tx) => closedLedger(tx, b.properties, p.from, p.to));
  const by = new Map<string, { name: string; kind: string; amount: number }>();
  for (const r of rows)
    for (const t of (r.taxes ?? []) as {
      code: string;
      name: string;
      kind: string;
      amount: number;
    }[]) {
      const e = by.get(t.code) ?? { name: t.name, kind: t.kind, amount: 0 };
      e.amount += t.amount;
      by.set(t.code, e);
    }
  const list = [...by.entries()].sort((a, c) => a[0].localeCompare(c[0]));
  const total = list.reduce((s, [, v]) => s + v.amount, 0);
  return {
    summary: [{ label: L('total'), value: total, type: 'money' }],
    sections: [
      {
        columns: [col(L('tax')), col(L('kind')), col(L('amount'), 'money')],
        rows: list.map(([code, v]) => [
          `${v.name} (${code})`,
          v.kind === 'VAT' ? L('vat') : L('tourist'),
          v.amount,
        ]),
        totals: [L('total'), '', total],
      },
    ],
    notes: [L('noteClosed')],
  };
}

// ───────────────────────────── advanced reports ─────────────────────────────

const need = (b: Base) => {
  const p = single(b);
  if (!p) throw new Error('A single property is required');
  return p;
};

async function restaurantReport(
  ctx: Ctx,
  p: ReportParams,
  b: Base,
): Promise<Partial<TabularReport>> {
  const { L } = b;
  const r = await restaurantBlock(ctx, { propertyId: need(b).id, from: p.from, to: p.to });
  return {
    summary: [
      { label: L('covers'), value: r.covers, type: 'int' },
      { label: L('orders'), value: r.orders, type: 'int' },
      { label: L('revenue'), value: r.revenue, type: 'money' },
      { label: L('avgTicket'), value: r.averageTicket, type: 'money' },
    ],
    sections: [
      {
        title: L('byOutlet'),
        columns: [
          col(L('outlet')),
          col(L('orders'), 'int'),
          col(L('covers'), 'int'),
          col(L('revenue'), 'money'),
        ],
        rows: r.byOutlet.map((o) => [o.name, o.orders, o.covers, o.revenue]),
      },
      {
        title: L('byWaiter'),
        columns: [
          col(L('waiter')),
          col(L('orders'), 'int'),
          col(L('covers'), 'int'),
          col(L('revenue'), 'money'),
        ],
        rows: r.byWaiter.map((o) => [o.name, o.orders, o.covers, o.revenue]),
      },
      {
        title: L('byDay'),
        columns: [
          col(L('date'), 'date'),
          col(L('orders'), 'int'),
          col(L('covers'), 'int'),
          col(L('revenue'), 'money'),
        ],
        rows: r.byDay.map((d) => [d.date, d.orders, d.covers, d.revenue]),
        totals: [L('total'), r.orders, r.covers, r.revenue],
      },
    ],
    notes: [L('noteClosed')],
  };
}

async function spaReport(ctx: Ctx, p: ReportParams, b: Base): Promise<Partial<TabularReport>> {
  const { L } = b;
  const r = await spaBlock(ctx, { propertyId: need(b).id, from: p.from, to: p.to });
  return {
    summary: [
      { label: L('appointments'), value: r.appointments, type: 'int' },
      { label: L('revenue'), value: r.revenue, type: 'money' },
      {
        label: `${L('therapist')} - ${L('occupancyRate')}`,
        value: r.therapistOccupancyPct,
        type: 'decimal',
      },
      {
        label: `${L('rooms')} - ${L('occupancyRate')}`,
        value: r.roomOccupancyPct,
        type: 'decimal',
      },
    ],
    sections: [
      {
        title: L('byTherapist'),
        columns: [
          col(L('therapist')),
          col(L('appointments'), 'int'),
          col(L('revenue'), 'money'),
          col(L('occupancyRate'), 'decimal'),
        ],
        rows: r.byTherapist.map((t) => [t.name, t.appointments, t.revenue, t.occupancyPct]),
      },
      {
        title: L('byService'),
        columns: [col(L('service')), col(L('appointments'), 'int'), col(L('revenue'), 'money')],
        rows: r.byService.map((s) => [s.name, s.count, s.revenue]),
      },
      {
        title: L('rooms'),
        columns: [col(L('rooms')), col(L('occupancyRate'), 'decimal')],
        rows: r.rooms.map((x) => [x.name, x.occupancyPct]),
      },
    ],
    notes: [L('noteClosed')],
  };
}

async function activitiesReport(
  ctx: Ctx,
  p: ReportParams,
  b: Base,
): Promise<Partial<TabularReport>> {
  const { L } = b;
  const r = await activitiesBlock(ctx, { propertyId: need(b).id, from: p.from, to: p.to });
  return {
    summary: [
      { label: L('participants'), value: r.participants, type: 'int' },
      { label: L('fillRate'), value: r.fillRatePct, type: 'decimal' },
      { label: L('revenue'), value: r.revenue, type: 'money' },
    ],
    sections: [
      {
        columns: [
          col(L('activity')),
          col(L('bookings'), 'int'),
          col(L('participants'), 'int'),
          col(L('revenue'), 'money'),
        ],
        rows: r.byActivity.map((a) => [a.name, a.bookings, a.participants, a.revenue]),
        totals: [L('total'), r.bookings, r.participants, r.revenue],
      },
    ],
  };
}

async function maintenanceReport(
  ctx: Ctx,
  p: ReportParams,
  b: Base,
): Promise<Partial<TabularReport>> {
  const { L } = b;
  const r = await maintenanceBlock(ctx, { propertyId: need(b).id, from: p.from, to: p.to });
  const lang = langOf(b.locale);
  return {
    summary: [
      { label: L('open'), value: r.open, type: 'int' },
      { label: L('resolved'), value: r.resolved, type: 'int' },
      { label: L('avgResolution'), value: r.avgResolutionMinutes, type: 'int' },
    ],
    sections: [
      {
        title: L('byPriority'),
        columns: [
          col(L('priority')),
          col(L('open'), 'int'),
          col(L('created'), 'int'),
          col(L('resolved'), 'int'),
          col(L('avgResolution'), 'int'),
        ],
        rows: r.byPriority.map((x) => [
          PRIORITY_LABELS[lang][x.priority] ?? x.priority,
          x.open,
          x.created,
          x.resolved,
          x.avgResolutionMinutes,
        ]),
        totals: [L('total'), r.open, r.created, r.resolved, r.avgResolutionMinutes],
      },
    ],
  };
}

async function housekeepingReport(
  ctx: Ctx,
  p: ReportParams,
  b: Base,
): Promise<Partial<TabularReport>> {
  const { L } = b;
  const r = await housekeepingBlock(ctx, { propertyId: need(b).id, from: p.from, to: p.to });
  return {
    summary: [
      { label: L('cleaned'), value: r.roomsCleaned, type: 'int' },
      { label: L('avgMinutes'), value: r.avgMinutes, type: 'int' },
    ],
    sections: [
      {
        title: L('byAgent'),
        columns: [
          col(L('agent')),
          col(L('cleaned'), 'int'),
          col(L('assigned'), 'int'),
          col(L('avgMinutes'), 'int'),
        ],
        rows: r.byAgent.map((a) => [a.name, a.cleaned, a.assigned, a.avgMinutes]),
        totals: [
          L('total'),
          r.roomsCleaned,
          r.byAgent.reduce((s, a) => s + a.assigned, 0),
          r.avgMinutes,
        ],
      },
    ],
  };
}

async function inventoryReport(
  ctx: Ctx,
  p: ReportParams,
  b: Base,
): Promise<Partial<TabularReport>> {
  const { L } = b;
  const r = await inventoryBlock(ctx, { propertyId: need(b).id });
  return {
    summary: [
      { label: L('value'), value: r.stockValue, type: 'money' },
      { label: L('stockOut'), value: r.stockOuts, type: 'int' },
    ],
    sections: [
      {
        title: L('store'),
        columns: [col(L('store')), col(L('items'), 'int'), col(L('value'), 'money')],
        rows: r.stores.map((s) => [s.name, s.items, s.value]),
        totals: [L('total'), r.stores.reduce((s, x) => s + x.items, 0), r.stockValue],
      },
      {
        title: L('stockOut'),
        columns: [
          col(L('sku')),
          col(L('item')),
          col(L('qty'), 'decimal'),
          col(L('minQty'), 'decimal'),
          col(L('stockOut')),
        ],
        rows: r.alerts.map((a) => [
          a.sku,
          a.name,
          a.qty,
          a.minQty,
          a.stockOut ? L('yes') : L('no'),
        ]),
      },
    ],
  };
}

async function forecastReport(ctx: Ctx, p: ReportParams, b: Base): Promise<Partial<TabularReport>> {
  const { L } = b;
  const f = await forecast(ctx, { propertyId: single(b)?.id, horizon: 90 });
  if (f.empty) return { sections: [] };
  return {
    summary: f.windows.map((w) => ({
      label: `${w.horizon} j - ${L('projectedOccupancy')}`,
      value: w.projectedOccupancyBp,
      type: 'bp' as const,
    })),
    sections: [
      {
        title: L('horizon'),
        columns: [
          col(L('horizon'), 'int'),
          col(L('otbOccupancy'), 'bp'),
          col(L('otbRevenue'), 'money'),
          col(L('pendingRooms'), 'int'),
          col(L('projectedOccupancy'), 'bp'),
          col(L('projectedRevenue'), 'money'),
        ],
        rows: f.windows.map((w) => [
          w.horizon,
          w.otbOccupancyBp,
          w.otbRevenue,
          w.pendingRooms,
          w.projectedOccupancyBp,
          w.projectedRevenue,
        ]),
      },
      {
        title: L('byDay'),
        columns: [
          col(L('date'), 'date'),
          col(L('available'), 'int'),
          col(L('otbRooms'), 'int'),
          col(L('otbRevenue'), 'money'),
          col(L('pendingRooms'), 'int'),
          col(L('projectedRooms'), 'int'),
          col(L('projectedRevenue'), 'money'),
          col(L('basis')),
        ],
        rows: f.days.map((d) => [
          d.date,
          d.available,
          d.otbRooms,
          d.otbRevenue,
          d.pendingRooms,
          d.projectedRooms,
          d.projectedRevenue,
          d.basis === 'bookings' ? L('basisBookings') : L('basisProjection'),
        ]),
      },
    ],
    notes: [L('noteForecast')],
  };
}

async function staffReport(ctx: Ctx, p: ReportParams, b: Base): Promise<Partial<TabularReport>> {
  const { L } = b;
  const r = await staff(ctx, { propertyId: need(b).id, from: p.from, to: p.to });
  const sections: Section[] = [
    {
      title: L('employee'),
      columns: [
        col(L('employee')),
        col(L('department2')),
        col(L('planned'), 'int'),
        col(L('worked'), 'int'),
        col(L('late'), 'int'),
        col(L('missed'), 'int'),
        col(L('punctuality'), 'decimal'),
        col(L('tasksDone'), 'int'),
        col(L('tasksOnTime'), 'decimal'),
        col(L('tasksDelay'), 'int'),
      ],
      rows: r.rows.map((x) => [
        x.name,
        x.department,
        x.plannedMinutes,
        x.workedMinutes,
        x.lateCount,
        x.missedShifts,
        x.punctualityPct,
        x.tasksDone,
        x.tasksOnTimePct,
        x.avgTaskMinutes,
      ]),
    },
  ];
  if (r.waiters)
    sections.push({
      title: L('byWaiter'),
      columns: [
        col(L('waiter')),
        col(L('orders'), 'int'),
        col(L('covers'), 'int'),
        col(L('revenue'), 'money'),
        col(L('avgTicket'), 'money'),
      ],
      rows: r.waiters.map((w) => [w.name, w.orders, w.covers, w.revenue, w.averageTicket]),
    });
  if (r.practitioners)
    sections.push({
      title: L('byTherapist'),
      columns: [col(L('therapist')), col(L('appointments'), 'int'), col(L('revenue'), 'money')],
      rows: r.practitioners.map((t) => [t.name, t.appointments, t.revenue]),
    });
  return {
    summary: [
      { label: L('tasksDone'), value: r.totals.tasksDone, type: 'int' },
      { label: L('late'), value: r.totals.lateCount, type: 'int' },
      { label: L('missed'), value: r.totals.missedShifts, type: 'int' },
    ],
    sections,
    notes: [L('noteStaff')],
  };
}

const BUILDERS: Record<string, Builder> = {
  kpi: kpiReport,
  revenue: revenueReport,
  payments: paymentsReport,
  taxes: taxesReport,
  restaurant: restaurantReport,
  spa: spaReport,
  activities: activitiesReport,
  maintenance: maintenanceReport,
  housekeeping: housekeepingReport,
  inventory: inventoryReport,
  forecast: forecastReport,
  staff: staffReport,
};

/** Builds one report after the permission and plan checks of its catalogue entry. */
export async function buildReport(
  ctx: Ctx,
  key: string,
  params: ReportParams,
): Promise<TabularReport> {
  const def = await assertReportAccess(ctx, key);
  const needsProperty =
    def.group !== 'lodging' && def.group !== 'finance' && def.key !== 'forecast';
  if (needsProperty && !params.propertyId)
    throw invalid('propertyId', 'propertyId is required for this report', 'required');
  if (def.period) checkRange(params.from, params.to);
  const properties = await scopedProperties(ctx, params.propertyId);
  const locale = langOf(params.locale);
  const L = labelsFor(locale);
  const built = await BUILDERS[key]!(ctx, params, { properties, L, locale });
  const one = properties.length === 1 ? properties[0]! : null;
  const periodText = def.period ? `${params.from} - ${params.to}` : '';
  return {
    key,
    title: L(`title.${key}` as LabelKey),
    subtitle: [one?.name ?? L('allProperties'), periodText].filter(Boolean).join(' | '),
    locale,
    property: one ? { id: one.id, name: one.name } : null,
    currency: properties[0]?.currency ?? 'XOF',
    timezone: one?.timezone ?? properties[0]?.timezone ?? 'Africa/Lome',
    from: def.period ? params.from : null,
    to: def.period ? params.to : null,
    generatedAt: new Date().toISOString(),
    summary: built.summary ?? [],
    sections: built.sections ?? [],
    notes: built.notes ?? [],
  };
}

/** Reports the caller can read (permission + plan), for the catalogue of the reports page. */
export async function availableReports(ctx: Ctx) {
  const out = [];
  for (const r of REPORTS) {
    let allowed = true;
    let reason: 'permission' | 'plan' | null = null;
    try {
      await assertReportAccess(ctx, r.key);
    } catch (err) {
      allowed = false;
      reason = (err as { code?: string }).code === 'FEATURE_NOT_IN_PLAN' ? 'plan' : 'permission';
    }
    out.push({ key: r.key, group: r.group, period: r.period, allowed, reason });
  }
  return out;
}
