import { defineModule } from '../../core/module.js';
import { importRunJob, importsPurgeDispatchJob, importsPurgeJob } from './jobs.js';
import { importsRouter } from './routes.js';
import { EVENT_PROGRESS } from './runner.js';
import { importSettings } from './settings.js';

export { importSettings } from './settings.js';
export { EVENT_PROGRESS } from './runner.js';

/**
 * Data import (EX-20): wizard (type, CSV / XLSX file, column mapping, validation, execution with
 * progress, report), always through the business services, with simulation, external keys,
 * resumable batches and an immutable history.
 */
export const importsModule = defineModule({
  key: 'imports',
  router: { t: importsRouter },
  permissions: ['imports.run', 'imports.read'],
  settings: Object.values(importSettings),
  jobs: [importRunJob, importsPurgeJob, importsPurgeDispatchJob],
  events: [{ type: EVENT_PROGRESS, realtime: 'user' }],
});
