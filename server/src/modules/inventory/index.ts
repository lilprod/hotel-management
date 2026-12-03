import { defineModule } from '../../core/module.js';
import { INVENTORY_EVENTS } from './events.js';
import { reorderSuggestionsDispatchJob, reorderSuggestionsJob } from './jobs.js';
import { inventoryRouter } from './routes.js';
import { inventorySettings } from './settings.js';

export { INVENTORY_EVENTS, INVENTORY_DEPARTMENT } from './events.js';
export { installInventoryHooks } from './hooks.js';
export {
  dispatchReorderSuggestions,
  reorderSuggestionsDispatchJob,
  reorderSuggestionsJob,
  INVENTORY_QUEUE,
} from './jobs.js';
export { computeSuggestion } from './reorder.js';

/**
 * Stocks (L12): items and units, stores and levels, immutable movements with weighted average
 * cost, recipes consumed at send-to-kitchen, maintenance parts, suppliers and purchase orders,
 * reorder suggestions (daily job), physical inventories, minibar (EX-32) and reports.
 */
export const inventoryModule = defineModule({
  key: 'inventory',
  router: { t: inventoryRouter },
  permissions: [
    'inventory.read',
    'inventory.manage',
    'inventory.consume',
    'inventory.adjust',
    'inventory.purchase_orders.manage',
  ],
  features: ['inventory'],
  settings: Object.values(inventorySettings),
  jobs: [reorderSuggestionsJob, reorderSuggestionsDispatchJob],
  events: Object.values(INVENTORY_EVENTS).map((type) => ({
    type,
    realtime: 'department' as const,
  })),
});
