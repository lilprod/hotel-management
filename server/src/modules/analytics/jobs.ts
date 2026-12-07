/**
 * Scheduled report e-mailing (OP-104): a platform dispatcher (every 15 minutes, BullMQ job
 * scheduler, never node-cron) claims the due plans and enqueues one `report-send` job per plan and
 * run; the job builds the report, renders the chosen formats, stores them, e-mails them to the
 * recipients and writes the delivery history. A replayed job never sends twice (unique
 * schedule + run key) and a failure is recorded then retried by BullMQ.
 */
import { randomUUID } from 'node:crypto';
import { runWithTenant } from '@hm/database';
import { type ReportFormat } from '@hm/shared';
import type { Services } from '../../core/container.js';
import { defineJob, enqueueForTenant } from '../../jobs/context.js';
import { accessLevel } from '../../middleware/subscription-guard.js';
import { loadTenantMessaging } from '../notifications/branding-loader.js';
import { notificationDeps } from '../notifications/deps.js';
import { resolveProvider } from '../notifications/jobs.js';
import { parseDay } from '../property/common.js';
import { now, queuesOf, systemCtx } from '../reservations/context.js';
import { SCHEDULED_FEATURE, type Ctx } from './common.js';
import { renderReport } from './export.js';
import { labelsFor } from './labels.js';
import { buildReport } from './reports.js';
import { nextRun, periodOf, runKeyOf } from './scheduling.js';

export const ANALYTICS_QUEUE = 'analytics';

export interface ReportSendData {
  tenantId: string;
  scheduleId: string;
  /** Local day of the run (one delivery per schedule and run). */
  runKey: string;
}

export type SendOutcome = 'sent' | 'skipped' | 'duplicate' | 'inactive';

const lower = (f: 'CSV' | 'XLSX' | 'PDF') => f.toLowerCase() as ReportFormat;

/** Builds, stores and e-mails one run of a schedule. Records the delivery either way. */
export async function sendScheduledReport(
  ctx: Ctx,
  scheduleId: string,
  runKey: string,
): Promise<SendOutcome> {
  const schedule = await ctx.db.reportSchedule.findFirst({ where: { id: scheduleId } });
  if (!schedule || !schedule.isActive) return 'inactive';
  const done = await ctx.db.reportDelivery.findFirst({
    where: { scheduleId, runKey, status: { in: ['SENT', 'SKIPPED'] } },
  });
  if (done) return 'duplicate';

  const period = periodOf(schedule.frequency, runKey);
  const base = {
    tenantId: ctx.tenantId,
    scheduleId,
    runKey,
    reportKey: schedule.reportKey,
    periodFrom: parseDay(period.from),
    periodTo: parseDay(period.to),
    formats: schedule.formats,
  };
  const record = (data: {
    status: 'SENT' | 'FAILED' | 'SKIPPED';
    recipients?: { userId: string; email: string }[];
    fileIds?: string[];
    error?: string | null;
    sentAt?: Date | null;
  }) =>
    ctx.db.reportDelivery.upsert({
      where: { scheduleId_runKey: { scheduleId, runKey } },
      create: {
        ...base,
        status: data.status,
        recipients: data.recipients ?? [],
        fileIds: data.fileIds ?? [],
        error: data.error ?? null,
        sentAt: data.sentAt ?? null,
      },
      update: {
        status: data.status,
        recipients: data.recipients ?? [],
        fileIds: data.fileIds ?? [],
        error: data.error ?? null,
        sentAt: data.sentAt ?? null,
      },
    });

  // The plan was entitled when created; a downgrade stops the sends (recorded, not silent).
  if (!(await ctx.services.entitlements.has(ctx.tenantId, SCHEDULED_FEATURE))) {
    await record({ status: 'SKIPPED', error: 'FEATURE_NOT_IN_PLAN' });
    return 'skipped';
  }
  try {
    const users = await ctx.db.user.findMany({
      where: { id: { in: schedule.recipientUserIds }, status: 'ACTIVE', deletedAt: null },
      select: { id: true, email: true },
    });
    const to = users.flatMap((u) => (u.email ? [{ userId: u.id, email: u.email }] : []));
    if (!to.length) {
      await record({ status: 'SKIPPED', error: 'NO_RECIPIENT' });
      return 'skipped';
    }
    const report = await buildReport(ctx, schedule.reportKey, {
      ...(schedule.propertyId ? { propertyId: schedule.propertyId } : {}),
      from: period.from,
      to: period.to,
      locale: schedule.locale,
    });
    const files = [];
    for (const f of schedule.formats) files.push(await renderReport(ctx, report, lower(f)));

    const { storage } = notificationDeps(ctx.services);
    const fileIds: string[] = [];
    for (const f of files) {
      const stored = await storage.put({
        key: `documents/report/${randomUUID()}-${f.fileName}`,
        body: f.body,
        contentType: f.contentType,
        fileName: f.fileName,
      });
      const row = await ctx.db.file.create({
        data: {
          tenantId: ctx.tenantId,
          key: stored.key,
          originalName: f.fileName,
          mime: f.contentType.split(';')[0]!,
          size: BigInt(stored.size),
          isSensitive: true,
          scanStatus: 'CLEAN',
          createdBy: schedule.createdBy,
        },
      });
      fileIds.push(row.id);
    }

    const tm = await loadTenantMessaging(ctx.services, ctx.tenantId);
    const L = labelsFor(schedule.locale);
    const provider = await resolveProvider(ctx.services, ctx.tenantId, 'email');
    const subject = `${L('scheduledSubject')} - ${report.title} (${report.subtitle})`;
    const text = `${L('scheduledBody')}\n\n${report.title}\n${report.subtitle}\n`;
    for (const r of to) {
      const res = await provider.send({
        to: r.email,
        subject,
        text,
        html: `<p>${L('scheduledBody')}</p><p><strong>${esc(report.title)}</strong><br/>${esc(report.subtitle)}</p>`,
        ...(tm.senderName ? { fromName: tm.senderName } : {}),
        ...(tm.replyTo ? { replyTo: tm.replyTo } : {}),
        attachments: files.map((f) => ({
          filename: f.fileName,
          content: f.body,
          contentType: f.contentType.split(';')[0]!,
        })),
      });
      if (!res.accepted) throw new Error(`${provider.name} rejected the message to ${r.email}`);
    }
    await record({ status: 'SENT', recipients: to, fileIds, sentAt: now() });
    await ctx.db.reportSchedule.update({ where: { id: scheduleId }, data: { lastRunAt: now() } });
    return 'sent';
  } catch (err) {
    await record({ status: 'FAILED', error: (err as Error).message.slice(0, 500) });
    ctx.services.logger.warn('scheduled report failed', {
      scheduleId,
      err: (err as Error).message,
    });
    throw err;
  }
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** `report-send` (one tenant, one plan, one run). */
export const reportSendJob = defineJob<ReportSendData>({
  name: 'report-send',
  queue: ANALYTICS_QUEUE,
  options: { attempts: 3, backoff: { type: 'exponential', delay: 5_000 } },
  handler: (data, { services, tenantId }) =>
    sendScheduledReport(systemCtx(services, tenantId!), data.scheduleId, data.runKey),
});

/**
 * Dispatcher (platform job, every 15 minutes): claims every plan that is due (compare-and-set of
 * `next_run_at`, so two dispatchers never enqueue the same run), moves it to its next run, and
 * enqueues one `report-send` job per plan and run. Tenants whose subscription is not fully active
 * (read-only, cancelled) or whose plan lost `reports.scheduled` are skipped.
 */
export async function dispatchScheduledReports(services: Services, at: Date = now()) {
  const due = await services.admin.reportSchedule.findMany({
    where: { isActive: true, nextRunAt: { lte: at } },
    select: {
      id: true,
      tenantId: true,
      frequency: true,
      weekday: true,
      monthDay: true,
      sendTime: true,
      timezone: true,
      nextRunAt: true,
    },
    orderBy: { nextRunAt: 'asc' },
    take: 500,
  });
  const enqueued: string[] = [];
  const level = new Map<string, boolean>();
  for (const s of due) {
    let ok = level.get(s.tenantId);
    if (ok === undefined) {
      const [status, tenant] = await Promise.all([
        services.tenants.subscriptionStatus(s.tenantId),
        services.admin.tenant.findUnique({ where: { id: s.tenantId }, select: { status: true } }),
      ]);
      ok =
        accessLevel(status, tenant?.status ?? 'SUSPENDED') === 'full' &&
        (await services.entitlements.has(s.tenantId, SCHEDULED_FEATURE));
      level.set(s.tenantId, ok);
    }
    const runKey = runKeyOf(s.nextRunAt!, s.timezone);
    const claimed = await services.admin.reportSchedule.updateMany({
      where: { id: s.id, nextRunAt: s.nextRunAt },
      data: { nextRunAt: nextRun({ ...s, frequency: s.frequency }, at) },
    });
    if (!claimed.count || !ok) continue;
    await runWithTenant(s.tenantId, () =>
      enqueueForTenant(
        queuesOf(services),
        reportSendJob,
        { scheduleId: s.id, runKey },
        { jobId: `report-send__${s.id}__${runKey}` },
      ),
    );
    enqueued.push(s.id);
  }
  return { due: due.length, enqueued };
}

export const reportDispatchJob = defineJob<{ now?: string }>({
  name: 'report-dispatch',
  queue: ANALYTICS_QUEUE,
  tenantScoped: false,
  repeat: { pattern: '*/15 * * * *' },
  options: { attempts: 3 },
  handler: (data, { services }) =>
    dispatchScheduledReports(services, data?.now ? new Date(data.now) : now()),
});
