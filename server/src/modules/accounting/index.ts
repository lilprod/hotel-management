import { defineModule } from '../../core/module.js';
import { accountingRouter } from './routes.js';
import { accountingSettings } from './settings.js';

export { assertPeriodOpen, isPeriodLocked } from './lock.js';
export { periodEntries, currentParams, defaultPropertyCode, monthRange } from './common.js';
export { normalizeZipTimestamps, renderXlsx } from './xlsx.js';

/**
 * Accounting (L22a): SYSCOHADA chart of accounts and mappings, journal entries (sales, treasury,
 * purchases, miscellaneous), exports CSV / Excel (EX-50, feature `accounting_export`, Medium+)
 * and monthly closing with period lock (EX-55, every plan).
 */
export const accountingModule = defineModule({
  key: 'accounting',
  router: { t: accountingRouter },
  permissions: [
    'accounting.read',
    'accounting.configure',
    'accounting.export',
    'accounting.close',
    'accounting.reopen',
  ],
  features: ['accounting_export'],
  settings: Object.values(accountingSettings),
});
