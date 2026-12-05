import { REPORT_FORMATS } from '@hm/shared';
import { createModuleRouter } from '../../core/router.js';
import { can, canAny, requireFeature } from '../../http/helpers.js';
import { propertyFromRequest } from '../property/common.js';
import { withRCtx } from '../reservations/context.js';
import { dashboard } from './dashboard.js';
import { departments } from './departments.js';
import { renderReport } from './export.js';
import { forecast } from './forecast.js';
import { availableReports, buildReport } from './reports.js';
import {
  createSchedule,
  deleteSchedule,
  deliveryFileUrl,
  listDeliveries,
  listSchedules,
  recipients,
  updateSchedule,
} from './schedules.js';
import {
  dashboardQuery,
  deliveriesQuery,
  exportQuery,
  fileParams,
  forecastQuery,
  idParams,
  periodQuery,
  reportKeyParams,
  reportQuery,
  scheduleBody,
  scheduleUpdate,
} from './schemas.js';
import { staff } from './staff.js';
import { ADVANCED_FEATURE, SCHEDULED_FEATURE, scopedProperties } from './common.js';
import { periodsOf } from './kpi.js';

const tags = ['analytics'];
const scope = { property: propertyFromRequest };
const base = can('analytics.read', scope);
const advanced = [can('analytics.advanced', scope), requireFeature(ADVANCED_FEATURE)];
const anyAnalytics = canAny(['analytics.read', 'analytics.advanced', 'analytics.staff'], scope);
const scheduled = [can('reports.schedule', scope), requireFeature(SCHEDULED_FEATURE)];

export const analyticsRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/dashboard',
    tags,
    summary: 'Real-time dashboard: occupancy, movements, revenue, TO / ADR / RevPAR vs N-1',
    middleware: [base],
    request: { query: dashboardQuery },
    handler: (req) => withRCtx(req, (ctx) => dashboard(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/departments',
    tags,
    summary: 'KPI per department (only the modules of the plan)',
    middleware: [...advanced],
    request: { query: periodQuery },
    handler: (req) => withRCtx(req, (ctx) => departments(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/forecast',
    tags,
    summary: 'Occupancy and revenue forecast over 30 / 60 / 90 days',
    middleware: [...advanced],
    request: { query: forecastQuery },
    handler: (req) => withRCtx(req, (ctx) => forecast(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/staff',
    tags,
    summary: 'Staff performance (restricted: analytics.staff)',
    middleware: [can('analytics.staff', scope), requireFeature(ADVANCED_FEATURE)],
    request: { query: periodQuery },
    handler: (req) => withRCtx(req, (ctx) => staff(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/reports',
    tags,
    summary: 'Report catalogue with what the caller can open (permission and plan)',
    middleware: [anyAnalytics],
    handler: (req) => withRCtx(req, (ctx) => availableReports(ctx)),
  })
  .route({
    method: 'get',
    path: '/reports/:key',
    tags,
    summary: 'One report as tables (screen preview)',
    middleware: [anyAnalytics],
    request: { params: reportKeyParams, query: reportQuery },
    handler: (req) =>
      withRCtx(req, async (ctx) => {
        const q = req.valid.query;
        const { to, from } = await period(ctx, q);
        return buildReport(ctx, req.valid.params.key, { ...q, from, to });
      }),
  })
  .route({
    method: 'get',
    path: '/reports/:key/export',
    tags,
    summary: `Export a report (${REPORT_FORMATS.join(', ')}); allowed on a suspended subscription`,
    middleware: [can('reports.export', scope), anyAnalytics],
    request: { params: reportKeyParams, query: exportQuery },
    responses: { 200: { description: 'text/csv, .xlsx or application/pdf' } },
    handler: (req, res) =>
      withRCtx(req, async (ctx) => {
        const q = req.valid.query;
        const { to, from } = await period(ctx, q);
        const report = await buildReport(ctx, req.valid.params.key, { ...q, from, to });
        const out = await renderReport(ctx, report, q.format);
        await ctx.audit({
          action: 'analytics.export',
          entity: 'report',
          after: { report: report.key, format: q.format, from: report.from, to: report.to },
        });
        res
          .status(200)
          .type(out.contentType)
          .setHeader('Content-Disposition', `attachment; filename="${out.fileName}"`)
          .send(out.body);
      }),
  })
  // ── scheduled sends (Premium) ──
  .route({
    method: 'get',
    path: '/schedules',
    tags,
    summary: 'Scheduled reports',
    middleware: [...scheduled],
    handler: (req) => withRCtx(req, (ctx) => listSchedules(ctx)),
  })
  .route({
    method: 'get',
    path: '/schedules/recipients',
    tags,
    summary: 'Staff users that can receive a scheduled report',
    middleware: [...scheduled],
    handler: (req) => withRCtx(req, (ctx) => recipients(ctx)),
  })
  .route({
    method: 'post',
    path: '/schedules',
    tags,
    summary: 'Plan a report (daily, weekly or monthly) e-mailed to staff users',
    middleware: [...scheduled],
    request: { body: scheduleBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createSchedule(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/schedules/:id',
    tags,
    summary: 'Edit or pause a scheduled report',
    middleware: [...scheduled],
    request: { params: idParams, body: scheduleUpdate },
    handler: (req) =>
      withRCtx(req, (ctx) => updateSchedule(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/schedules/:id',
    tags,
    summary: 'Delete a scheduled report (deactivated when it already has sends)',
    middleware: [...scheduled],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => deleteSchedule(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/deliveries',
    tags,
    summary: 'History of the scheduled sends',
    middleware: [...scheduled],
    request: { query: deliveriesQuery },
    handler: (req) => withRCtx(req, (ctx) => listDeliveries(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/deliveries/:id/files/:fileId',
    tags,
    summary: 'Signed URL of an attachment of a send',
    middleware: [...scheduled],
    request: { params: fileParams },
    handler: (req) =>
      withRCtx(req, (ctx) => deliveryFileUrl(ctx, req.valid.params.id, req.valid.params.fileId)),
  });

/** Period of a report request: given, else the month to date of the property. */
async function period(
  ctx: Parameters<typeof scopedProperties>[0],
  q: { propertyId?: string | undefined; from?: string | undefined; to?: string | undefined },
) {
  if (q.from && q.to) return { from: q.from, to: q.to };
  const [p] = await scopedProperties(ctx, q.propertyId);
  const mtd = periodsOf(p?.businessDate ?? new Date().toISOString().slice(0, 10)).mtd;
  return { from: q.from ?? mtd.from, to: q.to ?? mtd.to };
}
