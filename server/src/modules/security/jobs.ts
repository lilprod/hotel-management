import type { Services } from '../../core/container.js';
import { defineJob, enqueue } from '../../jobs/context.js';
import type { QueueFactory } from '../../jobs/queue.js';
import { reencryptAll } from './reencrypt.js';
import { syncSystemRoles, systemRolesVersion } from './role-sync.js';

export const SECURITY_QUEUE = 'security';

/** Re-encryption of every sensitive field under the current data key (idempotent). */
export const reencryptJob = defineJob<Record<string, never>>({
  name: 'data-reencrypt',
  queue: SECURITY_QUEUE,
  tenantScoped: false,
  options: { attempts: 3 },
  handler: (_d, { services }) => reencryptAll(services),
});

/** System roles of every tenant aligned on `SYSTEM_ROLE_PERMISSIONS` (idempotent). */
export const systemRolesSyncJob = defineJob<{ tenantIds?: string[] }>({
  name: 'system-roles-sync',
  queue: SECURITY_QUEUE,
  tenantScoped: false,
  options: { attempts: 3 },
  handler: (d, { services }) =>
    syncSystemRoles(services, d?.tenantIds ? { tenantIds: d.tenantIds } : {}),
});

/**
 * Worker start-up: one role sync per mapping version (job id = hash of the mapping, so several
 * workers or restarts enqueue it once) and one re-encryption pass per key set.
 */
export async function enqueueStartupSecurityJobs(services: Services, queues: QueueFactory) {
  await enqueue(
    queues,
    systemRolesSyncJob,
    {},
    { jobId: `system-roles-sync__${systemRolesVersion()}` },
  );
  await enqueue(
    queues,
    reencryptJob,
    {},
    {
      jobId: `data-reencrypt__v${services.cipher.currentKeyId}__${services.cipher.keyIds().join('-')}`,
    },
  );
}
