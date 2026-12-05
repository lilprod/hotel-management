/**
 * Real-time dashboard (OP-100, every plan): occupancy of the day, arrivals / departures, revenue
 * of the day and of the month by department, TO / ADR / RevPAR for the day, month-to-date and
 * year-to-date, each compared with N-1 and with the previous period.
 *
 * Source of truth: the closed days are read from `daily_stats_property` (written by the night
 * audit and immutable once the day is closed). The open business day has no closing yet: it is
 * ESTIMATED from the bookings (rooms sold = nights of confirmed / checked-in stays, revenue = their
 * price snapshot excluding tax) and from the postings of the day, and flagged `estimated`.
 */
import { DEPT } from '../folio/repository.js';
import {
  addTotals,
  emptyTotals,
  kpiOf,
  n1Of,
  periodsOf,
  previousOf,
  shiftMonthStart,
  shiftYear,
  variationBp,
  yearStart,
  daysBetween,
  type Kpi,
  type Period,
  type PeriodKey,
  type Totals,
} from './kpi.js';
import { addDays } from '../availability/dates.js';
import { availablePerNight, nightsOnTheBooks } from './nights.js';
import {
  inTx,
  n,
  parseDay,
  scopedProperties,
  type Ctx,
  type PropertyInfo,
  type Tx,
} from './common.js';

export interface DayRow {
  sold: number;
  available: number;
  roomRevenue: number;
  totalRevenue: number;
  byDept: Record<string, number>;
  estimated: boolean;
}

export type Ledger = Map<string, DayRow>;

const blank = (): DayRow => ({
  sold: 0,
  available: 0,
  roomRevenue: 0,
  totalRevenue: 0,
  byDept: {},
  estimated: false,
});

function put(ledger: Ledger, date: string, row: Omit<DayRow, 'estimated'>, estimated: boolean) {
  const cur = ledger.get(date) ?? blank();
  cur.sold += row.sold;
  cur.available += row.available;
  cur.roomRevenue += row.roomRevenue;
  cur.totalRevenue += row.totalRevenue;
  for (const [k, v] of Object.entries(row.byDept)) cur.byDept[k] = (cur.byDept[k] ?? 0) + v;
  cur.estimated ||= estimated;
  ledger.set(date, cur);
}

/** Totals of a period, plus whether it includes an estimated day. */
export function sumLedger(
  ledger: Ledger,
  p: Period,
): { totals: Totals; estimated: boolean; byDept: Record<string, number> } {
  let totals = emptyTotals();
  let estimated = false;
  const byDept: Record<string, number> = {};
  for (const d of daysBetween(p.from, p.to)) {
    const r = ledger.get(d);
    if (!r) continue;
    totals = addTotals(totals, {
      sold: r.sold,
      available: r.available,
      roomRevenue: r.roomRevenue,
      totalRevenue: r.totalRevenue,
      days: 1,
    });
    estimated ||= r.estimated;
    for (const [k, v] of Object.entries(r.byDept)) byDept[k] = (byDept[k] ?? 0) + v;
  }
  return { totals, estimated, byDept };
}

interface OpenDay {
  property: PropertyInfo;
  date: string;
  row: Omit<DayRow, 'estimated'>;
  movements: Movements;
  live: Record<string, number>;
}

export interface Movements {
  arrivals: { expected: number; done: number };
  departures: { expected: number; done: number };
  inHouse: number;
}

/** Estimate of the open business day of one property, with the live postings of the day. */
async function estimateOpenDay(tx: Tx, p: PropertyInfo): Promise<OpenDay> {
  const D = p.businessDate;
  const day = parseDay(D);
  const [nights, avail, lines, arrivals, departures, inHouse] = await Promise.all([
    nightsOnTheBooks(tx, p.id, D, D, ['CONFIRMED', 'CHECKED_IN']),
    availablePerNight(tx, p.id, D, D),
    tx.folioLine.groupBy({
      by: ['departmentCode'],
      where: {
        propertyId: p.id,
        businessDate: day,
        type: { not: 'TAX' },
        NOT: { departmentCode: DEPT.cityLedger },
      },
      _sum: { amount: true },
    }),
    tx.reservationRoom.groupBy({
      by: ['status'],
      where: { propertyId: p.id, arrival: day },
      _count: { _all: true },
    }),
    tx.reservationRoom.groupBy({
      by: ['status'],
      where: { propertyId: p.id, departure: day },
      _count: { _all: true },
    }),
    tx.reservationRoom.count({ where: { propertyId: p.id, status: 'CHECKED_IN' } }),
  ]);
  const cell = nights.get(D);
  const sold = (cell?.CONFIRMED.rooms ?? 0) + (cell?.CHECKED_IN.rooms ?? 0);
  const roomNet = (cell?.CONFIRMED.net ?? 0) + (cell?.CHECKED_IN.net ?? 0);
  // Other departments: what is already posted today (restaurant, spa, extras...). Room revenue is
  // the estimate of the nights on the books, not the (not yet posted) room lines.
  const live: Record<string, number> = {};
  for (const l of lines) {
    const code = l.departmentCode ?? 'OTHER';
    if (code === DEPT.room) continue;
    const amount = n(l._sum.amount);
    if (amount !== 0) live[code] = (live[code] ?? 0) + amount;
  }
  const byDept = { ...live, ...(roomNet ? { [DEPT.room]: roomNet } : {}) };
  const count = (rows: { status: string; _count: { _all: number } }[], ...s: string[]) =>
    rows.filter((r) => s.includes(r.status)).reduce((t, r) => t + r._count._all, 0);
  return {
    property: p,
    date: D,
    row: {
      sold,
      available: avail.get(D) ?? 0,
      roomRevenue: roomNet,
      totalRevenue: Object.values(byDept).reduce((s, v) => s + v, 0),
      byDept,
    },
    live,
    movements: {
      arrivals: {
        expected: count(arrivals, 'CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'COMPLETED'),
        done: count(arrivals, 'CHECKED_IN', 'CHECKED_OUT', 'COMPLETED'),
      },
      departures: {
        expected: count(departures, 'CHECKED_IN', 'CHECKED_OUT', 'COMPLETED'),
        done: count(departures, 'CHECKED_OUT', 'COMPLETED'),
      },
      inHouse,
    },
  };
}

/** Closed days of the given properties, read from the night-audit aggregates. */
export async function closedLedger(
  tx: Tx,
  properties: readonly PropertyInfo[],
  from: string,
  to?: string,
) {
  const ledger: Ledger = new Map();
  let lastClosed: string | null = null;
  const rows = await tx.dailyStatsProperty.findMany({
    where: {
      propertyId: { in: properties.map((p) => p.id) },
      businessDate: { gte: parseDay(from), ...(to ? { lte: parseDay(to) } : {}) },
    },
    select: {
      businessDate: true,
      occupied: true,
      available: true,
      revenueRoom: true,
      revenueTotal: true,
      revenueByDept: true,
      paymentsByMethod: true,
      taxes: true,
      vatTotal: true,
      touristTaxTotal: true,
      paymentsTotal: true,
    },
    orderBy: { businessDate: 'asc' },
  });
  for (const r of rows) {
    const date = r.businessDate.toISOString().slice(0, 10);
    if (!lastClosed || date > lastClosed) lastClosed = date;
    put(
      ledger,
      date,
      {
        sold: r.occupied,
        available: r.available,
        roomRevenue: n(r.revenueRoom),
        totalRevenue: n(r.revenueTotal),
        byDept: (r.revenueByDept ?? {}) as Record<string, number>,
      },
      false,
    );
  }
  return { ledger, rows, lastClosed };
}

/**
 * Closed days (from the audit aggregates) of every property from `from` on, plus the estimate of
 * each property's open day. Rows of several properties are added up by date.
 */
export async function loadLedger(
  tx: Tx,
  properties: readonly PropertyInfo[],
  from: string,
): Promise<{ ledger: Ledger; open: OpenDay[]; lastClosed: string | null }> {
  const { ledger, rows, lastClosed } = await closedLedger(tx, properties, from);
  const open: OpenDay[] = [];
  for (const p of properties) {
    if (p.businessDate < from) continue;
    // A day closed meanwhile (aggregate already stored) is not estimated twice.
    if (rows.some((r) => r.businessDate.toISOString().slice(0, 10) === p.businessDate)) continue;
    const o = await estimateOpenDay(tx, p);
    put(ledger, o.date, o.row, true);
    open.push(o);
  }
  return { ledger, open, lastClosed };
}

export interface KpiBlock {
  period: Period;
  kpi: Kpi;
  /** The period includes the estimated open day. */
  estimated: boolean;
  n1: { period: Period; kpi: Kpi; estimated: boolean; variationBp: VariationSet };
  previous: { period: Period; kpi: Kpi; variationBp: VariationSet } | null;
}

export interface VariationSet {
  /** Points of occupancy (basis points of TO) between the two periods. */
  occupancyPointsBp: number;
  adr: number | null;
  revpar: number | null;
  roomRevenue: number | null;
  totalRevenue: number | null;
}

function variations(cur: Kpi, base: Kpi): VariationSet {
  return {
    occupancyPointsBp: cur.occupancyBp - base.occupancyBp,
    adr: variationBp(cur.adr, base.adr),
    revpar: variationBp(cur.revpar, base.revpar),
    roomRevenue: variationBp(cur.roomRevenue, base.roomRevenue),
    totalRevenue: variationBp(cur.totalRevenue, base.totalRevenue),
  };
}

export function kpiBlock(ledger: Ledger, key: PeriodKey, period: Period): KpiBlock {
  const cur = sumLedger(ledger, period);
  const kpi = kpiOf(cur.totals);
  const n1p = n1Of(period);
  const n1 = sumLedger(ledger, n1p);
  const n1k = kpiOf(n1.totals);
  const prevP = previousOf(key, period);
  const prev = prevP ? sumLedger(ledger, prevP) : null;
  const prevK = prev ? kpiOf(prev.totals) : null;
  return {
    period,
    kpi,
    estimated: cur.estimated,
    n1: { period: n1p, kpi: n1k, estimated: n1.estimated, variationBp: variations(kpi, n1k) },
    previous:
      prevP && prevK
        ? { period: prevP, kpi: prevK, variationBp: variations(kpi, prevK) }
        : null,
  };
}

export interface DashboardQuery {
  propertyId?: string | undefined;
}

export async function dashboard(ctx: Ctx, q: DashboardQuery) {
  const properties = await scopedProperties(ctx, q.propertyId);
  if (!properties.length)
    return { empty: true as const, properties: [], currency: 'XOF', timezone: null };
  // Reference day: the latest open business date of the selection.
  const D = properties.map((p) => p.businessDate).sort().at(-1)!;
  const periods = periodsOf(D);
  const monthsBack = shiftMonthStart(D, -11);
  const from = [shiftYear(yearStart(D), -1), shiftYear(monthsBack, -1)].sort()[0]!;
  const { ledger, open, lastClosed } = await inTx(ctx, (tx) => loadLedger(tx, properties, from));

  const kpis = {
    day: kpiBlock(ledger, 'day', periods.day),
    mtd: kpiBlock(ledger, 'mtd', periods.mtd),
    ytd: kpiBlock(ledger, 'ytd', periods.ytd),
  };
  const today = sumLedger(ledger, periods.day);
  const month = sumLedger(ledger, periods.mtd);
  const movements: Movements = open.reduce(
    (m, o) => ({
      arrivals: {
        expected: m.arrivals.expected + o.movements.arrivals.expected,
        done: m.arrivals.done + o.movements.arrivals.done,
      },
      departures: {
        expected: m.departures.expected + o.movements.departures.expected,
        done: m.departures.done + o.movements.departures.done,
      },
      inHouse: m.inHouse + o.movements.inHouse,
    }),
    {
      arrivals: { expected: 0, done: 0 },
      departures: { expected: 0, done: 0 },
      inHouse: 0,
    } as Movements,
  );

  const daily = daysBetween(addDays(D, -29), D).map((date) => {
    const r = ledger.get(date);
    const k = kpiOf({
      sold: r?.sold ?? 0,
      available: r?.available ?? 0,
      roomRevenue: r?.roomRevenue ?? 0,
      totalRevenue: r?.totalRevenue ?? 0,
      days: r ? 1 : 0,
    });
    return {
      date,
      estimated: r?.estimated ?? false,
      hasData: !!r,
      occupancyBp: k.occupancyBp,
      adr: k.adr,
      revpar: k.revpar,
      roomRevenue: k.roomRevenue,
      totalRevenue: k.totalRevenue,
    };
  });
  const monthly = Array.from({ length: 12 }, (_, i) => {
    const start = shiftMonthStart(D, i - 11);
    const end = i === 11 ? D : addDays(shiftMonthStart(start, 1), -1);
    const cur = sumLedger(ledger, { from: start, to: end });
    const prev = sumLedger(ledger, n1Of({ from: start, to: end }));
    const k = kpiOf(cur.totals);
    const pk = kpiOf(prev.totals);
    return {
      month: start.slice(0, 7),
      estimated: cur.estimated,
      occupancyBp: k.occupancyBp,
      adr: k.adr,
      revpar: k.revpar,
      roomRevenue: k.roomRevenue,
      totalRevenue: k.totalRevenue,
      n1: {
        occupancyBp: pk.occupancyBp,
        adr: pk.adr,
        revpar: pk.revpar,
        totalRevenue: pk.totalRevenue,
        hasData: pk.available > 0,
      },
    };
  });

  const single = properties.length === 1 ? properties[0]! : null;
  return {
    empty: false as const,
    generatedAt: new Date().toISOString(),
    properties: properties.map((p) => ({ id: p.id, name: p.name })),
    propertyId: single?.id ?? null,
    currency: properties[0]!.currency,
    timezone: single?.timezone ?? null,
    businessDate: D,
    lastClosedDate: lastClosed,
    definitions: {
      occupancy: 'rooms sold / rooms available (out-of-service rooms excluded)',
      adr: 'room revenue excl. tax / rooms sold',
      revpar: 'room revenue excl. tax / rooms available',
    },
    today: {
      date: D,
      estimated: today.estimated,
      occupancy: {
        sold: today.totals.sold,
        available: today.totals.available,
        bp: kpis.day.kpi.occupancyBp,
      },
      movements,
      revenue: {
        total: today.totals.totalRevenue,
        byDepartment: today.byDept,
      },
    },
    month: {
      from: periods.mtd.from,
      to: periods.mtd.to,
      estimated: month.estimated,
      revenue: { total: month.totals.totalRevenue, byDepartment: month.byDept },
    },
    kpis,
    series: { daily, monthly },
  };
}
