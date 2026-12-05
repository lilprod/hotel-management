/**
 * Pure maths of the lodging KPIs (OP-100). Integers only: ratios use `mulDivRound` (half away
 * from zero), nothing is averaged from daily ratios.
 *
 * - TO     = rooms sold / rooms available (out-of-service rooms are not available), basis points;
 * - ADR    = room revenue (excl. tax) / rooms sold;
 * - RevPAR = room revenue (excl. tax) / rooms available.
 */
import { mulDivRound } from '../folio/tax-math.js';
import { addDays, diffDays } from '../availability/dates.js';

export interface Totals {
  sold: number;
  available: number;
  /** Room revenue excluding tax (minor units). */
  roomRevenue: number;
  /** Net revenue of every department (minor units). */
  totalRevenue: number;
  /** Days added up. */
  days: number;
}

export interface Kpi extends Totals {
  /** Occupancy in basis points (6 667 = 66.67 %). */
  occupancyBp: number;
  adr: number;
  revpar: number;
}

export const emptyTotals = (): Totals => ({
  sold: 0,
  available: 0,
  roomRevenue: 0,
  totalRevenue: 0,
  days: 0,
});

export function addTotals(a: Totals, b: Totals): Totals {
  return {
    sold: a.sold + b.sold,
    available: a.available + b.available,
    roomRevenue: a.roomRevenue + b.roomRevenue,
    totalRevenue: a.totalRevenue + b.totalRevenue,
    days: a.days + b.days,
  };
}

const ratio = (a: number, b: number, scale = 1): number =>
  b <= 0 ? 0 : Number(mulDivRound(BigInt(a), BigInt(scale), BigInt(b)));

export function kpiOf(t: Totals): Kpi {
  return {
    ...t,
    occupancyBp: ratio(t.sold, t.available, 10_000),
    adr: ratio(t.roomRevenue, t.sold),
    revpar: ratio(t.roomRevenue, t.available),
  };
}

/** Relative variation in basis points (`(a - b) / b`); null when there is no base. */
export function variationBp(current: number, base: number): number | null {
  if (base === 0) return null;
  return Number(mulDivRound(BigInt(current - base), 10_000n, BigInt(Math.abs(base))));
}

// ───────────────────────────── periods ─────────────────────────────

export interface Period {
  from: string;
  to: string;
}

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Same calendar day one year earlier (29 February → 28 February). */
export function shiftYear(day: string, years: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const ty = y + years;
  const td = Math.min(d, daysInMonth(ty, m));
  return `${String(ty).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(td).padStart(2, '0')}`;
}

export const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
export const yearStart = (day: string) => `${day.slice(0, 4)}-01-01`;

/** First day of the month `n` months away from the month of `day`. */
export function shiftMonthStart(day: string, n: number): string {
  const [y, m] = day.split('-').map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + n;
  return `${String(Math.floor(idx / 12)).padStart(4, '0')}-${String((idx % 12) + 1).padStart(2, '0')}-01`;
}

export const lastDayOfMonth = (day: string) => addDays(shiftMonthStart(day, 1), -1);

export type PeriodKey = 'day' | 'mtd' | 'ytd';

/** Day, month-to-date and year-to-date of business date `D`. */
export function periodsOf(D: string): Record<PeriodKey, Period> {
  return {
    day: { from: D, to: D },
    mtd: { from: monthStart(D), to: D },
    ytd: { from: yearStart(D), to: D },
  };
}

/** Same period one year earlier (N-1). */
export const n1Of = (p: Period): Period => ({
  from: shiftYear(p.from, -1),
  to: shiftYear(p.to, -1),
});

/**
 * Previous period of the same length: yesterday for the day; for the month, the same number of
 * days of the previous month (clamped to its length); none for the year (N-1 is the comparison).
 */
export function previousOf(key: PeriodKey, p: Period): Period | null {
  if (key === 'day') return { from: addDays(p.from, -1), to: addDays(p.to, -1) };
  if (key === 'ytd') return null;
  const from = shiftMonthStart(p.from, -1);
  const length = diffDays(p.from, p.to);
  const last = lastDayOfMonth(from);
  const to = addDays(from, length);
  return { from, to: to > last ? last : to };
}

/** Days `from..to` included. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
