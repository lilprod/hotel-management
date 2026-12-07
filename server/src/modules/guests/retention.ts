import { runWithTenant } from '@hm/database';
import type { Services } from '../../core/container.js';
import { defineJob, enqueueForTenant } from '../../jobs/context.js';
import { AppError } from '../../lib/errors.js';
import { now, queuesOf, systemCtx, type RCtx } from '../reservations/context.js';
import { anonymizeGuest, retentionCandidates } from './privacy.js';
import { crmSettings } from './settings.js';

/**
 * Automatic anonymization past the retention period (doc 05 §5, loi 2019-014): a daily
 * dispatcher enqueues one `guest-retention` job per tenant having `crm.retention_auto_anonymize`
 * on; the job anonymizes the candidates of `crm.retention_months` (no pending / confirmed /
 * in-house reservation), never a guest whose folios still show a balance due. Every run leaves a
 * report in the tenant audit trail (`crm.retention.run`, counts and ids only, no personal data).
 */
export const CRM_QUEUE = 'crm';
const BATCH = 200;

export interface RetentionReport {
  retentionMonths: number;
  cutoff: string;
  candidates: number;
  anonymized: string[];
  skipped: { balanceDue: string[]; refused: string[] };
  disabled?: true;
}

async function hasBalanceDue(ctx: RCtx, guestId: string): Promise<boolean> {
  const due = await ctx.db.folio.findFirst({
    where: {
      balance: { gt: 0n },
      reservation: {
        OR: [
          { bookerGuestId: guestId },
          { reservationRooms: { some: { reservationGuests: { some: { guestId } } } } },
        ],
      },
    },
    select: { id: true },
  });
  return !!due;
}

export async function runRetention(ctx: RCtx): Promise<RetentionReport> {
  const enabled = await ctx.services.settings.get(crmSettings.autoAnonymize, {
    tenantId: ctx.tenantId,
  });
  const found = await retentionCandidates(ctx, { limit: BATCH });
  const report: RetentionReport = {
    retentionMonths: found.retentionMonths,
    cutoff: found.cutoff,
    candidates: found.items.length,
    anonymized: [],
    skipped: { balanceDue: [], refused: [] },
  };
  if (!enabled) return { ...report, disabled: true };
  for (const c of found.items) {
    if (await hasBalanceDue(ctx, c.id)) {
      report.skipped.balanceDue.push(c.id);
      continue;
    }
    try {
      await anonymizeGuest(ctx, c.id);
      report.anonymized.push(c.id);
    } catch (err) {
      // Active reservation appeared meanwhile, merged-away profile…: left for the staff.
      if (!(err instanceof AppError)) throw err;
      report.skipped.refused.push(c.id);
    }
  }
  await ctx.audit({
    action: 'crm.retention.run',
    entity: 'guest',
    after: {
      retentionMonths: report.retentionMonths,
      cutoff: report.cutoff,
      candidates: report.candidates,
      anonymized: report.anonymized,
      skipped: report.skipped,
    },
  });
  ctx.services.logger.info('guest retention run', {
    tenantId: ctx.tenantId,
    anonymized: report.anonymized.length,
    balanceDue: report.skipped.balanceDue.length,
    refused: report.skipped.refused.length,
  });
  return report;
}

export const guestRetentionJob = defineJob<{ tenantId: string }>({
  name: 'guest-retention',
  queue: CRM_QUEUE,
  options: { attempts: 2 },
  handler: (_d, { services, tenantId }) => runRetention(systemCtx(services, tenantId!)),
});

/** Daily dispatcher: one job per tenant with the automatic anonymization on (job id per day). */
export async function dispatchRetention(services: Services, at: Date = now()) {
  const tenants = await services.admin.tenant.findMany({ select: { id: true } });
  const day = at.toISOString().slice(0, 10);
  const enqueued: string[] = [];
  for (const { id: tenantId } of tenants) {
    if (!(await services.settings.get(crmSettings.autoAnonymize, { tenantId }))) continue;
    await runWithTenant(tenantId, () =>
      enqueueForTenant(
        queuesOf(services),
        guestRetentionJob,
        {},
        {
          jobId: `guest-retention__${tenantId}__${day}`,
        },
      ),
    );
    enqueued.push(tenantId);
  }
  return { enqueued };
}

export const guestRetentionDispatchJob = defineJob<{ now?: string }>({
  name: 'guest-retention-dispatch',
  queue: CRM_QUEUE,
  tenantScoped: false,
  repeat: { pattern: '47 2 * * *' },
  options: { attempts: 3 },
  handler: (d, { services }) => dispatchRetention(services, d?.now ? new Date(d.now) : now()),
});
