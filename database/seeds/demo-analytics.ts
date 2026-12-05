import type { AdminClient } from '../src/index.js';
import { seedId, seedToday, silentLog, type Logger } from './common.js';
import { LOME_SLUG } from './demo-lome.js';
import {
  DAY,
  HISTORY_MONTHS,
  PROFILES,
  fmt,
  monthsBack,
  simulate,
  type Day,
} from './demo-analytics-model.js';
import { seedActivity } from './demo-analytics-activity.js';
import { seedFutureBook } from './demo-analytics-book.js';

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
): Promise<{
  days: number;
  schedules: number;
  deliveries: number;
  bookStays: number;
  activity: Record<string, number>;
}> {
  const log = options.log ?? silentLog;
  const out = { days: 0, schedules: 0, deliveries: 0, bookStays: 0, activity: {} as Record<string, number> };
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

    // Operational activity of the last 30 days, then the order book around the business date.
    const act = await seedActivity(admin, p, open);
    for (const [k, v] of Object.entries(act)) out.activity[k] = (out.activity[k] ?? 0) + v;
    const stays = await seedFutureBook(admin, p, open);
    out.bookStays += stays;
    log(`${p.slug}: ${stays} generated stays around ${fmt(open)}, activity ${JSON.stringify(act)}`);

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
