import type { Services } from '../../core/container.js';
import { defineJob } from '../../jobs/context.js';
import { systemCtx, now, queuesOf } from '../reservations/context.js';
import { generatePreventive } from './preventive.js';

export const MAINTENANCE_QUEUE = 'maintenance';
export const PREVENTIVE_FEATURE = 'maintenance.preventive';

export interface PreventiveData {
  tenantId: string;
  /** ISO instant (tests / replays); defaults to the clock. */
  now?: string;
}

/**
 * `preventive-maintenance` (per tenant): generates the work orders of the due preventive plans.
 * Skipped when the subscription no longer includes `maintenance.preventive`. Idempotent.
 */
export const preventiveMaintenanceJob = defineJob<PreventiveData>({
  name: 'preventive-maintenance',
  queue: MAINTENANCE_QUEUE,
  options: { attempts: 3 },
  handler: async (data, { services, tenantId }) => {
    if (!(await services.entitlements.has(tenantId!, PREVENTIVE_FEATURE)))
      return { skipped: 'FEATURE_NOT_IN_PLAN' as const };
    return generatePreventive(
      systemCtx(services, tenantId!),
      data.now ? new Date(data.now) : now(),
    );
  },
});

export interface TickData {
  now?: string;
}

/** Day key used in job ids: one preventive job per tenant and calendar day (UTC). */
export const preventiveJobId = (tenantId: string, at: Date) =>
  `preventive-${tenantId}-${at.toISOString().slice(0, 10)}`;

/**
 * `preventive-maintenance-tick` (platform, daily): enqueues `preventive-maintenance` for every
 * tenant that has active plans. The job id carries the tenant and the day, so a replayed tick
 * enqueues nothing twice.
 */
export async function runPreventiveTick(services: Services, at: Date = now()) {
  const tenants = await services.admin.preventivePlan.groupBy({
    by: ['tenantId'],
    where: { isActive: true },
  });
  const queue = queuesOf(services).queue(MAINTENANCE_QUEUE);
  for (const t of tenants)
    await queue.add(
      preventiveMaintenanceJob.name,
      { tenantId: t.tenantId, now: at.toISOString() },
      { ...preventiveMaintenanceJob.options, jobId: preventiveJobId(t.tenantId, at) },
    );
  return { tenants: tenants.length };
}

export const preventiveTickJob = defineJob<TickData>({
  name: 'preventive-maintenance-tick',
  queue: MAINTENANCE_QUEUE,
  tenantScoped: false,
  repeat: { pattern: '15 2 * * *' },
  options: { attempts: 3 },
  handler: (data, { services }) =>
    runPreventiveTick(services, data?.now ? new Date(data.now) : now()),
});
