/**
 * Scheduled reports (OP-104, `reports.scheduled`, Premium): CRUD of the plans, history of the
 * sends and signed download of their attachments. The recipients are staff users of the tenant who
 * must themselves be allowed to read the report (a plan never widens access to the data).
 */
import type { z } from 'zod';
import { reportDefinition } from '@hm/shared';
import { PermissionService } from '../../core/permissions.js';
import { notificationDeps } from '../notifications/deps.js';
import { conflict, invalid, must, num } from '../property/common.js';
import {
  assertReportAccess,
  requireFeatureIn,
  SCHEDULED_FEATURE,
  scopedProperties,
  type Ctx,
} from './common.js';
import { nextRun } from './scheduling.js';
import type { scheduleBody, scheduleUpdate } from './schemas.js';

type Body = z.infer<typeof scheduleBody>;
type Update = z.infer<typeof scheduleUpdate>;

type Row = {
  id: string;
  name: string;
  reportKey: string;
  propertyId: string | null;
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  weekday: number | null;
  monthDay: number | null;
  sendTime: string;
  timezone: string;
  formats: ('CSV' | 'XLSX' | 'PDF')[];
  locale: string;
  recipientUserIds: string[];
  isActive: boolean;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  createdAt: Date;
};

const view = (s: Row) => ({
  id: s.id,
  name: s.name,
  reportKey: s.reportKey,
  propertyId: s.propertyId,
  frequency: s.frequency,
  weekday: s.weekday,
  monthDay: s.monthDay,
  sendTime: s.sendTime,
  timezone: s.timezone,
  formats: s.formats.map((f) => f.toLowerCase()),
  locale: s.locale,
  recipientUserIds: s.recipientUserIds,
  isActive: s.isActive,
  nextRunAt: s.nextRunAt?.toISOString() ?? null,
  lastRunAt: s.lastRunAt?.toISOString() ?? null,
  createdAt: s.createdAt.toISOString(),
});

/** Every recipient is an active user of the tenant allowed to read the report. */
async function checkRecipients(ctx: Ctx, reportKey: string, userIds: readonly string[]) {
  const def = reportDefinition(reportKey)!;
  const unique = [...new Set(userIds)];
  const users = await ctx.db.user.findMany({
    where: { id: { in: unique }, status: 'ACTIVE', deletedAt: null },
    select: { id: true, email: true },
  });
  if (users.length !== unique.length)
    throw invalid('recipientUserIds', 'Unknown or inactive recipient', 'RECIPIENT_UNKNOWN');
  for (const u of users) {
    if (!u.email)
      throw invalid('recipientUserIds', 'A recipient has no e-mail', 'RECIPIENT_NO_EMAIL');
    const grants = await ctx.services.permissions.fetch(ctx.tenantId, u.id);
    if (!grants || !PermissionService.allows(grants, def.permission))
      throw invalid(
        'recipientUserIds',
        `A recipient is not allowed to read this report (${def.permission})`,
        'RECIPIENT_NOT_ALLOWED',
      );
  }
  return unique;
}

export async function listSchedules(ctx: Ctx) {
  await requireFeatureIn(ctx, SCHEDULED_FEATURE);
  const rows = await ctx.db.reportSchedule.findMany({ orderBy: [{ createdAt: 'desc' }] });
  return rows.map(view);
}

export async function recipients(ctx: Ctx) {
  const users = await ctx.db.user.findMany({
    where: { status: 'ACTIVE', deletedAt: null, email: { not: '' } },
    select: { id: true, name: true, email: true },
    orderBy: { name: 'asc' },
  });
  return users;
}

export async function createSchedule(ctx: Ctx, input: Body) {
  await requireFeatureIn(ctx, SCHEDULED_FEATURE);
  await assertReportAccess(ctx, input.reportKey);
  const [property] = await scopedProperties(ctx, input.propertyId);
  if (!property) throw invalid('propertyId', 'Unknown property', 'NOT_FOUND');
  const recipientUserIds = await checkRecipients(ctx, input.reportKey, input.recipientUserIds);
  const rule = {
    frequency: input.frequency,
    weekday: input.weekday,
    monthDay: input.monthDay,
    sendTime: input.sendTime,
    timezone: property.timezone,
  };
  const row = await ctx.db.reportSchedule.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: property.id,
      reportKey: input.reportKey,
      name: input.name,
      frequency: input.frequency,
      weekday: input.frequency === 'WEEKLY' ? (input.weekday ?? null) : null,
      monthDay: input.frequency === 'MONTHLY' ? (input.monthDay ?? null) : null,
      sendTime: input.sendTime,
      timezone: property.timezone,
      formats: input.formats.map((f) => f.toUpperCase() as 'CSV' | 'XLSX' | 'PDF'),
      locale: input.locale,
      recipientUserIds,
      isActive: input.isActive,
      nextRunAt: input.isActive ? nextRun(rule, new Date()) : null,
      createdBy: ctx.actorId,
    },
  });
  await ctx.audit({
    action: 'analytics.schedule.create',
    entity: 'report_schedule',
    entityId: row.id,
    after: {
      reportKey: row.reportKey,
      frequency: row.frequency,
      recipients: recipientUserIds.length,
    },
  });
  return view(row);
}

export async function updateSchedule(ctx: Ctx, id: string, input: Update) {
  await requireFeatureIn(ctx, SCHEDULED_FEATURE);
  const cur = must(await ctx.db.reportSchedule.findFirst({ where: { id } }), 'Report schedule');
  const next = {
    reportKey: input.reportKey ?? cur.reportKey,
    propertyId: input.propertyId ?? cur.propertyId,
    frequency: input.frequency ?? cur.frequency,
    weekday: input.weekday ?? cur.weekday,
    monthDay: input.monthDay ?? cur.monthDay,
    sendTime: input.sendTime ?? cur.sendTime,
    isActive: input.isActive ?? cur.isActive,
    recipients: input.recipientUserIds ?? cur.recipientUserIds,
  };
  await assertReportAccess(ctx, next.reportKey);
  if (next.frequency === 'WEEKLY' && next.weekday == null)
    throw invalid('weekday', 'weekday is required', 'required');
  if (next.frequency === 'MONTHLY' && next.monthDay == null)
    throw invalid('monthDay', 'monthDay is required', 'required');
  const [property] = await scopedProperties(ctx, next.propertyId ?? undefined);
  if (!property) throw invalid('propertyId', 'Unknown property', 'NOT_FOUND');
  const recipientUserIds = await checkRecipients(ctx, next.reportKey, next.recipients);
  const row = await ctx.db.reportSchedule.update({
    where: { id },
    data: {
      ...(input.name ? { name: input.name } : {}),
      reportKey: next.reportKey,
      propertyId: property.id,
      frequency: next.frequency,
      weekday: next.frequency === 'WEEKLY' ? next.weekday : null,
      monthDay: next.frequency === 'MONTHLY' ? next.monthDay : null,
      sendTime: next.sendTime,
      timezone: property.timezone,
      ...(input.formats
        ? { formats: input.formats.map((f) => f.toUpperCase() as 'CSV' | 'XLSX' | 'PDF') }
        : {}),
      ...(input.locale ? { locale: input.locale } : {}),
      recipientUserIds,
      isActive: next.isActive,
      nextRunAt: next.isActive
        ? nextRun(
            {
              frequency: next.frequency,
              weekday: next.weekday,
              monthDay: next.monthDay,
              sendTime: next.sendTime,
              timezone: property.timezone,
            },
            new Date(),
          )
        : null,
    },
  });
  await ctx.audit({
    action: 'analytics.schedule.update',
    entity: 'report_schedule',
    entityId: id,
    before: { frequency: cur.frequency, isActive: cur.isActive },
    after: { frequency: row.frequency, isActive: row.isActive },
  });
  return view(row);
}

export async function deleteSchedule(ctx: Ctx, id: string) {
  await requireFeatureIn(ctx, SCHEDULED_FEATURE);
  const cur = must(await ctx.db.reportSchedule.findFirst({ where: { id } }), 'Report schedule');
  // The history of the sends is kept (it is audit material): a plan with sends is only deactivated.
  const sent = await ctx.db.reportDelivery.count({ where: { scheduleId: id } });
  if (sent > 0) {
    if (!cur.isActive) return { deleted: false, deactivated: true };
    await ctx.db.reportSchedule.update({
      where: { id },
      data: { isActive: false, nextRunAt: null },
    });
    await ctx.audit({
      action: 'analytics.schedule.deactivate',
      entity: 'report_schedule',
      entityId: id,
    });
    return { deleted: false, deactivated: true };
  }
  await ctx.db.reportSchedule.delete({ where: { id } });
  await ctx.audit({ action: 'analytics.schedule.delete', entity: 'report_schedule', entityId: id });
  return { deleted: true, deactivated: false };
}

export async function listDeliveries(
  ctx: Ctx,
  q: { scheduleId?: string | undefined; limit: number },
) {
  await requireFeatureIn(ctx, SCHEDULED_FEATURE);
  const rows = await ctx.db.reportDelivery.findMany({
    where: q.scheduleId ? { scheduleId: q.scheduleId } : {},
    include: { schedule: { select: { name: true, propertyId: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit,
  });
  return rows.map((d) => ({
    id: d.id,
    scheduleId: d.scheduleId,
    scheduleName: d.schedule.name,
    reportKey: d.reportKey,
    runKey: d.runKey,
    periodFrom: d.periodFrom?.toISOString().slice(0, 10) ?? null,
    periodTo: d.periodTo?.toISOString().slice(0, 10) ?? null,
    status: d.status,
    formats: d.formats.map((f) => f.toLowerCase()),
    recipients: d.recipients as { userId: string; email: string }[],
    fileIds: d.fileIds,
    error: d.error,
    sentAt: d.sentAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
  }));
}

/** Short-lived signed URL of an attachment of a delivery (checked against the delivery). */
export async function deliveryFileUrl(ctx: Ctx, id: string, fileId: string) {
  await requireFeatureIn(ctx, SCHEDULED_FEATURE);
  const d = must(await ctx.db.reportDelivery.findFirst({ where: { id } }), 'Delivery');
  if (!d.fileIds.includes(fileId)) throw conflict('The file does not belong to this delivery');
  const file = must(await ctx.db.file.findFirst({ where: { id: fileId } }), 'File');
  const url = await notificationDeps(ctx.services).storage.signedUrl(file.key, 300);
  return { url, name: file.originalName, mime: file.mime, size: num(file.size) };
}
