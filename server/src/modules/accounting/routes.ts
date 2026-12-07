import { createModuleRouter } from '../../core/router.js';
import { can, canAny, requireFeature } from '../../http/helpers.js';
import { buildReport } from '../analytics/reports.js';
import { propertyFromRequest } from '../property/common.js';
import { withRCtx } from '../reservations/context.js';
import {
  createAccount,
  deleteMapping,
  initDefaults,
  listAccounts,
  listMappings,
  updateAccount,
  upsertMapping,
} from './chart.js';
import { checkClosing, closePeriod, listClosings, reopenPeriod } from './closings.js';
import { EXPORT_FEATURE, loadProperty, monthRange, periodEntries } from './common.js';
import { previewEntries } from './entries.js';
import { createExport, downloadExport, listExports, previewExport } from './exports.js';
import * as s from './schemas.js';

const tags = ['Accounting'];
const scope = { property: propertyFromRequest };
const read = can('accounting.read', scope);
const configure = canAny(['accounting.configure', 'accounting.manage'], scope);
const exporting = [can('accounting.export', scope), requireFeature(EXPORT_FEATURE)];

export const accountingRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/accounts',
    tags,
    summary: 'Chart of accounts (SYSCOHADA) of the tenant',
    middleware: [read],
    handler: (req) => withRCtx(req, (ctx) => listAccounts(ctx)),
  })
  .route({
    method: 'post',
    path: '/accounts',
    tags,
    summary: 'Add an account to the chart',
    middleware: [configure],
    request: { body: s.accountBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createAccount(ctx, req.valid.body)),
  })
  .route({
    method: 'patch',
    path: '/accounts/:id',
    tags,
    summary: 'Rename, (de)activate an account or set its treasury journal',
    middleware: [configure],
    request: { params: s.idParams, body: s.accountPatch },
    handler: (req) =>
      withRCtx(req, (ctx) => updateAccount(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/accounts/defaults',
    tags,
    summary:
      'Create the missing accounts of the default SYSCOHADA hotel chart and default mappings',
    middleware: [configure],
    handler: (req) => withRCtx(req, (ctx) => initDefaults(ctx)),
  })
  .route({
    method: 'get',
    path: '/mappings',
    tags,
    summary: 'Mappings with the expected keys; `month` flags those missing for its entries',
    middleware: [read],
    request: { query: s.mappingsQuery },
    handler: (req) => withRCtx(req, (ctx) => listMappings(ctx, req.valid.query)),
  })
  .route({
    method: 'put',
    path: '/mappings',
    tags,
    summary: 'Set a mapping (tenant level, or a property override)',
    middleware: [configure],
    request: { body: s.mappingBody },
    handler: (req) => withRCtx(req, (ctx) => upsertMapping(ctx, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/mappings',
    tags,
    summary: 'Remove a mapping',
    middleware: [configure],
    request: { body: s.mappingDelete },
    handler: (req) => withRCtx(req, (ctx) => deleteMapping(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/entries',
    tags,
    summary: 'Journal entries of a month, trial balance and balance check',
    middleware: [read],
    request: { query: s.entriesQuery },
    handler: (req) => withRCtx(req, (ctx) => previewEntries(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/tax-statement',
    tags,
    summary:
      'Monthly VAT and tourist tax statement (EX-52): taxes report and tax accounts of the entries',
    middleware: [read, can('analytics.read', scope)],
    request: { query: s.monthQuery },
    handler: (req) =>
      withRCtx(req, async (ctx) => {
        const { propertyId, month } = req.valid.query;
        const r = monthRange(month);
        const prop = await loadProperty(ctx, propertyId);
        const [report, pe] = await Promise.all([
          buildReport(ctx, 'taxes', { propertyId, from: r.from, to: r.to }),
          periodEntries(ctx, prop, month),
        ]);
        const accounts = new Set(Object.values(pe.params.mappings.tax).map((a) => a.code));
        const ledger = new Map<string, number>();
        for (const e of pe.result.entries)
          for (const l of e.lines)
            if (accounts.has(l.account))
              ledger.set(l.account, (ledger.get(l.account) ?? 0) + Number(l.credit - l.debit));
        return {
          month,
          report,
          ledger: [...ledger]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([account, amount]) => ({ account, amount })),
        };
      }),
  })
  // ── exports (EX-50, Medium+) ──
  .route({
    method: 'get',
    path: '/exports',
    tags,
    summary: 'History of the journal exports',
    middleware: [read, requireFeature(EXPORT_FEATURE)],
    request: { query: s.exportsQuery },
    handler: (req) => withRCtx(req, (ctx) => listExports(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/exports',
    tags,
    summary: 'Export the journals of a month (CSV / Excel, profile Generic, Sage 100 or Odoo)',
    middleware: [...exporting],
    request: { body: s.exportBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => createExport(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/exports/:id/download',
    tags,
    summary: 'Signed URL (5 min) of an export file',
    middleware: [...exporting],
    request: { params: s.idParams },
    handler: (req) => withRCtx(req, (ctx) => downloadExport(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/exports/:id/preview',
    tags,
    summary: 'Table preview of an export file and hash check',
    middleware: [read, requireFeature(EXPORT_FEATURE)],
    request: { params: s.idParams, query: s.previewQuery },
    handler: (req) =>
      withRCtx(req, (ctx) => previewExport(ctx, req.valid.params.id, req.valid.query.limit)),
  })
  // ── monthly closing (EX-55, every plan) ──
  .route({
    method: 'get',
    path: '/closings',
    tags,
    summary: 'Months with their closing state and history',
    middleware: [read],
    request: { query: s.propertyQuery },
    handler: (req) => withRCtx(req, (ctx) => listClosings(ctx, req.valid.query.propertyId)),
  })
  .route({
    method: 'get',
    path: '/closings/check',
    tags,
    summary: 'Closing controls of a month (dry run)',
    middleware: [read],
    request: { query: s.monthQuery },
    handler: (req) =>
      withRCtx(req, (ctx) => checkClosing(ctx, req.valid.query.propertyId, req.valid.query.month)),
  })
  .route({
    method: 'post',
    path: '/closings',
    tags,
    summary: 'Close (lock) a month after the controls',
    middleware: [can('accounting.close', scope)],
    request: { body: s.closeBody },
    status: 201,
    handler: (req) =>
      withRCtx(req, (ctx) => closePeriod(ctx, req.valid.body.propertyId, req.valid.body.month)),
  })
  .route({
    method: 'post',
    path: '/closings/reopen',
    tags,
    summary: 'Reopen a closed month (sensitive, motive required, audited)',
    middleware: [can('accounting.reopen', scope)],
    request: { body: s.reopenBody },
    status: 201,
    handler: (req) =>
      withRCtx(req, (ctx) =>
        reopenPeriod(ctx, req.valid.body.propertyId, req.valid.body.month, req.valid.body.reason),
      ),
  });
