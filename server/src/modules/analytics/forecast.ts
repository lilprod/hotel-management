/**
 * Forecast of occupancy and revenue over 30 / 60 / 90 days (OP-102, `analytics.advanced`).
 *
 * Simple, deterministic method (no randomness, no external model), documented in doc 04:
 *
 * 1. "On the books" (OTB) = nights of CONFIRMED and CHECKED_IN reservations, valued at their price
 *    snapshot excluding tax. PENDING reservations are reported apart, never added.
 * 2. projected(night) = OTB(night) + expected pick-up(night). The projection completes the real
 *    data, it never replaces it:
 *    - target level = rooms sold the same night N-1 (364 days earlier, same weekday) x trend, trend =
 *      rooms sold over the last 28 closed days / the same 28 days N-1, clamped to [0.5, 1.5];
 *    - gap = max(0, target - OTB);
 *    - expected pick-up = gap x remaining share r(lead), where lead = days between the business
 *      date and the night. r is 0 on the business date (projected = what is in house / booked) and
 *      grows with the lead time up to 1 (the whole gap is expected to be filled);
 *    - r(lead) comes from the real N-1 booking curve when reservation dates are known
 *      (1 - rooms on the books at that lead N-1 / rooms finally sold N-1, by 7-day block, method
 *      `pickup`); otherwise from a default linear curve r = min(1, lead / fullPickupDays), the
 *      setting `analytics.forecast_full_pickup_days` (default 60 days), method `curve`.
 *    A projection never goes below OTB nor above the rooms available that night.
 * 3. Projected revenue = OTB revenue + added rooms x ADR of the block (OTB revenue / OTB rooms, else
 *    the ADR of the last 28 closed days).
 *
 * Every day carries its `basis`: `projection` only when rooms were really added, else `bookings`.
 */
import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';
import { addDays } from '../availability/dates.js';
import { mulDivRound } from '../folio/tax-math.js';
import { availablePerNight, nightsOnTheBooks } from './nights.js';
import { daysBetween } from './kpi.js';
import { inTx, n, parseDay, scopedProperties, type Ctx, type Tx } from './common.js';

export const BLOCK_DAYS = 7;
const MIN_OTB_N1 = 5;
export const DEFAULT_FULL_PICKUP_DAYS = 60;
const TREND_MIN_MILLI = 500;
const TREND_MAX_MILLI = 1500;

export interface ForecastDayInput {
  date: string;
  /** Days between the business date and the night (0 = tonight). */
  leadDays: number;
  available: number;
  otb: { rooms: number; net: number };
  pending: { rooms: number; net: number };
  /** Rooms sold the same night N-1 (364 days earlier); null when that day was never closed. */
  n1Sold: number | null;
  /** Rooms that were on the books N-1 at the same lead time; null when unknown. */
  n1Otb: number | null;
}

export interface ForecastTrailing {
  sold: number;
  soldN1: number | null;
  roomRevenue: number;
}

export type ForecastBasis = 'bookings' | 'projection';

export interface ForecastDay {
  date: string;
  available: number;
  otbRooms: number;
  otbRevenue: number;
  pendingRooms: number;
  pendingRevenue: number;
  projectedRooms: number;
  projectedRevenue: number;
  basis: ForecastBasis;
  method: 'pickup' | 'curve' | 'none';
}

/** Ratio x 1000, half away from zero. */
const milli = (a: number, b: number) =>
  b <= 0 ? 0 : Number(mulDivRound(BigInt(a), 1000n, BigInt(b)));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Pure projection of the days (see the header for the method). */
export function projectDays(
  days: readonly ForecastDayInput[],
  trailing: ForecastTrailing,
  fullPickupDays: number = DEFAULT_FULL_PICKUP_DAYS,
): ForecastDay[] {
  const trendMilli =
    trailing.soldN1 && trailing.soldN1 > 0
      ? clamp(milli(trailing.sold, trailing.soldN1), TREND_MIN_MILLI, TREND_MAX_MILLI)
      : 1000;
  const trailingAdr =
    trailing.sold > 0
      ? Number(mulDivRound(BigInt(trailing.roomRevenue), 1n, BigInt(trailing.sold)))
      : 0;
  const out: ForecastDay[] = [];
  for (let start = 0; start < days.length; start += BLOCK_DAYS) {
    const block = days.slice(start, start + BLOCK_DAYS);
    const otbRooms = block.reduce((s, d) => s + d.otb.rooms, 0);
    const otbNet = block.reduce((s, d) => s + d.otb.net, 0);
    const n1Otb = block.every((d) => d.n1Otb !== null)
      ? block.reduce((s, d) => s + (d.n1Otb ?? 0), 0)
      : null;
    const n1Sold = block.every((d) => d.n1Sold !== null)
      ? block.reduce((s, d) => s + (d.n1Sold ?? 0), 0)
      : null;
    // Real N-1 booking curve: share of the final level still to come at this lead time.
    const realRemaining =
      n1Otb !== null && n1Sold !== null && n1Otb >= MIN_OTB_N1 && n1Sold > 0
        ? clamp(1000 - milli(n1Otb, n1Sold), 0, 1000)
        : null;
    const adr =
      otbRooms > 0 ? Number(mulDivRound(BigInt(otbNet), 1n, BigInt(otbRooms))) : trailingAdr;
    for (const d of block) {
      let projected = d.otb.rooms;
      let method: ForecastDay['method'] = 'none';
      if (d.n1Sold !== null) {
        const target = Number(mulDivRound(BigInt(d.n1Sold), BigInt(trendMilli), 1000n));
        const gap = Math.max(0, target - d.otb.rooms);
        const defaultRemaining = clamp(milli(d.leadDays, Math.max(1, fullPickupDays)), 0, 1000);
        const remaining = d.leadDays <= 0 ? 0 : (realRemaining ?? defaultRemaining);
        projected = d.otb.rooms + Number(mulDivRound(BigInt(gap), BigInt(remaining), 1000n));
        method = realRemaining !== null ? 'pickup' : 'curve';
      }
      projected = Math.min(Math.max(projected, d.otb.rooms), Math.max(d.available, d.otb.rooms));
      const added = projected - d.otb.rooms;
      out.push({
        date: d.date,
        available: d.available,
        otbRooms: d.otb.rooms,
        otbRevenue: d.otb.net,
        pendingRooms: d.pending.rooms,
        pendingRevenue: d.pending.net,
        projectedRooms: projected,
        projectedRevenue: d.otb.net + added * adr,
        basis: added > 0 ? 'projection' : 'bookings',
        method,
      });
    }
  }
  return out;
}

export interface ForecastWindow {
  horizon: number;
  from: string;
  to: string;
  available: number;
  otbRooms: number;
  otbOccupancyBp: number;
  otbRevenue: number;
  pendingRooms: number;
  pendingRevenue: number;
  projectedRooms: number;
  projectedOccupancyBp: number;
  projectedRevenue: number;
  /** Share of the nights whose projection really adds rooms to the bookings (basis points). */
  projectionShareBp: number;
}

const bp = (a: number, b: number) =>
  b <= 0 ? 0 : Number(mulDivRound(BigInt(a), 10_000n, BigInt(b)));

/** Cumulative totals of the first `h` days, for each horizon. */
export function windowsOf(
  days: readonly ForecastDay[],
  horizons: readonly number[],
): ForecastWindow[] {
  return horizons.map((h) => {
    const w = days.slice(0, h);
    const sum = (f: (d: ForecastDay) => number) => w.reduce((s, d) => s + f(d), 0);
    const available = sum((d) => d.available);
    const projectedRooms = sum((d) => d.projectedRooms);
    const otbRooms = sum((d) => d.otbRooms);
    return {
      horizon: h,
      from: w[0]?.date ?? '',
      to: w.at(-1)?.date ?? '',
      available,
      otbRooms,
      otbOccupancyBp: bp(otbRooms, available),
      otbRevenue: sum((d) => d.otbRevenue),
      pendingRooms: sum((d) => d.pendingRooms),
      pendingRevenue: sum((d) => d.pendingRevenue),
      projectedRooms,
      projectedOccupancyBp: bp(projectedRooms, available),
      projectedRevenue: sum((d) => d.projectedRevenue),
      projectionShareBp: bp(w.filter((d) => d.basis === 'projection').length, w.length),
    };
  });
}

/** Rooms that were on the books for each night of `from..to` as of the end of `asOf`. */
async function bookedAsOf(
  tx: Tx,
  propertyId: string,
  asOf: string,
  from: string,
  to: string,
): Promise<Map<string, number>> {
  const rows = await tx.$queryRaw<{ date: string; rooms: number }[]>`
    SELECT e->>'date' AS date, count(*)::int AS rooms
      FROM reservation_rooms rr
      JOIN reservations res ON res.id = rr.reservation_id,
           jsonb_array_elements(rr.daily_prices) AS e
     WHERE rr.property_id = ${propertyId}::uuid
       AND res.status::text <> 'PENDING'
       AND COALESCE(res.confirmed_at, rr.created_at) < (${asOf}::date + 1)::timestamptz
       AND (res.cancelled_at IS NULL OR res.cancelled_at >= (${asOf}::date + 1)::timestamptz)
       AND rr.arrival <= ${to}::date AND rr.departure > ${from}::date
       AND (e->>'date')::date BETWEEN ${from}::date AND ${to}::date
     GROUP BY 1`;
  return new Map(rows.map((r) => [r.date, r.rooms]));
}

export const forecastSettings = {
  fullPickupDays: defineSetting({
    key: 'analytics.forecast_full_pickup_days',
    schema: z.number().int().min(7).max(180),
    default: DEFAULT_FULL_PICKUP_DAYS,
    scopes: ['PLATFORM', 'TENANT', 'PROPERTY'] as const,
    description:
      'Default booking curve of the forecast: lead time (days) from which the whole gap to last year is expected to be booked',
  }),
};

async function propertyDays(
  tx: Tx,
  propertyId: string,
  D: string,
  horizon: number,
): Promise<{ days: ForecastDayInput[]; trailing: ForecastTrailing }> {
  const last = addDays(D, horizon - 1);
  const n1From = addDays(D, -364);
  const n1To = addDays(last, -364);
  const [nights, avail, n1Booked, stats] = await Promise.all([
    nightsOnTheBooks(tx, propertyId, D, last),
    availablePerNight(tx, propertyId, D, last),
    bookedAsOf(tx, propertyId, n1From, n1From, n1To),
    tx.dailyStatsProperty.findMany({
      where: {
        propertyId,
        businessDate: { gte: parseDay(addDays(D, -28 - 364)), lt: parseDay(D) },
      },
      select: { businessDate: true, occupied: true, revenueRoom: true },
    }),
  ]);
  const sold = new Map(stats.map((r) => [r.businessDate.toISOString().slice(0, 10), r]));
  const days: ForecastDayInput[] = daysBetween(D, last).map((date, i) => {
    const cell = nights.get(date);
    const ref = addDays(date, -364);
    const hist = sold.get(ref);
    return {
      date,
      leadDays: i,
      available: avail.get(date) ?? 0,
      otb: {
        rooms: (cell?.CONFIRMED.rooms ?? 0) + (cell?.CHECKED_IN.rooms ?? 0),
        net: (cell?.CONFIRMED.net ?? 0) + (cell?.CHECKED_IN.net ?? 0),
      },
      pending: { rooms: cell?.PENDING.rooms ?? 0, net: cell?.PENDING.net ?? 0 },
      n1Sold: hist ? hist.occupied : null,
      // Without any closed day last year the bookings of that time are not a usable history.
      n1Otb: hist ? (n1Booked.get(ref) ?? 0) : null,
    };
  });
  const win = daysBetween(addDays(D, -28), addDays(D, -1));
  const cur = win.map((d) => sold.get(d)).filter((r): r is NonNullable<typeof r> => !!r);
  const prev = win
    .map((d) => sold.get(addDays(d, -364)))
    .filter((r): r is NonNullable<typeof r> => !!r);
  return {
    days,
    trailing: {
      sold: cur.reduce((s, r) => s + r.occupied, 0),
      soldN1: prev.length ? prev.reduce((s, r) => s + r.occupied, 0) : null,
      roomRevenue: cur.reduce((s, r) => s + n(r.revenueRoom), 0),
    },
  };
}

export const FORECAST_METHOD = {
  onTheBooks: 'Confirmed and checked-in reservations, valued excluding tax; pending apart.',
  projection:
    'Projected = OTB + expected pick-up. The projection completes the bookings, it never replaces them.',
  pickup:
    'Expected pick-up = max(0, N-1 level of the same night x 28-day trend [0.5, 1.5] - OTB) x share still to come at that lead time: nil on the business date, growing with the lead time up to the whole gap.',
  curve:
    'Share to come = real N-1 booking curve (7-day blocks) when reservation dates exist, else the default linear curve: lead / full pick-up days (setting analytics.forecast_full_pickup_days, 60 by default).',
  bounds: 'Never below OTB, never above the rooms available.',
  revenue: 'OTB revenue + added rooms x block ADR (OTB, else 28-day ADR).',
} as const;

export async function forecast(ctx: Ctx, q: { propertyId?: string | undefined; horizon: number }) {
  const properties = await scopedProperties(ctx, q.propertyId);
  if (!properties.length) return { empty: true as const, windows: [], days: [] };
  const D = properties
    .map((p) => p.businessDate)
    .sort()
    .at(-1)!;
  const per = await inTx(ctx, async (tx) => {
    const out = [];
    for (const p of properties) out.push(await propertyDays(tx, p.id, D, q.horizon));
    return out;
  });
  const fullDays = await Promise.all(
    properties.map(
      (p) =>
        ctx.services.settings.get(forecastSettings.fullPickupDays as never, {
          tenantId: ctx.tenantId,
          propertyId: p.id,
        }) as Promise<number>,
    ),
  );
  const projected = per.map((p, i) => projectDays(p.days, p.trailing, fullDays[i]));
  // Properties add up night by night.
  const merged: ForecastDay[] = projected[0]!.map((d, i) => {
    const sum = (f: (x: ForecastDay) => number) => projected.reduce((s, p) => s + f(p[i]!), 0);
    const methods = projected.map((p) => p[i]!.method);
    const method = methods.includes('pickup')
      ? 'pickup'
      : methods.includes('curve')
        ? 'curve'
        : 'none';
    return {
      date: d.date,
      available: sum((x) => x.available),
      otbRooms: sum((x) => x.otbRooms),
      otbRevenue: sum((x) => x.otbRevenue),
      pendingRooms: sum((x) => x.pendingRooms),
      pendingRevenue: sum((x) => x.pendingRevenue),
      projectedRooms: sum((x) => x.projectedRooms),
      projectedRevenue: sum((x) => x.projectedRevenue),
      basis: sum((x) => x.projectedRooms) > sum((x) => x.otbRooms) ? 'projection' : 'bookings',
      method,
    };
  });
  const horizons = [30, 60, 90].filter((h) => h <= q.horizon);
  return {
    empty: false as const,
    propertyId: properties.length === 1 ? properties[0]!.id : null,
    currency: properties[0]!.currency,
    businessDate: D,
    horizon: q.horizon,
    method: FORECAST_METHOD,
    windows: windowsOf(merged, horizons.length ? horizons : [q.horizon]),
    days: merged,
  };
}
