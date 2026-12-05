import type { AdminClient } from '../src/index.js';
import { seedId, seedToday, silentLog, type Logger } from './common.js';
import { JESS_SLUG } from './demo-jess.js';
import { LOME_SLUG } from './demo-lome.js';

const DAY = 86_400_000;
/** Months of history before the current one (the previous year is needed for N-1). */
const HISTORY_MONTHS = 25;

interface Profile {
  slug: string;
  rooms: number;
  /** Average daily rate of the base year, XOF excluding tax. */
  adr: number;
  /** Revenue of the other departments as a share of the room revenue, basis points per code. */
  shares: Record<string, number>;
  covers: number;
  appointments: number;
}

const PROFILES: Profile[] = [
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
function noise(n: number): number {
  let x = (n ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return (x / 0xffffffff) * 2 - 1;
}

const dayNumber = (d: Date) => Math.floor(d.getTime() / DAY);
const fmt = (d: Date) => d.toISOString().slice(0, 10);

/** First day of the month `months` before the one of `from`. */
function monthsBack(from: Date, months: number): Date {
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - months, 1));
}

interface Day {
  date: Date;
  sold: number;
  available: number;
  room: number;
  byDept: Record<string, number>;
  arrivals: number;
  departures: number;
}

function simulate(p: Profile, date: Date): Day {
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

/**
 * Rolling history for the dashboards and reports (L16): ~25 months of closed days, so that the
 * month, the year and the same period of the previous year are all populated. The rows are what the
 * night audit stores (`night_audits`, `daily_stats_property`, `daily_stats_department`), for the
 * Premium and the Medium demo hotels, up to the day before the business date. Deterministic from the
 * day (no random), relative to `seedToday()`, and inserted only where missing, so a re-run is a
 * no-op and a later run adds the new days. Also seeds the weekly report e-mailing of Hôtel 2 Février
 * (Premium) with its past sends.
 */
export async function seedDemoAnalytics(
  admin: AdminClient,
  options: { log?: Logger } = {},
): Promise<{ days: number; schedules: number; deliveries: number }> {
  const log = options.log ?? silentLog;
  const out = { days: 0, schedules: 0, deliveries: 0 };
  for (const p of PROFILES) {
    const tenantId = seedId(`tenant:${p.slug}`);
    const propertyId = seedId(`property:${p.slug}`);
    const property = await admin.property.findUnique({ where: { id: propertyId } });
    if (!property) continue;
    // The business date is the open day: history stops the day before.
    const open = property.businessDate ?? seedToday();
    const last = new Date(open.getTime() - DAY);
    const first = monthsBack(open, HISTORY_MONTHS);
    const days: Day[] = [];
    for (let d = first; d <= last; d = new Date(d.getTime() + DAY)) days.push(simulate(p, d));

    const taxes = (total: number) => [
      { code: 'TVA', name: 'TVA 18 %', kind: 'VAT', amount: Math.round(total * 0.18) },
    ];
    for (let i = 0; i < days.length; i += 400) {
      const chunk = days.slice(i, i + 400);
      await admin.nightAudit.createMany({
        skipDuplicates: true,
        data: chunk.map((d) => ({
          id: seedId(`night-audit:${p.slug}:${fmt(d.date)}`),
          tenantId,
          propertyId,
          businessDate: d.date,
          status: 'COMPLETED' as const,
          startedAt: new Date(d.date.getTime() + DAY + 60_000),
          completedAt: new Date(d.date.getTime() + DAY + 180_000),
          lockedAt: new Date(d.date.getTime() + DAY + 120_000),
        })),
      });
      await admin.dailyStatsProperty.createMany({
        skipDuplicates: true,
        data: chunk.map((d) => {
          const total = Object.values(d.byDept).reduce((s, v) => s + v, 0);
          const vat = Math.round(total * 0.18);
          return {
            id: seedId(`daily-stats:${p.slug}:${fmt(d.date)}`),
            tenantId,
            propertyId,
            businessDate: d.date,
            currency: property.currency,
            occupied: d.sold,
            available: d.available,
            revenueRoom: BigInt(d.room),
            revenueByDept: d.byDept,
            adr: BigInt(d.sold ? Math.round(d.room / d.sold) : 0),
            revpar: BigInt(Math.round(d.room / d.available)),
            covers: p.covers ? Math.round((d.byDept['RES'] ?? 0) / 9_000) : 0,
            appointments: p.appointments ? Math.round((d.byDept['SPA'] ?? 0) / 18_000) : 0,
            revenueTotal: BigInt(total),
            vatTotal: BigInt(vat),
            taxes: taxes(total),
            paymentsByMethod: [
              { method: 'CASH', amount: Math.round(total * 0.4) },
              { method: 'MOBILE_MONEY', amount: Math.round(total * 0.35) },
              { method: 'CARD', amount: total - Math.round(total * 0.4) - Math.round(total * 0.35) },
            ],
            paymentsTotal: BigInt(total),
            arrivals: d.arrivals,
            departures: d.departures,
            inHouse: d.sold,
          };
        }),
      });
      const dept = chunk.flatMap((d) =>
        Object.entries(d.byDept)
          .filter(([code]) => code !== 'ROOM')
          .map(([code, revenue]) => ({
            id: seedId(`daily-dept:${p.slug}:${fmt(d.date)}:${code}`),
            tenantId,
            propertyId,
            businessDate: d.date,
            departmentCode: code,
            currency: property.currency,
            revenue: BigInt(revenue),
            covers: code === 'RES' ? Math.round(revenue / 9_000) : null,
            appointments: code === 'SPA' ? Math.round(revenue / 18_000) : null,
          })),
      );
      await admin.dailyStatsDepartment.createMany({ skipDuplicates: true, data: dept });
    }
    out.days += days.length;
    log(`${p.slug}: ${days.length} closed days of history (${fmt(first)} to ${fmt(last)})`);

    if (p.slug === LOME_SLUG) {
      const r = await weeklySchedule(admin, p.slug, tenantId, propertyId, open);
      out.schedules += r.schedules;
      out.deliveries += r.deliveries;
    }
  }
  return out;
}

/** Monday 07:00 (Africa/Lome = UTC) report of the key indicators, with four past sends. */
async function weeklySchedule(
  admin: AdminClient,
  slug: string,
  tenantId: string,
  propertyId: string,
  open: Date,
) {
  const ownerId = seedId(`user:${slug}:owner`);
  const owner = await admin.user.findFirst({ where: { id: ownerId, tenantId } });
  if (!owner) return { schedules: 0, deliveries: 0 };
  const monday = (from: Date, offset: number) => {
    const iso = (from.getUTCDay() + 6) % 7; // 0 = Monday
    return new Date(from.getTime() + (offset * 7 - iso) * DAY + 7 * 3_600_000);
  };
  // Next Monday strictly after the open day, and the last sends before it.
  const next = monday(open, 1);
  const id = seedId(`report-schedule:${slug}:weekly-kpi`);
  const last = monday(open, 0);
  const lastSent = last.getTime() <= open.getTime() + 7 * 3_600_000 ? last : monday(open, -1);
  const data = {
    tenantId,
    propertyId,
    reportKey: 'kpi',
    name: 'Indicateurs hebdomadaires (direction)',
    frequency: 'WEEKLY' as const,
    weekday: 1,
    sendTime: '07:00',
    timezone: 'Africa/Lome',
    formats: ['PDF' as const, 'XLSX' as const],
    locale: 'fr',
    recipientUserIds: [ownerId],
    isActive: true,
    nextRunAt: next,
    lastRunAt: lastSent,
    createdBy: ownerId,
  };
  await admin.reportSchedule.upsert({
    where: { id },
    create: { id, ...data },
    update: { nextRunAt: next, lastRunAt: lastSent },
  });
  let deliveries = 0;
  for (let k = 0; k < 4; k++) {
    const sent = new Date(lastSent.getTime() - k * 7 * DAY);
    const to = new Date(sent.getTime() - 7 * 3_600_000 - DAY); // the Sunday before
    const from = new Date(to.getTime() - 6 * DAY);
    const runKey = fmt(sent);
    const delivery = {
      tenantId,
      scheduleId: id,
      runKey,
      reportKey: 'kpi',
      periodFrom: from,
      periodTo: to,
      status: 'SENT' as const,
      formats: ['PDF' as const, 'XLSX' as const],
      recipients: [{ userId: ownerId, email: owner.email }],
      fileIds: [],
      sentAt: sent,
    };
    await admin.reportDelivery.upsert({
      where: { scheduleId_runKey: { scheduleId: id, runKey } },
      create: { id: seedId(`report-delivery:${slug}:${runKey}`), ...delivery },
      update: {},
    });
    deliveries++;
  }
  return { schedules: 1, deliveries };
}
