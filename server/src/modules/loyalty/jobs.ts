import { runWithTenant } from '@hm/database';
import type { Services } from '../../core/container.js';
import { defineJob, enqueueForTenant } from '../../jobs/context.js';
import { now, queuesOf, systemCtx } from '../reservations/context.js';
import { runExpiry } from './service.js';

export const LOYALTY_QUEUE = 'loyalty';

export interface ExpiryData {
  tenantId: string;
  /** ISO instant (tests / replays); defaults to the clock. */
  now?: string;
}

/** `loyalty-expiry` (one tenant): expires the due lots (FIFO) and recomputes the tiers. */
export const loyaltyExpiryJob = defineJob<ExpiryData>({
  name: 'loyalty-expiry',
  queue: LOYALTY_QUEUE,
  options: { attempts: 3 },
  handler: (data, { services, tenantId }) =>
    runExpiry(systemCtx(services, tenantId!), data.now ? new Date(data.now) : now()),
});

/**
 * Daily dispatcher (BullMQ job scheduler, never node-cron): one `loyalty-expiry` job per tenant
 * having an active program and the `loyalty` feature. The job id carries the day, so a replayed
 * dispatch enqueues each tenant once per day.
 */
export async function dispatchLoyaltyExpiry(services: Services, at: Date = now()) {
  const programs = await services.admin.loyaltyProgram.findMany({
    where: { isActive: true },
    select: { tenantId: true },
  });
  const day = at.toISOString().slice(0, 10);
  const enqueued: string[] = [];
  for (const { tenantId } of programs) {
    if (!(await services.entitlements.has(tenantId, 'loyalty'))) continue;
    await runWithTenant(tenantId, () =>
      enqueueForTenant(
        queuesOf(services),
        loyaltyExpiryJob,
        { now: at.toISOString() },
        {
          jobId: `loyalty-expiry__${tenantId}__${day}`,
        },
      ),
    );
    enqueued.push(tenantId);
  }
  return { enqueued };
}

export const loyaltyExpiryDispatchJob = defineJob<{ now?: string }>({
  name: 'loyalty-expiry-dispatch',
  queue: LOYALTY_QUEUE,
  tenantScoped: false,
  repeat: { pattern: '23 1 * * *' },
  options: { attempts: 3 },
  handler: (data, { services }) =>
    dispatchLoyaltyExpiry(services, data?.now ? new Date(data.now) : now()),
});
