/**
 * Import assistant (EX-20): wizard state machine around the engine (runner.ts).
 *
 *   PENDING ──preview──▶ VALIDATING ──▶ READY ──run──▶ RUNNING ──▶ COMPLETED
 *      ▲                                  │  └─simulate─▶ VALIDATING ──▶ READY
 *      └────────── new mapping ───────────┘
 *   PENDING / READY / RUNNING (stopped) ──cancel──▶ CANCELLED
 *
 * A finished job (COMPLETED / CANCELLED) is frozen by the database; every run (real or simulated)
 * leaves an immutable `import_runs` line with its counters and report (no cell values).
 */
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, requireTenantId } from '@hm/database';
import { AppError } from '../../lib/errors.js';
import { PermissionService } from '../../core/permissions.js';
import { enqueueForTenant } from '../../jobs/context.js';
import { assertPropertyAccess, invalid, must } from '../property/common.js';
import { queuesOf, type RCtx } from '../reservations/context.js';
import { notificationDeps } from '../notifications/deps.js';
import {
  cleanMapping,
  ENTITIES,
  entityDef,
  headerIndex,
  isEntity,
  missingRequired,
  suggestMapping,
  type ImportEntity,
  type Mapping,
} from './fields.js';
import { importRunJob } from './jobs.js';
import { fieldLabel, renderIssue, type Locale } from './messages.js';
import { parseImportFile, type ParsedFile } from './parse.js';
import { buildReport, cancelKey, finalTotals, type Phase, type Totals } from './runner.js';
import { importSettings } from './settings.js';
import { neutralise, toCsv } from './templates.js';
import { runOptionsSchema, type Issue, type RunOptions } from './types.js';

export const IMPORT_MIME_TYPES = [
  'text/csv',
  'text/plain',
  'application/csv',
  'application/vnd.ms-excel',
  'application/octet-stream',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
] as const;

type Db = RCtx['db'];
type JobRow = NonNullable<Awaited<ReturnType<Db['importJob']['findFirst']>>>;

const ACTIVE = ['VALIDATING', 'RUNNING'] as const;

const bad = (path: string, message: string, code: string) => invalid(path, message, code);
const conflictOf = (detail: string, reason: string) =>
  new AppError('CONFLICT', undefined, { detail, meta: { reason } });

// ───────────────────────────── helpers ─────────────────────────────

const tenantSetting = <T>(ctx: RCtx, def: { key: string; default: T }) =>
  ctx.services.settings.get(def as never, { tenantId: ctx.tenantId }) as Promise<T>;

async function requireEntityFeature(ctx: RCtx, entity: ImportEntity): Promise<void> {
  const feature = entityDef(entity).feature;
  if (feature && !(await ctx.services.entitlements.has(ctx.tenantId, feature)))
    throw new AppError('FEATURE_NOT_IN_PLAN', undefined, {
      detail: `Feature ${feature} is not included in your subscription`,
      meta: { feature },
    });
}

/** Import rights are checked on the route; this one guards the entity (plan feature) and the property scope. */
async function loadJob(ctx: RCtx, id: string): Promise<JobRow> {
  const job = must(await ctx.db.importJob.findFirst({ where: { id } }), 'Import');
  if (job.propertyId) assertPropertyAccess(ctx, job.propertyId);
  if (!isEntity(job.entity)) throw conflictOf('Unknown import type', 'ENTITY');
  return job;
}

const mappingOf = (j: JobRow): Mapping => (j.mapping ?? {}) as Mapping;
const sourceOf = (j: JobRow) =>
  j.source as unknown as {
    format: 'csv' | 'xlsx';
    delimiter: string | null;
    encoding: string | null;
    headers: string[];
    sample: string[][];
  };
const totalsOf = (j: JobRow): Totals | null => (j.totals ?? null) as unknown as Totals | null;

export function toJob(j: JobRow) {
  const src = sourceOf(j);
  return {
    id: j.id,
    entity: j.entity,
    status: j.status,
    propertyId: j.propertyId,
    fileName: j.fileName,
    format: src.format ?? null,
    delimiter: src.delimiter ?? null,
    encoding: src.encoding ?? null,
    rowCount: j.rowCount,
    cursorRow: j.cursorRow,
    batchSize: j.batchSize,
    mapping: mappingOf(j),
    options: j.options as Record<string, unknown>,
    totals: totalsOf(j),
    error: j.error,
    createdAt: j.createdAt.toISOString(),
    startedAt: j.startedAt?.toISOString() ?? null,
    completedAt: j.completedAt?.toISOString() ?? null,
    createdBy: j.createdBy,
  };
}

export async function permissionsSummary(ctx: RCtx) {
  return {
    run: PermissionService.allows(ctx.grants, 'imports.run'),
    read: PermissionService.allows(ctx.grants, 'imports.read'),
  };
}

// ───────────────────────────── catalogue and templates ─────────────────────────────

export async function catalogue(ctx: RCtx, locale: Locale) {
  const limits = {
    maxRows: await tenantSetting(ctx, importSettings.maxRows),
    maxFileBytes: await tenantSetting(ctx, importSettings.maxFileBytes),
    batchSize: await tenantSetting(ctx, importSettings.batchSize),
  };
  const entities = [];
  for (const def of Object.values(ENTITIES)) {
    const available = def.feature
      ? await ctx.services.entitlements.has(ctx.tenantId, def.feature)
      : true;
    entities.push({
      key: def.key,
      label: def[locale],
      needsProperty: def.needsProperty,
      available,
      feature: def.feature ?? null,
      naturalKey: def.naturalKey,
      fields: def.fields.map((f) => ({
        key: f.key,
        label: f[locale],
        kind: f.kind,
        required: !!f.required,
        example: f.example,
      })),
    });
  }
  return { entities, limits };
}

// ───────────────────────────── upload ─────────────────────────────

export interface CreateJobInput {
  entity: ImportEntity;
  propertyId?: string | undefined;
}

/** Best saved model: the one whose columns are all present in the file and that maps the most fields. */
async function bestModel(ctx: RCtx, entity: ImportEntity, headers: string[]) {
  const models = await ctx.db.importTemplate.findMany({
    where: { entity },
    orderBy: { name: 'asc' },
  });
  let best: { id: string; name: string; mapping: Mapping } | null = null;
  for (const m of models) {
    const { mapping, missingHeaders } = cleanMapping(entity, headers, m.mapping as Mapping);
    if (missingHeaders.length || missingRequired(entity, mapping).length) continue;
    if (!best || Object.keys(mapping).length > Object.keys(best.mapping).length)
      best = { id: m.id, name: m.name, mapping };
  }
  return best;
}

export async function createJob(
  ctx: RCtx,
  input: CreateJobInput,
  file: Express.Multer.File | undefined,
) {
  if (!file) throw bad('file', 'A file is required', 'required');
  const def = entityDef(input.entity);
  await requireEntityFeature(ctx, input.entity);
  let propertyId: string | null = null;
  if (def.needsProperty) {
    if (!input.propertyId)
      throw bad('propertyId', 'A property is required for this import', 'required');
    assertPropertyAccess(ctx, input.propertyId);
    must(await ctx.db.property.findFirst({ where: { id: input.propertyId } }), 'Property');
    propertyId = input.propertyId;
  }
  const maxBytes = await tenantSetting(ctx, importSettings.maxFileBytes);
  if (file.size > maxBytes)
    throw bad('file', `The file exceeds ${maxBytes} bytes`, 'FILE_TOO_LARGE');
  const maxRows = await tenantSetting(ctx, importSettings.maxRows);
  const name = (file.originalname || 'import.csv').slice(0, 200);
  const parsed: ParsedFile = await parseImportFile(file.buffer, name, { maxRows, maxColumns: 60 });

  const hash = createHash('sha256').update(file.buffer).digest('hex');
  const ext = parsed.format === 'xlsx' ? 'xlsx' : 'csv';
  const { storage } = notificationDeps(ctx.services);
  const stored = await storage.put({
    key: `imports/${randomUUID()}.${ext}`,
    body: file.buffer,
    contentType: parsed.format === 'xlsx' ? IMPORT_MIME_TYPES[5] : 'text/csv',
    fileName: name,
  });
  const fileRow = await ctx.db.file.create({
    data: {
      tenantId: ctx.tenantId,
      key: stored.key,
      originalName: name,
      mime: parsed.format === 'xlsx' ? IMPORT_MIME_TYPES[5] : 'text/csv',
      size: BigInt(stored.size),
      checksum: hash,
      isSensitive: true,
      scanStatus: 'PENDING',
      createdBy: ctx.actorId,
    },
  });

  const batchSize = await tenantSetting(ctx, importSettings.batchSize);
  const suggested = suggestMapping(def.fields, parsed.headers);
  const model = await bestModel(ctx, input.entity, parsed.headers);
  const job = await ctx.db.importJob.create({
    data: {
      tenantId: ctx.tenantId,
      entity: input.entity,
      propertyId,
      fileId: fileRow.id,
      fileName: name,
      fileHash: hash,
      status: 'PENDING',
      rowCount: parsed.rows.length,
      batchSize,
      createdBy: ctx.actorId,
      source: {
        format: parsed.format,
        delimiter: parsed.delimiter,
        encoding: parsed.encoding,
        headers: parsed.headers,
        sample: parsed.rows.slice(0, 5).map((r) => r.cells),
      } as unknown as Prisma.InputJsonValue,
    },
  });
  for (let i = 0; i < parsed.rows.length; i += 500) {
    await ctx.db.importRow.createMany({
      data: parsed.rows.slice(i, i + 500).map((r) => ({
        tenantId: ctx.tenantId,
        jobId: job.id,
        rowNumber: r.rowNumber,
        payload: { c: r.cells } as unknown as Prisma.InputJsonValue,
      })),
    });
  }
  await ctx.audit({
    action: 'imports.job.create',
    entity: 'import_job',
    entityId: job.id,
    after: { entity: input.entity, rows: parsed.rows.length, fileName: name, fileHash: hash },
  });
  return {
    job: toJob(job),
    headers: parsed.headers,
    sample: parsed.rows.slice(0, 5).map((r) => r.cells),
    suggestedMapping: model?.mapping ?? suggested,
    suggestedFrom: model
      ? { kind: 'model' as const, name: model.name }
      : { kind: 'auto' as const, name: null },
    required: def.fields.filter((f) => f.required).map((f) => f.key),
  };
}

// ───────────────────────────── read ─────────────────────────────

export async function getJob(ctx: RCtx, id: string) {
  const job = await loadJob(ctx, id);
  const src = sourceOf(job);
  return {
    job: toJob(job),
    headers: src.headers,
    sample: src.sample ?? [],
    required: entityDef(job.entity as ImportEntity)
      .fields.filter((f) => f.required)
      .map((f) => f.key),
  };
}

export async function listJobs(ctx: RCtx, q: { limit: number; cursor?: string | undefined }) {
  const rows = await ctx.db.importJob.findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const more = rows.length > q.limit;
  const items = rows.slice(0, q.limit);
  return { items: items.map(toJob), nextCursor: more ? items[items.length - 1]!.id : null };
}

const issuesOf = (v: unknown): Issue[] => (Array.isArray(v) ? (v as Issue[]) : []);

export async function listRows(
  ctx: RCtx,
  id: string,
  q: { status: string; limit: number; after: number; locale: Locale },
) {
  const job = await loadJob(ctx, id);
  const entity = job.entity as ImportEntity;
  const where: Prisma.ImportRowWhereInput = { jobId: id, rowNumber: { gt: q.after } };
  if (q.status === 'WARNING') where.NOT = { warnings: { equals: Prisma.DbNull } };
  else if (q.status !== 'ALL') where.status = q.status as never;
  const rows = await ctx.db.importRow.findMany({
    where,
    orderBy: { rowNumber: 'asc' },
    take: q.limit + 1,
  });
  const more = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const headers = sourceOf(job).headers;
  return {
    items: page.map((r) => {
      const cells = ((r.payload ?? {}) as { c?: string[] }).c ?? [];
      const mapped = (r.mapped ?? null) as {
        action?: string;
        values?: Record<string, unknown>;
        duplicates?: { id: string; label: string; reasons: string[] }[];
      } | null;
      const render = (i: Issue) => ({
        field: i.field,
        fieldLabel: fieldLabel(entity, i.field, q.locale),
        code: i.code,
        message: renderIssue(i, q.locale),
      });
      return {
        rowNumber: r.rowNumber,
        status: r.status,
        result: r.result,
        action: mapped?.action ?? null,
        cells: headers.map((_, i) => cells[i] ?? ''),
        values: mapped?.values ?? null,
        errors: issuesOf(r.errors).map(render),
        warnings: issuesOf(r.warnings).map(render),
        duplicates: mapped?.duplicates ?? [],
        entityId: r.createdEntityId,
        externalRef: r.externalRef,
      };
    }),
    headers,
    nextAfter: more ? page[page.length - 1]!.rowNumber : null,
  };
}

// ───────────────────────────── wizard steps ─────────────────────────────

async function enqueue(ctx: RCtx, jobId: string, phase: Phase) {
  await enqueueForTenant(
    queuesOf(ctx.services),
    importRunJob,
    { jobId, userId: ctx.userId, phase },
    { jobId: `import__${jobId}__${phase}__${randomUUID().slice(0, 8)}` },
  );
}

export interface PreviewInput {
  mapping: Mapping;
  options?: Partial<RunOptions> | undefined;
  saveTemplate?: string | undefined;
}

/** Step 3 → 4: stores the mapping and starts the validation of every row (read only). */
export async function preview(ctx: RCtx, id: string, input: PreviewInput) {
  const job = await loadJob(ctx, id);
  const entity = job.entity as ImportEntity;
  if (job.status !== 'PENDING' && job.status !== 'READY')
    throw conflictOf('The import can no longer be re-mapped', 'STATE');
  const headers = sourceOf(job).headers;
  const cleaned = cleanMapping(entity, headers, input.mapping);
  if (cleaned.unknownFields.length)
    throw bad('mapping', `Unknown fields: ${cleaned.unknownFields.join(', ')}`, 'UNKNOWN_FIELD');
  if (cleaned.missingHeaders.length)
    throw bad('mapping', `Unknown columns: ${cleaned.missingHeaders.join(', ')}`, 'UNKNOWN_COLUMN');
  const missing = missingRequired(entity, cleaned.mapping);
  if (missing.length)
    throw bad('mapping', `Required fields not mapped: ${missing.join(', ')}`, 'REQUIRED_FIELDS');
  const used = Object.values(cleaned.mapping).map((h) => headerIndex(headers, h));
  if (new Set(used).size !== used.length)
    throw bad('mapping', 'A column cannot feed two fields', 'COLUMN_REUSED');
  const options = runOptionsSchema.parse({
    ...(job.options as object),
    ...(input.options ?? {}),
    batchSize: input.options?.batchSize ?? job.batchSize,
  });
  if (options.warehouseId) {
    must(await ctx.db.warehouse.findFirst({ where: { id: options.warehouseId } }), 'Warehouse');
  }
  const moved = await ctx.db.importJob.updateMany({
    where: { id, status: { in: ['PENDING', 'READY'] } },
    data: {
      status: 'VALIDATING',
      mapping: cleaned.mapping as unknown as Prisma.InputJsonValue,
      options: options as unknown as Prisma.InputJsonValue,
      batchSize: options.batchSize,
      cursorRow: 0,
      error: null,
    },
  });
  if (moved.count !== 1) throw conflictOf('The import is already being processed', 'STATE');
  if (input.saveTemplate) {
    await ctx.db.importTemplate.upsert({
      where: {
        tenantId_entity_name: { tenantId: ctx.tenantId, entity, name: input.saveTemplate },
      },
      create: {
        tenantId: ctx.tenantId,
        entity,
        name: input.saveTemplate,
        mapping: cleaned.mapping as unknown as Prisma.InputJsonValue,
        createdBy: ctx.actorId,
      },
      update: { mapping: cleaned.mapping as unknown as Prisma.InputJsonValue },
    });
  }
  await enqueue(ctx, id, 'VALIDATE');
  return toJob(await loadJob(ctx, id));
}

/** Step 5: simulation (nothing is written) or real import (queued, resumable). */
export async function start(ctx: RCtx, id: string, body: { dryRun: boolean }) {
  const job = await loadJob(ctx, id);
  const entity = job.entity as ImportEntity;
  await requireEntityFeature(ctx, entity);
  if (job.status !== 'READY')
    throw conflictOf('Validate the file before running the import', 'STATE');
  const totals = totalsOf(job);
  if (!totals || totals.valid === 0) throw conflictOf('No valid row to import', 'NO_VALID_ROWS');
  if (!body.dryRun) await assertFileUsable(ctx, job);
  const moved = await ctx.db.importJob.updateMany({
    where: { id, status: 'READY' },
    data: body.dryRun
      ? { status: 'VALIDATING', error: null }
      : { status: 'RUNNING', startedAt: new Date(), error: null, cursorRow: 0 },
  });
  if (moved.count !== 1) throw conflictOf('The import is already being processed', 'STATE');
  await enqueue(ctx, id, body.dryRun ? 'DRY_RUN' : 'LIVE');
  return toJob(await loadJob(ctx, id));
}

/** The uploaded file stays referenced by the job: an infected file (antivirus) is never imported. */
async function assertFileUsable(ctx: RCtx, job: JobRow) {
  if (!job.fileId) return;
  const f = await ctx.db.file.findFirst({
    where: { id: job.fileId },
    select: { scanStatus: true },
  });
  if (f?.scanStatus === 'INFECTED')
    throw conflictOf('The file was rejected by the antivirus scan', 'FILE_INFECTED');
}

/** Resumes a real import that stopped (worker crash, failure): rows already done are never replayed. */
export async function resume(ctx: RCtx, id: string) {
  const job = await loadJob(ctx, id);
  if (job.status !== 'RUNNING') throw conflictOf('Only a running import can be resumed', 'STATE');
  const stale = Date.now() - job.updatedAt.getTime() > 60_000;
  if (!job.error && !stale) throw conflictOf('The import is still running', 'STATE');
  await assertFileUsable(ctx, job);
  await ctx.db.importJob.update({ where: { id }, data: { error: null } });
  await enqueue(ctx, id, 'LIVE');
  await ctx.audit({ action: 'imports.job.resume', entity: 'import_job', entityId: id });
  return toJob(await loadJob(ctx, id));
}

/**
 * Abandons an import. A real import that is running is asked to stop at the end of its current
 * batch (the worker then closes it as CANCELLED with its report); the rows already imported are
 * kept (business data written through the services). Otherwise the job is closed right away.
 */
export async function cancel(ctx: RCtx, id: string) {
  const job = await loadJob(ctx, id);
  if (
    job.status === 'RUNNING' &&
    job.error === null &&
    Date.now() - job.updatedAt.getTime() <= 60_000
  ) {
    await ctx.services.redis.set(cancelKey(ctx.tenantId, id), '1', 'EX', 24 * 3600);
    await ctx.audit({ action: 'imports.job.cancel_requested', entity: 'import_job', entityId: id });
    return { ...toJob(job), cancelRequested: true };
  }
  const allowed =
    job.status === 'PENDING' ||
    job.status === 'READY' ||
    (job.status === 'RUNNING' && job.error !== null);
  if (!allowed) throw conflictOf('This import cannot be cancelled now', 'STATE');
  const moved = await ctx.db.importJob.updateMany({
    where: { id, status: job.status },
    data: { status: 'CANCELLED', completedAt: new Date() },
  });
  if (moved.count !== 1) throw conflictOf('The import is already being processed', 'STATE');
  await ctx.audit({ action: 'imports.job.cancel', entity: 'import_job', entityId: id });
  return toJob(await loadJob(ctx, id));
}

// ───────────────────────────── completion (called by the job) ─────────────────────────────

export const isActive = (s: string) => (ACTIVE as readonly string[]).includes(s);

async function appendRun(
  ctx: RCtx,
  job: JobRow,
  mode: 'LIVE' | 'DRY_RUN',
  status: 'COMPLETED' | 'FAILED' | 'CANCELLED',
  startedAt: Date,
  totals: Totals,
  report: unknown,
) {
  await ctx.db.importRun.create({
    data: {
      tenantId: ctx.tenantId,
      jobId: job.id,
      entity: job.entity,
      mode,
      status,
      propertyId: job.propertyId,
      fileId: job.fileId,
      fileName: job.fileName,
      fileHash: job.fileHash,
      mapping: (job.mapping ?? {}) as Prisma.InputJsonValue,
      options: (job.options ?? {}) as Prisma.InputJsonValue,
      totals: totals as unknown as Prisma.InputJsonValue,
      report: report as Prisma.InputJsonValue,
      startedAt,
      finishedAt: new Date(),
      createdBy: job.createdBy,
    },
  });
}

/** The pass is over: job status, immutable history line and audit. */
export async function completePass(ctx: RCtx, jobId: string, phase: Phase, startedAt: Date) {
  const job = must(await ctx.db.importJob.findFirst({ where: { id: jobId } }), 'Import');
  const totals = await finalTotals(ctx, jobId, phase);
  if (phase === 'VALIDATE') {
    await ctx.db.importJob.update({
      where: { id: jobId },
      data: { status: 'READY', totals: totals as unknown as Prisma.InputJsonValue, error: null },
    });
    return;
  }
  const report = await buildReport(ctx, jobId, phase);
  if (phase === 'DRY_RUN') {
    await ctx.db.importJob.update({
      where: { id: jobId },
      data: { status: 'READY', totals: totals as unknown as Prisma.InputJsonValue },
    });
    await appendRun(ctx, job, 'DRY_RUN', 'COMPLETED', startedAt, totals, report);
    await ctx.audit({
      action: 'imports.run.dry',
      entity: 'import_job',
      entityId: jobId,
      after: { entity: job.entity, wouldCreate: totals.wouldCreate, invalid: totals.invalid },
    });
    return;
  }
  await ctx.db.importJob.update({
    where: { id: jobId },
    data: {
      status: 'COMPLETED',
      completedAt: new Date(),
      totals: totals as unknown as Prisma.InputJsonValue,
      error: null,
    },
  });
  await appendRun(ctx, job, 'LIVE', 'COMPLETED', startedAt, totals, report);
  await ctx.audit({
    action: 'imports.run.live',
    entity: 'import_job',
    entityId: jobId,
    after: {
      entity: job.entity,
      created: totals.created,
      updated: totals.updated,
      skipped: totals.skipped,
      failed: totals.failed,
      invalid: totals.invalid,
    },
  });
}

/** A real pass stopped on request: counters and report of what was done, job closed as CANCELLED. */
export async function cancelPass(ctx: RCtx, jobId: string, startedAt: Date) {
  const job = must(await ctx.db.importJob.findFirst({ where: { id: jobId } }), 'Import');
  await ctx.services.redis.del(cancelKey(ctx.tenantId, jobId));
  if (job.status !== 'RUNNING') return;
  const totals = await finalTotals(ctx, jobId, 'LIVE');
  const report = await buildReport(ctx, jobId, 'LIVE');
  await appendRun(ctx, job, 'LIVE', 'CANCELLED', startedAt, totals, report);
  await ctx.db.importJob.update({
    where: { id: jobId },
    data: {
      status: 'CANCELLED',
      completedAt: new Date(),
      totals: totals as unknown as Prisma.InputJsonValue,
      error: null,
    },
  });
  await ctx.audit({
    action: 'imports.run.cancelled',
    entity: 'import_job',
    entityId: jobId,
    after: {
      entity: job.entity,
      created: totals.created,
      updated: totals.updated,
      processed: totals.processed,
    },
  });
}

/** The engine itself failed (after its retries): the job stays resumable, the failure is recorded. */
export async function failPass(
  ctx: RCtx,
  jobId: string,
  phase: Phase,
  startedAt: Date,
  message: string,
) {
  const job = await ctx.db.importJob.findFirst({ where: { id: jobId } });
  if (!job) return;
  const error = message.slice(0, 500);
  if (phase === 'LIVE') {
    await ctx.db.importJob.update({ where: { id: jobId }, data: { error } });
    const totals = await finalTotals(ctx, jobId, 'LIVE');
    await appendRun(ctx, job, 'LIVE', 'FAILED', startedAt, totals, { phase, error, errors: [] });
    return;
  }
  await ctx.db.importJob.update({
    where: { id: jobId },
    data: {
      status: job.status === 'VALIDATING' && phase === 'DRY_RUN' ? 'READY' : 'PENDING',
      error,
    },
  });
}

// ───────────────────────────── history and report ─────────────────────────────

const toRun = (
  r: Awaited<ReturnType<Db['importRun']['findFirstOrThrow']>>,
  withReport: boolean,
) => ({
  id: r.id,
  jobId: r.jobId,
  entity: r.entity,
  mode: r.mode,
  status: r.status,
  propertyId: r.propertyId,
  fileName: r.fileName,
  fileHash: r.fileHash,
  totals: r.totals,
  startedAt: r.startedAt.toISOString(),
  finishedAt: r.finishedAt.toISOString(),
  createdBy: r.createdBy,
  ...(withReport ? { report: r.report, mapping: r.mapping, options: r.options } : {}),
});

export async function listRuns(
  ctx: RCtx,
  q: { limit: number; cursor?: string | undefined; entity?: ImportEntity | undefined },
) {
  const rows = await ctx.db.importRun.findMany({
    where: q.entity ? { entity: q.entity } : {},
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const more = rows.length > q.limit;
  const items = rows
    .slice(0, q.limit)
    .filter((r) => !r.propertyId || PermissionService.reachesProperty(ctx.grants, r.propertyId));
  const users = await ctx.db.user.findMany({
    where: {
      id: { in: [...new Set(items.map((i) => i.createdBy).filter((x): x is string => !!x))] },
    },
    select: { id: true, name: true, email: true },
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  return {
    items: items.map((r) => {
      const u = r.createdBy ? byId.get(r.createdBy) : undefined;
      return { ...toRun(r, false), by: u ? u.name || u.email : null };
    }),
    nextCursor: more ? rows[q.limit - 1]!.id : null,
  };
}

export async function getRun(ctx: RCtx, id: string, locale: Locale) {
  const r = must(await ctx.db.importRun.findFirst({ where: { id } }), 'Import run');
  if (r.propertyId) assertPropertyAccess(ctx, r.propertyId);
  const entity = r.entity as ImportEntity;
  const report = r.report as {
    phase?: string;
    error?: string;
    truncated?: boolean;
    errors?: { row: number; status: string; ref: string | null; issues: Issue[] }[];
  };
  return {
    run: {
      ...toRun(r, true),
      report: {
        phase: report.phase ?? null,
        error: report.error ?? null,
        truncated: !!report.truncated,
        errors: (report.errors ?? []).map((e) => ({
          row: e.row,
          status: e.status,
          ref: e.ref,
          issues: e.issues.map((i) => ({
            field: i.field,
            fieldLabel: fieldLabel(entity, i.field, locale),
            code: i.code,
            message: renderIssue(i, locale),
          })),
        })),
      },
    },
  };
}

/**
 * CSV of the rows in error (original columns + line + reasons) to correct and re-import. Cells are
 * neutralised against formula injection. Unavailable once the retention purge erased the values.
 */
export async function errorRowsCsv(ctx: RCtx, id: string, locale: Locale) {
  const job = await loadJob(ctx, id);
  const entity = job.entity as ImportEntity;
  const headers = sourceOf(job).headers;
  const rows = await ctx.db.importRow.findMany({
    where: { jobId: id, status: { in: ['INVALID', 'FAILED'] } },
    orderBy: { rowNumber: 'asc' },
  });
  if (rows.some((r) => !(r.payload as { c?: string[] } | null)?.c))
    throw new AppError('CONFLICT', undefined, {
      detail: 'The values of this import were erased (retention period)',
      meta: { reason: 'PURGED' },
    });
  const head = [
    ...headers,
    locale === 'fr' ? '_ligne' : '_line',
    locale === 'fr' ? '_erreurs' : '_errors',
  ];
  const body = rows.map((r) => {
    const cells = (r.payload as { c: string[] }).c;
    const why = issuesOf(r.errors)
      .map((i) => {
        const f = i.field ? `${fieldLabel(entity, i.field, locale)} : ` : '';
        return `${f}${renderIssue(i, locale)}`;
      })
      .join(' | ');
    return [...headers.map((_, i) => cells[i] ?? ''), String(r.rowNumber), why];
  });
  return {
    body: toCsv([head, ...body.map((r) => r.map((c) => neutralise(c)))]),
    fileName: `${locale === 'fr' ? 'erreurs-import' : 'import-errors'}-${entity.replace('_', '-')}-${job.id.slice(0, 8)}.csv`,
    count: rows.length,
  };
}

// ───────────────────────────── saved mapping models ─────────────────────────────

const toModel = (m: {
  id: string;
  entity: string;
  name: string;
  mapping: unknown;
  updatedAt: Date;
}) => ({
  id: m.id,
  entity: m.entity,
  name: m.name,
  mapping: m.mapping as Mapping,
  updatedAt: m.updatedAt.toISOString(),
});

export async function listModels(ctx: RCtx, q: { entity?: ImportEntity | undefined }) {
  const rows = await ctx.db.importTemplate.findMany({
    where: q.entity ? { entity: q.entity } : {},
    orderBy: [{ entity: 'asc' }, { name: 'asc' }],
  });
  return { items: rows.map(toModel) };
}

export async function saveModel(
  ctx: RCtx,
  body: { entity: ImportEntity; name: string; mapping: Mapping },
) {
  const keys = new Set(ENTITIES[body.entity].fields.map((f) => f.key));
  const unknown = Object.keys(body.mapping).filter((k) => !keys.has(k));
  if (unknown.length)
    throw bad('mapping', `Unknown fields: ${unknown.join(', ')}`, 'UNKNOWN_FIELD');
  const m = await ctx.db.importTemplate.upsert({
    where: {
      tenantId_entity_name: { tenantId: ctx.tenantId, entity: body.entity, name: body.name },
    },
    create: {
      tenantId: ctx.tenantId,
      entity: body.entity,
      name: body.name,
      mapping: body.mapping as unknown as Prisma.InputJsonValue,
      createdBy: ctx.actorId,
    },
    update: { mapping: body.mapping as unknown as Prisma.InputJsonValue },
  });
  return toModel(m);
}

export async function deleteModel(ctx: RCtx, id: string) {
  must(await ctx.db.importTemplate.findFirst({ where: { id } }), 'Mapping model');
  await ctx.db.importTemplate.delete({ where: { id } });
  return { ok: true };
}

// ───────────────────────────── retention ─────────────────────────────

/**
 * Personal data retention: the cell values of finished imports older than the retention are erased
 * (rows keep their status and counters; the history keeps counters and located errors).
 */
export async function purgeExpired(ctx: RCtx, at: Date = new Date()) {
  const days = await tenantSetting(ctx, importSettings.retentionDays);
  const cutoff = new Date(at.getTime() - days * 86_400_000);
  const tenantId = requireTenantId();
  const purged = await ctx.db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('hm.import_purge', 'on', true)`;
    return tx.$executeRaw`
      UPDATE import_rows r
         SET payload = '{}'::jsonb, mapped = NULL, errors = NULL, warnings = NULL
        FROM import_jobs j
       WHERE r.job_id = j.id
         AND r.tenant_id = ${tenantId}::uuid
         AND j.status IN ('COMPLETED', 'FAILED', 'CANCELLED')
         AND COALESCE(j.completed_at, j.updated_at) < ${cutoff}
         AND r.payload ? 'c'`;
  });
  return { purged: Number(purged) };
}
