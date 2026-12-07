import { defineModule } from '../../core/module.js';
import { lostFoundReviewJob, lostFoundTickJob } from './jobs.js';
import { lostFoundRouter } from './routes.js';

export { declare, dispose, giveBack, claim } from './service.js';
export {
  lostFoundReviewJob,
  lostFoundTickJob,
  reviewLostFound,
  runLostFoundTick,
  reviewJobId,
  DUE_ACTION,
} from './jobs.js';

/**
 * Lost & found (EX-33): register, photos, storage place, restitution, disposal, journal; a daily
 * job marks the items past their retention delay "to process" and notifies the managers.
 */
export const lostFoundModule = defineModule({
  key: 'lost-found',
  router: { t: lostFoundRouter },
  permissions: ['lost_found.read', 'lost_found.declare', 'lost_found.manage'],
  features: ['lodging.core'],
  jobs: [lostFoundReviewJob, lostFoundTickJob],
});
