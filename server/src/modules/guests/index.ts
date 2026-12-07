import { defineModule } from '../../core/module.js';
import { guestsRouter } from './routes.js';
import { crmSettings } from './settings.js';
import { guestRetentionDispatchJob, guestRetentionJob } from './retention.js';

export { insertGuest, loadGuest, toGuest } from './service.js';
export { encryptIdNumber, decryptIdNumber } from './crypto.js';
export { alertsOf, loadAlerts, NO_ALERTS } from './alerts.js';
export { MERGE_REPOINT, MERGE_SELF, MERGE_SPECIAL } from './merge.js';
export { crmSettings } from './settings.js';
export { dispatchRetention, runRetention } from './retention.js';

/**
 * Guest file and CRM (OP-30, OP-32, OP-33; EX-44, EX-45, EX-56): search, profile 360, preferences,
 * communication journal, consents, personal data (export, anonymization, retention), duplicate
 * detection and merge, blacklist. The lodging basics (search, create, update) need `lodging.core`;
 * the CRM routes need `crm.core`.
 */
export const guestsModule = defineModule({
  key: 'guests',
  router: { t: guestsRouter },
  permissions: [
    'guests.read',
    'guests.create',
    'guests.update',
    'guests.merge',
    'guests.export',
    'guests.anonymize',
  ],
  features: ['lodging.core', 'crm.core'],
  settings: Object.values(crmSettings),
  jobs: [guestRetentionJob, guestRetentionDispatchJob],
});
