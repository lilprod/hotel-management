import { seedToday } from './common.js';
import { JESS_SLUG } from './demo-jess.js';
import { LOME_SLUG } from './demo-lome.js';

/** Model of the demo hotels' activity (shared by the history and the future book). */
export const DAY = 86_400_000;
/** Months of history before the current one (the previous year is needed for N-1). */
export const HISTORY_MONTHS = 25;

export interface Profile {
  slug: string;
  rooms: number;
  /** Average daily rate of the base year, XOF excluding tax. */
  adr: number;
  /** Revenue of the other departments as a share of the room revenue, basis points per code. */
  shares: Record<string, number>;
  covers: number;
  appointments: number;
}

export const PROFILES: Profile[] = [
  {
    slug: LOME_SLUG,
    rooms: 60,
    adr: 36_000,
    shares: { RES: 3200, SPA: 900, ACT: 450 },
    covers: 1,
    appointments: 1,
  },
  { slug: JESS_SLUG, rooms: 30, adr: 28_000, shares: { RES: 2400 }, covers: 1, appointments: 0 },
];

/** Seasonal occupancy of the coast of Togo, basis points per calendar month (Jan = index 0). */
const SEASON = [6800, 7200, 7000, 6400, 5600, 5200, 5800, 6600, 5400, 6200, 7000, 8200];
/** Weekday effect (Sunday = 0), basis points added to the seasonal rate. */
const WEEKDAY = [-600, -900, -300, 0, 300, 900, 700];

/** Deterministic pseudo-noise in [-1, 1] from an integer (no Math.random: stable across runs). */
export function noise(n: number): number {
  let x = (n ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return (x / 0xffffffff) * 2 - 1;
}

export const dayNumber = (d: Date) => Math.floor(d.getTime() / DAY);
export const fmt = (d: Date) => d.toISOString().slice(0, 10);

/** First day of the month `months` before the one of `from`. */
export function monthsBack(from: Date, months: number): Date {
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - months, 1));
}

export interface Day {
  date: Date;
  sold: number;
  available: number;
  room: number;
  byDept: Record<string, number>;
  arrivals: number;
  departures: number;
}

export function simulate(p: Profile, date: Date): Day {
  const n = dayNumber(date);
  const monthIndex = date.getUTCMonth();
  // Year-over-year growth: the last 12 months run ~7 % above the year before.
  const age = (dayNumber(seedToday()) - n) / 365;
  const growth = age < 1 ? 10_000 : 9_300;
  const bp = Math.max(
    1200,
    Math.min(
      9700,
      Math.round(((SEASON[monthIndex]! + WEEKDAY[date.getUTCDay()]! + noise(n) * 600) * growth) / 10_000),
    ),
  );
  // A room out of service now and then: the denominator excludes it.
  const outOfService = noise(n * 7 + 3) > 0.82 ? 2 : noise(n * 5 + 1) > 0.6 ? 1 : 0;
  const available = p.rooms - outOfService;
  const sold = Math.min(available, Math.round((available * bp) / 10_000));
  const rate = Math.round((p.adr * growth * (1 + noise(n * 3 + 9) * 0.04)) / 10_000 / 100) * 100;
  const room = sold * rate;
  const byDept: Record<string, number> = { ROOM: room };
  for (const [code, share] of Object.entries(p.shares)) {
    byDept[code] = Math.round((room * share * (1 + noise(n + code.length) * 0.12)) / 10_000 / 100) * 100;
  }
  const arrivals = Math.round(sold * (0.34 + noise(n * 11) * 0.06));
  return { date, sold, available, room, byDept, arrivals, departures: Math.round(sold * 0.33) };
}

