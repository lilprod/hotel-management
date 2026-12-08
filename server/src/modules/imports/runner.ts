/**
 * The import engine. One pass walks the rows of a job in batches:
 *   - VALIDATE (preview) and DRY_RUN (simulation) only read: every row is parsed, checked against the
 *     business rules and the data already in the database, and classified; nothing is written.
 *   - LIVE writes through the business services (never a raw insert), one row at a time (each service
 *     call is atomic), and persists the outcome of every batch. A crash or a restart resumes with the
 *     rows still VALID: finished rows are never replayed, and the external keys keep a replayed row
 *     from creating a second record.
 * Progress is published after each batch (outbox → Socket.io room of the importing user).
 */
import { PermissionService } from '../../core/permissions.js';
import type { Services } from '../../core/container.js';
import { publishEvent } from '../../core/events.js';
import { writeTenantAudit } from '../audit/service.js';
import { systemCtx, type RCtx } from '../reservations/context.js';
import { applyMapping, type Mapping } from './fields.js';
import { HANDLERS } from './registry.js';
import {
  issuesOfError,
  runOptionsSchema,
  type CommitResult,
  type Issue,
  type RowPlan,
  type RunInfo,
  type RunOptions,
} from './types.js';
import { isEntity } from './fields.js';
import { Prisma } from '@hm/database';

export type Phase = 'VALIDATE' | 'DRY_RUN' | 'LIVE';

/** Redis flag asking a running real import to stop at the end of its current batch. */
export const cancelKey = (tenantId: string, jobId: string) =>
  `hm:import-cancel:${tenantId}:${jobId}`;

/** Thrown by a real pass that stopped on request (rows already written are kept). */
export class ImportCancelled extends Error {
  constructor() {
    super('Import stopped on request');
    this.name = 'ImportCancelled';
  }
}

export interface RunData {
  tenantId: string;
  jobId: string;
  userId: string;
  phase: Phase;
  /** Test / operations seam: stops after N batches, as a crash would (the job stays resumable). */
  stopAfterBatches?: number;
}

export interface Totals {
  phase: Phase;
  total: number;
  processed: number;
  valid: number;
  invalid: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  warnings: number;
  /** Simulation: what a real run would do with the valid rows. */
  wouldCreate: number;
  wouldUpdate: number;
  wouldSkip: number;
}

export const EVENT_PROGRESS = 'imports.progress';

const emptyTotals = (phase: Phase, total: number): Totals => ({
  phase,
  total,
  processed: 0,
  valid: 0,
  invalid: 0,
  created: 0,
  updated: 0,
  skipped: 0,
  failed: 0,
  warnings: 0,
  wouldCreate: 0,
  wouldUpdate: 0,
  wouldSkip: 0,
});

/** Request-less context of the person who started the import (their own grants and property scope). */
export async function importCtx(
  services: Services,
  tenantId: string,
  userId: string,
): Promise<RCtx | null> {
  const permVer = await services.permVersions.current(tenantId);
  const grants = await services.permissions.load(tenantId, userId, permVer);
  if (!grants) return null;
  const base = systemCtx(services, tenantId);
  return {
    ...base,
    userId,
    actorId: userId,
    grants,
    audit: (e) => writeTenantAudit(services, { ...e, tenantId, userId }),
  };
}

async function emit(
  ctx: RCtx,
  job: { id: string; entity: string },
  userId: string,
  status: string,
  totals: Totals,
) {
  await publishEvent(ctx.db as never, EVENT_PROGRESS, {
    userId,
    jobId: job.id,
    entity: job.entity,
    status,
    phase: totals.phase,
    processed: totals.processed,
    total: totals.total,
    created: totals.created,
    updated: totals.updated,
    skipped: totals.skipped,
    failed: totals.failed,
    invalid: totals.invalid,
  });
}

const stripValue = (i: Issue): Issue => {
  if (!i.params || !('value' in i.params)) return i;
  const rest = Object.fromEntries(Object.entries(i.params).filter(([k]) => k !== 'value'));
  return { ...i, params: rest };
};

type JobRow = NonNullable<Awaited<ReturnType<RCtx['db']['importJob']['findFirst']>>>;

/** Counts of the rows of a job, from the rows themselves (also right after a resume). */
export async function countRows(ctx: RCtx, jobId: string, phase: Phase): Promise<Totals> {
  const groups = await ctx.db.importRow.groupBy({
    by: ['status', 'result'],
    where: { jobId },
    _count: { _all: true },
  });
  const warned = await ctx.db.importRow.count({
    where: { jobId, NOT: { warnings: { equals: Prisma.DbNull } } },
  });
  const t = emptyTotals(
    phase,
    groups.reduce((n, g) => n + g._count._all, 0),
  );
  t.warnings = warned;
  for (const g of groups) {
    const n = g._count._all;
    if (g.status === 'INVALID') t.invalid += n;
    if (g.status === 'VALID') t.valid += n;
    if (g.status === 'FAILED') t.failed += n;
    if (g.status === 'IMPORTED') {
      if (g.result === 'UPDATED') t.updated += n;
      else t.created += n;
    }
    if (g.status === 'SKIPPED') t.skipped += n;
  }
  t.processed = t.total - (phase === 'LIVE' ? t.valid : 0);
  return t;
}

interface Pass {
  ctx: RCtx;
  job: JobRow;
  run: RunInfo;
  phase: Phase;
  userId: string;
  headers: string[];
  mapping: Mapping;
}

async function planRow(p: Pass, raw: Record<string, string>, st: unknown): Promise<RowPlan> {
  const h = HANDLERS[p.run.entity];
  try {
    return await h.plan(p.ctx, raw, st, p.run);
  } catch (e) {
    const plan: RowPlan = {
      action: 'CREATE',
      entityId: null,
      errors: issuesOfError(e),
      warnings: [],
      duplicates: [],
      key: null,
      values: {},
    };
    return plan;
  }
}

const mappedOf = (plan: RowPlan) => ({
  action: plan.action,
  entityId: plan.entityId,
  key: plan.key,
  duplicates: plan.duplicates,
  values: plan.values,
});

/** Runs one pass of a job. Throws only on a failure of the engine itself (rows never throw). */
export async function runPass(services: Services, data: RunData): Promise<Totals> {
  const ctx = await importCtx(services, data.tenantId, data.userId);
  if (!ctx) throw new Error('The user who started the import no longer exists');
  if (!PermissionService.allows(ctx.grants, 'imports.run'))
    throw new Error('imports.run permission lost');
  const job = await ctx.db.importJob.findFirst({ where: { id: data.jobId } });
  if (!job || !isEntity(job.entity)) throw new Error('Import job not found');
  const options: RunOptions = runOptionsSchema.parse(job.options ?? {});
  const run: RunInfo = {
    jobId: job.id,
    entity: job.entity,
    propertyId: job.propertyId,
    options,
    simulate: data.phase !== 'LIVE',
  };
  const source = job.source as { headers: string[] };
  const pass: Pass = {
    ctx,
    job,
    run,
    phase: data.phase,
    userId: data.userId,
    headers: source.headers,
    mapping: (job.mapping ?? {}) as Mapping,
  };
  const handler = HANDLERS[run.entity];
  const st = await handler.prepare(ctx, run);

  const live = data.phase === 'LIVE';
  const where = live ? { jobId: job.id, status: 'VALID' as const } : { jobId: job.id };
  const seenRef = new Map<string, number>();
  const seenKey = new Map<string, number>();
  let cursor = 0;
  let batches = 0;
  let totals = await countRows(ctx, job.id, data.phase);
  if (!live) totals = emptyTotals(data.phase, totals.total);
  await emit(ctx, job, data.userId, live ? 'RUNNING' : 'VALIDATING', totals);

  for (;;) {
    // Stop on request between two batches: every row is atomic, the batch just written stays.
    if (live && (await services.redis.get(cancelKey(data.tenantId, job.id))))
      throw new ImportCancelled();
    const rows = await ctx.db.importRow.findMany({
      where: { ...where, rowNumber: { gt: cursor } },
      orderBy: { rowNumber: 'asc' },
      take: options.batchSize,
    });
    if (!rows.length) break;
    for (const row of rows) {
      cursor = row.rowNumber;
      const cells = ((row.payload ?? {}) as { c?: string[] }).c ?? [];
      const raw = applyMapping(pass.headers, cells, pass.mapping);
      const ref = raw.externalRef?.trim() || undefined;
      let plan: RowPlan;
      if (!live && ref && seenRef.has(`${ref.toLowerCase()}`)) {
        plan = {
          action: 'SKIP',
          entityId: null,
          errors: [
            {
              field: 'externalRef',
              code: 'DUPLICATE_REF_IN_FILE',
              params: { first: seenRef.get(ref.toLowerCase())! },
            },
          ],
          warnings: [],
          duplicates: [],
          key: null,
          values: {},
        };
      } else {
        plan = await planRow(pass, raw, st);
        if (!live && plan.key && !plan.errors.length && seenKey.has(plan.key))
          plan.errors.push({
            field: null,
            code: 'DUPLICATE_KEY_IN_FILE',
            params: { first: seenKey.get(plan.key)! },
          });
      }
      if (!live) {
        if (ref && !seenRef.has(ref.toLowerCase())) seenRef.set(ref.toLowerCase(), row.rowNumber);
        if (plan.key && !seenKey.has(plan.key)) seenKey.set(plan.key, row.rowNumber);
      }

      if (!live) {
        const bad = plan.errors.length > 0;
        await ctx.db.importRow.update({
          where: { id: row.id },
          data: {
            status: bad ? 'INVALID' : 'VALID',
            result: !bad && data.phase === 'DRY_RUN' ? 'SIMULATED' : null,
            errors: bad ? (plan.errors as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
            warnings: plan.warnings.length
              ? (plan.warnings as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
            mapped: mappedOf(plan) as unknown as Prisma.InputJsonValue,
            externalRef: ref ?? null,
            createdEntityId: null,
          },
        });
        continue;
      }

      // LIVE: the row was valid at preview time; the plan is made again on the current data.
      let status: 'IMPORTED' | 'SKIPPED' | 'FAILED' = 'FAILED';
      let result: 'CREATED' | 'UPDATED' | 'SKIPPED' | 'FAILED' = 'FAILED';
      let entityId: string | null = null;
      let errors: Issue[] = plan.errors;
      let warnings: Issue[] = plan.warnings;
      if (!errors.length) {
        if (plan.action === 'SKIP') {
          status = 'SKIPPED';
          result = 'SKIPPED';
          entityId = plan.entityId;
        } else {
          try {
            const r: CommitResult = await handler.commit(ctx, plan, st, run);
            status = 'IMPORTED';
            result = r.result;
            entityId = r.entityId;
            warnings = [...warnings, ...(r.warnings ?? [])];
            errors = r.errors ?? [];
          } catch (e) {
            errors = issuesOfError(e);
          }
        }
      }
      await ctx.db.importRow.update({
        where: { id: row.id },
        data: {
          status,
          result,
          errors: errors.length ? (errors as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          warnings: warnings.length
            ? (warnings as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
          mapped: mappedOf(plan) as unknown as Prisma.InputJsonValue,
          externalRef: ref ?? null,
          createdEntityId: entityId,
        },
      });
    }
    // Checkpoint of the batch: resume point, counters, progress.
    totals = live
      ? await countRows(ctx, job.id, data.phase)
      : { ...totals, processed: Math.min(totals.total, totals.processed + rows.length) };
    await ctx.db.importJob.update({
      where: { id: job.id },
      data: { cursorRow: cursor, totals: totals as unknown as Prisma.InputJsonValue },
    });
    await emit(ctx, job, data.userId, live ? 'RUNNING' : 'VALIDATING', totals);
    batches += 1;
    if (data.stopAfterBatches && batches >= data.stopAfterBatches) return totals;
  }
  return finalTotals(ctx, job.id, data.phase);
}

/** Final counters from the rows; the simulation adds what each valid row would do. */
export async function finalTotals(ctx: RCtx, jobId: string, phase: Phase): Promise<Totals> {
  const t = await countRows(ctx, jobId, phase);
  t.processed = t.total;
  if (phase !== 'LIVE') {
    const rows = await ctx.db.importRow.findMany({
      where: { jobId, status: 'VALID' },
      select: { mapped: true },
    });
    for (const r of rows) {
      const a = (r.mapped as { action?: string } | null)?.action;
      if (a === 'UPDATE') t.wouldUpdate += 1;
      else if (a === 'SKIP') t.wouldSkip += 1;
      else t.wouldCreate += 1;
    }
  }
  return t;
}

/** Report stored in the immutable history: counters and the located errors, without cell values. */
export async function buildReport(ctx: RCtx, jobId: string, phase: Phase) {
  const bad = await ctx.db.importRow.findMany({
    where: { jobId, status: { in: ['INVALID', 'FAILED'] } },
    orderBy: { rowNumber: 'asc' },
    take: 500,
    select: { rowNumber: true, status: true, errors: true, externalRef: true },
  });
  return {
    phase,
    errors: bad.map((r) => ({
      row: r.rowNumber,
      status: r.status,
      ref: r.externalRef,
      issues: ((r.errors ?? []) as unknown as Issue[]).map(stripValue),
    })),
    truncated: bad.length === 500,
  };
}

export { emit as emitProgress };
