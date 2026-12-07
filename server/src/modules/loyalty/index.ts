import { defineModule } from '../../core/module.js';
import { loyaltyExpiryDispatchJob, loyaltyExpiryJob } from './jobs.js';
import { loyaltyRouter } from './routes.js';
import { loyaltySettings } from './tier-discount.js';

export {
  earnForInvoice,
  planRedemption,
  reverseForCreditNote,
  reverseRedemption,
  runExpiry,
  writeRedemption,
  type RedemptionPlan,
} from './service.js';
export {
  dispatchLoyaltyExpiry,
  loyaltyExpiryDispatchJob,
  loyaltyExpiryJob,
  LOYALTY_QUEUE,
} from './jobs.js';
export * as loyaltyRules from './rules.js';
export { installLoyaltyHooks, loyaltySettings } from './tier-discount.js';

/**
 * Loyalty (OP-31, L9b): program and tiers, immutable points ledger, earning at invoice issue,
 * proportional reversal on credit notes, points as a folio payment, FIFO expiry (daily job),
 * tiers and VIP status, accounting report. Feature `loyalty` (MEDIUM and PREMIUM plans).
 */
export const loyaltyModule = defineModule({
  key: 'loyalty',
  router: { t: loyaltyRouter },
  permissions: ['loyalty.read', 'loyalty.manage', 'loyalty.adjust'],
  features: ['loyalty'],
  settings: Object.values(loyaltySettings),
  jobs: [loyaltyExpiryJob, loyaltyExpiryDispatchJob],
});
