import { defineModule } from '../../core/module.js';
import { companiesRouter } from './routes.js';

/** Companies (OP-34, feature `crm.core`): conditions, NIF, contact, negotiated rate plan, credit ceiling. */
export const companiesModule = defineModule({
  key: 'companies',
  router: { t: companiesRouter },
  features: ['crm.core'],
});
