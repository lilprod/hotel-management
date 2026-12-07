import { defineModule } from '../../core/module.js';
import { fileScanJob, fileScanSweepJob } from './file-scan.js';
import { reencryptJob, systemRolesSyncJob } from './jobs.js';

export {
  assertFileServable,
  assertKeyServable,
  assertServable,
  isServable,
  overrideFileScanDeps,
  queueFileScan,
  scanFile,
  sweepPendingFiles,
} from './file-scan.js';
export { reencryptAll } from './reencrypt.js';
export { syncSystemRoles, systemRolesVersion } from './role-sync.js';
export { enqueueStartupSecurityJobs } from './jobs.js';

/**
 * Security jobs (FIX-8a): antivirus scan of uploads, data-key re-encryption, system role sync.
 * No route of its own (the download gates live in each module).
 */
export const securityModule = defineModule({
  key: 'security',
  jobs: [fileScanJob, fileScanSweepJob, reencryptJob, systemRolesSyncJob],
});
