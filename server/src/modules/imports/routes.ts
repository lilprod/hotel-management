import { createModuleRouter } from '../../core/router.js';
import { can, requireFeature } from '../../http/helpers.js';
import { upload } from '../../lib/upload.js';
import { invalid } from '../property/common.js';
import { withRCtx } from '../reservations/context.js';
import {
  createJobBody,
  idParams,
  jobsQuery,
  localeQuery,
  mappingModelBody,
  mappingModelParams,
  mappingModelQuery,
  previewBody,
  rowsQuery,
  runBody,
  runsQuery,
  templateParams,
  templateQuery,
} from './schemas.js';
import * as svc from './service.js';
import { buildTemplate } from './templates.js';
import { importSettings } from './settings.js';

/** The plan feature of each entity is checked by the service (an import follows the plan of its module). */
const base = requireFeature('lodging.core');
const read = can('imports.read');
const run = can('imports.run');
const fileUpload = upload({
  mimeTypes: svc.IMPORT_MIME_TYPES,
  maxBytes: importSettings.maxFileBytes.default,
});

/** Import assistant (EX-20) on the staff surface `/api/v1/t/imports`. */
export const importsRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/catalogue',
    summary: 'Importable types with their fields, plan availability and limits',
    middleware: [base, read],
    request: { query: localeQuery },
    handler: (req) => withRCtx(req, (ctx) => svc.catalogue(ctx, req.valid.query.locale)),
  })
  .route({
    method: 'get',
    path: '/templates/:entity',
    summary: 'Downloadable CSV or XLSX template (headers + one Togolese example row)',
    middleware: [base, read],
    request: { params: templateParams, query: templateQuery },
    handler: async (req, res) => {
      const t = await buildTemplate(
        req.valid.params.entity,
        req.valid.query.format,
        req.valid.query.locale,
      );
      res
        .status(200)
        .type(t.contentType)
        .setHeader('Content-Disposition', `attachment; filename="${t.fileName}"`)
        .send(t.body);
    },
  })
  .route({
    method: 'get',
    path: '/models',
    summary: 'Saved column mapping models of the tenant',
    middleware: [base, read],
    request: { query: mappingModelQuery },
    handler: (req) => withRCtx(req, (ctx) => svc.listModels(ctx, req.valid.query)),
  })
  .route({
    method: 'put',
    path: '/models',
    summary: 'Saves (or replaces) a column mapping model',
    middleware: [base, run],
    request: { body: mappingModelBody },
    handler: (req) => withRCtx(req, (ctx) => svc.saveModel(ctx, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/models/:id',
    summary: 'Deletes a column mapping model',
    middleware: [base, run],
    request: { params: mappingModelParams },
    handler: (req) => withRCtx(req, (ctx) => svc.deleteModel(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/runs',
    summary: 'Immutable history of the imports (real and simulated)',
    middleware: [base, read],
    request: { query: runsQuery },
    handler: (req) => withRCtx(req, (ctx) => svc.listRuns(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/runs/:id',
    summary: 'Report of one run (counters and located errors)',
    middleware: [base, read],
    request: { params: idParams, query: localeQuery },
    handler: (req) =>
      withRCtx(req, (ctx) => svc.getRun(ctx, req.valid.params.id, req.valid.query.locale)),
  })
  .route({
    method: 'get',
    path: '/jobs',
    summary: 'Import jobs of the tenant, newest first',
    middleware: [base, read],
    request: { query: jobsQuery },
    handler: (req) => withRCtx(req, (ctx) => svc.listJobs(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/jobs',
    summary: 'Upload a CSV or XLSX file for a type (multipart: file, entity, propertyId)',
    middleware: [base, run, fileUpload],
    request: { body: createJobBody },
    status: 201,
    handler: (req) => {
      const file = req.file;
      if (!file) throw invalid('file', 'A file is required', 'required');
      return withRCtx(req, (ctx) => svc.createJob(ctx, req.valid.body, file));
    },
  })
  .route({
    method: 'get',
    path: '/jobs/:id',
    summary: 'One import job (state, mapping, counters)',
    middleware: [base, read],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => svc.getJob(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/jobs/:id/rows',
    summary: 'Rows of a job with their errors and warnings (filter by status, paged)',
    middleware: [base, read],
    request: { params: idParams, query: rowsQuery },
    handler: (req) =>
      withRCtx(req, (ctx) => svc.listRows(ctx, req.valid.params.id, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/jobs/:id/preview',
    summary: 'Saves the column mapping and validates every row (nothing is written)',
    middleware: [base, run],
    request: { params: idParams, body: previewBody },
    handler: (req) =>
      withRCtx(req, (ctx) => svc.preview(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/jobs/:id/run',
    summary: 'Runs the import (dryRun: simulation only) as a background job with progress',
    middleware: [base, run],
    request: { params: idParams, body: runBody },
    handler: (req) => withRCtx(req, (ctx) => svc.start(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/jobs/:id/resume',
    summary: 'Resumes an import that stopped: finished rows are not replayed',
    middleware: [base, run],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => svc.resume(ctx, req.valid.params.id)),
  })
  .route({
    method: 'post',
    path: '/jobs/:id/cancel',
    summary: 'Cancels an import; a running real import stops at the end of its current batch',
    middleware: [base, run],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => svc.cancel(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/jobs/:id/errors.csv',
    summary: 'CSV of the rows in error (original columns + reasons) to correct and re-import',
    middleware: [base, read],
    request: { params: idParams, query: localeQuery },
    handler: (req, res) =>
      withRCtx(req, async (ctx) => {
        const out = await svc.errorRowsCsv(ctx, req.valid.params.id, req.valid.query.locale);
        res
          .status(200)
          .type('text/csv; charset=utf-8')
          .setHeader('Content-Disposition', `attachment; filename="${out.fileName}"`)
          .send(out.body);
      }),
  });
