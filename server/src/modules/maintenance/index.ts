import { defineModule } from '../../core/module.js';
import { MAINTENANCE_EVENTS } from './events.js';
import { preventiveMaintenanceJob, preventiveTickJob } from './jobs.js';
import { maintenanceRouter } from './routes.js';
import { maintenanceSettings } from './settings.js';

export { MAINTENANCE_EVENTS } from './events.js';
export { returnToService, putOutOfService } from './blocks.js';
export { setOpsStorage } from './files.js';
export {
  preventiveMaintenanceJob,
  preventiveTickJob,
  runPreventiveTick,
  preventiveJobId,
} from './jobs.js';
export { generatePreventive, nextDueAfter, advanceDue, addMonths } from './preventive.js';
export {
  createRequest,
  linkGuestRequest,
  setPartsConsumer,
  type PartsConsumer,
  type PartLine,
  completeWorkOrder,
  REQUEST_TRANSITIONS,
} from './service.js';
export { maintenanceSettings } from './settings.js';

/**
 * Maintenance (OP-80…OP-83): requests, work orders, history, outages (room blocks), preventive
 * plans and the daily `preventive-maintenance` job. Urgent requests are pushed in real time.
 */
export const maintenanceModule = defineModule({
  key: 'maintenance',
  router: { t: maintenanceRouter },
  permissions: [
    'maintenance.read',
    'maintenance.create',
    'maintenance.update',
    'maintenance.assign',
    'maintenance.preventive.manage',
    'assets.read',
    'assets.manage',
  ],
  features: ['lodging.core', 'maintenance.preventive'],
  jobs: [preventiveMaintenanceJob, preventiveTickJob],
  events: [
    { type: MAINTENANCE_EVENTS.urgent, realtime: 'department' },
    { type: MAINTENANCE_EVENTS.requestCreated, realtime: 'department' },
    { type: MAINTENANCE_EVENTS.requestUpdated, realtime: 'department' },
    { type: MAINTENANCE_EVENTS.workOrderUpdated, realtime: 'department' },
  ],
  settings: Object.values(maintenanceSettings),
});
