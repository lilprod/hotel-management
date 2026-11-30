import { defineModule } from '../../core/module.js';
import { lostFoundRouter } from './routes.js';

export { declare, dispose, giveBack, claim } from './service.js';

/** Lost & found (EX-33): register, photos, storage place, restitution, disposal, journal. */
export const lostFoundModule = defineModule({
  key: 'lost-found',
  router: { t: lostFoundRouter },
  permissions: ['lost_found.read', 'lost_found.declare', 'lost_found.manage'],
  features: ['lodging.core'],
});
