import { runWithTenant } from '@hm/database';
import type { Services } from '../../core/container.js';
import { defineJob, enqueueForTenant } from '../../jobs/context.js';
import { now, queuesOf, systemCtx } from '../reservations/context.js';
import { ImportCancelled, importCtx, runPass, type Phase } from './runner.js';
import { cancelPass, completePass, failPass, purgeExpired } from './service.js';

export const IMPORT_QUEUE = 'imports';

export interface ImportRunData {
  tenantId: string;
  jobId: string;
  userId: string;
  phase: Phase;
}

/**
 * `import-run`: one pass (validation, simulation or real import) of an import job. A replayed or
 * resumed job only handles the rows that are still VALID, so it never writes a row twice.
 */
export const importRunJob = defineJob<ImportRunData>({
  name: 'import-run',
  queue: IMPORT_QUEUE,
  options: { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
  handler: async (data, { services, job }) => {
    const startedAt = new Date();
    try {
      await runPass(services, data);
    } catch (e) {
      if (e instanceof ImportCancelled) {
        const ctx =
          (await importCtx(services, data.tenantId, data.userId)) ??
          systemCtx(services, data.tenantId);
        await cancelPass(ctx, data.jobId, startedAt);
        return;
      }
      const last = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (last) {
        const ctx =
          (await importCtx(services, data.tenantId, data.userId)) ??
          systemCtx(services, data.tenantId);
        await failPass(
          ctx,
          data.jobId,
          data.phase,
          startedAt,
          e instanceof Error ? e.message : String(e),
        );
      }
      throw e;
    }
    const ctx =
      (await importCtx(services, data.tenantId, data.userId)) ?? systemCtx(services, data.tenantId);
    await completePass(ctx, data.jobId, data.phase, startedAt);
  },
});

export interface PurgeData {
  tenantId: string;
  now?: string;
}

/** `imports-purge` (one tenant): erases the cell values of the imports past their retention. */
export const importsPurgeJob = defineJob<PurgeData>({
  name: 'imports-purge',
  queue: IMPORT_QUEUE,
  options: { attempts: 3 },
  handler: (data, { services, tenantId }) =>
    purgeExpired(systemCtx(services, tenantId!), data.now ? new Date(data.now) : now()),
});

/** Daily dispatcher (BullMQ job scheduler): one purge per tenant that has import jobs. */
export async function dispatchImportsPurge(services: Services, at: Date = now()) {
  const tenants = await services.admin.importJob.findMany({
    distinct: ['tenantId'],
    select: { tenantId: true },
  });
  const day = at.toISOString().slice(0, 10);
  for (const { tenantId } of tenants) {
    await runWithTenant(tenantId, () =>
      enqueueForTenant(
        queuesOf(services),
        importsPurgeJob,
        { now: at.toISOString() },
        {
          jobId: `imports-purge__${tenantId}__${day}`,
        },
      ),
    );
  }
  return { enqueued: tenants.length };
}

export const importsPurgeDispatchJob = defineJob<{ now?: string }>({
  name: 'imports-purge-dispatch',
  queue: IMPORT_QUEUE,
  tenantScoped: false,
  repeat: { pattern: '47 2 * * *' },
  options: { attempts: 3 },
  handler: (data, { services }) =>
    dispatchImportsPurge(services, data?.now ? new Date(data.now) : now()),
});
