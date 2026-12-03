import { runWithTenant } from '@hm/database';
import type { Services } from '../../core/container.js';
import { defineJob, enqueueForTenant } from '../../jobs/context.js';
import { now, queuesOf, systemCtx } from '../reservations/context.js';
import { INVENTORY_FEATURE } from './hooks.js';
import { runSuggestions } from './reorder.js';

export const INVENTORY_QUEUE = 'inventory';

export interface ReorderData {
  tenantId: string;
  /** ISO instant (tests / replays); defaults to the clock. */
  now?: string;
}

/** `reorder-suggestions` (one tenant): recomputes the open reorder suggestions of every property. */
export const reorderSuggestionsJob = defineJob<ReorderData>({
  name: 'reorder-suggestions',
  queue: INVENTORY_QUEUE,
  options: { attempts: 3 },
  handler: (data, { services, tenantId }) =>
    runSuggestions(systemCtx(services, tenantId!), { at: data.now ? new Date(data.now) : now() }),
});

/**
 * Daily dispatcher (BullMQ job scheduler, never node-cron): one `reorder-suggestions` job per
 * tenant that owns a store and has the `inventory` feature. The job id carries the day, so a
 * replayed dispatch enqueues each tenant once per day.
 */
export async function dispatchReorderSuggestions(services: Services, at: Date = now()) {
  const stores = await services.admin.warehouse.groupBy({
    by: ['tenantId'],
    where: { deletedAt: null, isActive: true },
  });
  const day = at.toISOString().slice(0, 10);
  const enqueued: string[] = [];
  for (const { tenantId } of stores) {
    if (!(await services.entitlements.has(tenantId, INVENTORY_FEATURE))) continue;
    await runWithTenant(tenantId, () =>
      enqueueForTenant(
        queuesOf(services),
        reorderSuggestionsJob,
        { now: at.toISOString() },
        { jobId: `reorder-suggestions__${tenantId}__${day}` },
      ),
    );
    enqueued.push(tenantId);
  }
  return { enqueued };
}

export const reorderSuggestionsDispatchJob = defineJob<{ now?: string }>({
  name: 'reorder-suggestions-dispatch',
  queue: INVENTORY_QUEUE,
  tenantScoped: false,
  repeat: { pattern: '47 4 * * *' },
  options: { attempts: 3 },
  handler: (data, { services }) =>
    dispatchReorderSuggestions(services, data?.now ? new Date(data.now) : now()),
});
