import { runWithTenant } from '@hm/database';
import type { Services } from '../../core/container.js';
import { defineJob, enqueueForTenant } from '../../jobs/context.js';
import { now, queuesOf, sendGuestNotice, systemCtx } from '../reservations/context.js';
import { settingAt } from './clock.js';
import { i18nName, SPA_FEATURE, type Ctx } from './common.js';
import { spaSettings } from './settings.js';
import { localDayOf, localStamp } from './time.js';

export const SPA_QUEUE = 'spa';

/**
 * Reminders of one tenant: every BOOKED / CONFIRMED appointment starting within
 * `spa.reminder_hours` that has not been reminded yet gets the `spa_appointment_reminder` notice
 * (e-mail / SMS through the notifications module). `reminder_sent_at` is stamped first, under a
 * conditional update, so a replayed job never sends twice (the idempotency key covers retries).
 */
export async function sendSpaReminders(ctx: Ctx, at: Date = now()) {
  const props = await ctx.db.property.findMany({
    where: { deletedAt: null },
    select: { id: true, name: true, phone: true, timezone: true },
  });
  let sent = 0;
  for (const p of props) {
    const hours = await settingAt(ctx, spaSettings.reminderHours, p.id);
    const channels = await settingAt(ctx, spaSettings.reminderChannels, p.id);
    const due = await ctx.db.appointment.findMany({
      where: {
        propertyId: p.id,
        status: { in: ['BOOKED', 'CONFIRMED'] },
        reminderSentAt: null,
        startAt: { gt: at, lte: new Date(at.getTime() + hours * 3_600_000) },
      },
      include: {
        guest: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
        spaService: { select: { nameI18n: true, durationMin: true } },
        therapist: { include: { employee: { select: { firstName: true, lastName: true } } } },
      },
      take: 500,
    });
    for (const a of due) {
      const claimed = await ctx.db.appointment.updateMany({
        where: { id: a.id, reminderSentAt: null },
        data: { reminderSentAt: at },
      });
      if (!claimed.count || !channels.length) continue;
      const g = a.guest;
      if (!g.email && !g.phone) continue;
      try {
        await sendGuestNotice(ctx.services, {
          tenantId: ctx.tenantId,
          channels,
          to: { ...(g.email ? { email: g.email } : {}), ...(g.phone ? { phone: g.phone } : {}) },
          templateCode: 'spa_appointment_reminder',
          guestId: g.id,
          data: {
            guest: { firstName: g.firstName, lastName: g.lastName },
            hotel: { name: p.name, phone: p.phone ?? '' },
            spa: {
              service: i18nName(a.spaService.nameI18n),
              date: localDayOf(a.startAt, p.timezone),
              time: localStamp(a.startAt, p.timezone).slice(11, 16),
              therapist:
                `${a.therapist.employee.firstName} ${a.therapist.employee.lastName}`.trim(),
              durationMin: a.spaService.durationMin,
            },
          },
          idempotencyKey: `spa-appointment:${a.id}:reminder`,
        });
        sent += 1;
      } catch (err) {
        ctx.services.logger.warn('spa reminder not sent', { err, appointmentId: a.id });
      }
    }
  }
  return { sent };
}

export interface SpaReminderData {
  tenantId: string;
  now?: string;
}

/** `spa-reminders` (one tenant). */
export const spaRemindersJob = defineJob<SpaReminderData>({
  name: 'spa-reminders',
  queue: SPA_QUEUE,
  options: { attempts: 3 },
  handler: (data, { services, tenantId }) =>
    sendSpaReminders(systemCtx(services, tenantId!), data.now ? new Date(data.now) : now()),
});

/**
 * Dispatcher every 15 minutes (BullMQ job scheduler): one `spa-reminders` job per tenant with an
 * upcoming appointment and the `spa` feature. The job id carries the quarter-hour.
 */
export async function dispatchSpaReminders(services: Services, at: Date = now()) {
  const tenants = await services.admin.appointment.groupBy({
    by: ['tenantId'],
    where: {
      status: { in: ['BOOKED', 'CONFIRMED'] },
      reminderSentAt: null,
      startAt: { gt: at, lte: new Date(at.getTime() + 72 * 3_600_000) },
    },
  });
  const slot = Math.floor(at.getTime() / 900_000);
  const enqueued: string[] = [];
  for (const { tenantId } of tenants) {
    if (!(await services.entitlements.has(tenantId, SPA_FEATURE))) continue;
    await runWithTenant(tenantId, () =>
      enqueueForTenant(
        queuesOf(services),
        spaRemindersJob,
        { now: at.toISOString() },
        { jobId: `spa-reminders__${tenantId}__${slot}` },
      ),
    );
    enqueued.push(tenantId);
  }
  return { enqueued };
}

export const spaRemindersDispatchJob = defineJob<{ now?: string }>({
  name: 'spa-reminders-dispatch',
  queue: SPA_QUEUE,
  tenantScoped: false,
  repeat: { pattern: '*/15 * * * *' },
  options: { attempts: 3 },
  handler: (data, { services }) =>
    dispatchSpaReminders(services, data?.now ? new Date(data.now) : now()),
});
