import { defineModule } from '../../core/module.js';
import { RESTAURANT_EVENTS } from './events.js';
import { restaurantRouter } from './routes.js';

export { RESTAURANT_EVENTS, RESTAURANT_DEPARTMENT } from './events.js';
export { setMenuAvailabilityProvider } from './menu.js';
export type { AvailabilityProvider, AvailabilityProbe } from './menu.js';
export { setOrderStockHook } from './stock-hook.js';
export type { OrderStockHook, StockLine, StockOrderRef } from './stock-hook.js';

/**
 * Restaurant points of sale (L11): outlets, floor plan, menu, orders and kitchen, room charge
 * or immediate payment, discounts / comps / voids (OP-54), table reservations and reports.
 */
export const restaurantModule = defineModule({
  key: 'restaurant',
  router: { t: restaurantRouter },
  permissions: [
    'restaurant.orders.read',
    'restaurant.orders.create',
    'restaurant.orders.update',
    'restaurant.outlets.manage',
    'restaurant.tables.manage',
    'restaurant.menu.manage',
    'restaurant.reservations.manage',
    'restaurant.discounts.apply',
    'restaurant.comps.apply',
    'restaurant.reports.read',
    'pos.pay',
    'pos.void',
  ],
  features: ['restaurant'],
  events: Object.values(RESTAURANT_EVENTS).map((type) => ({
    type,
    realtime: 'department' as const,
  })),
});
