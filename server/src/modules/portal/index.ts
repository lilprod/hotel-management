import { defineModule } from '../../core/module.js';
import { portalBell } from './bell.js';
import { PORTAL_EVENTS } from './events.js';
import { bookingsRouter, contactRouter, deskRouter, meRouter, siteRouter } from './routes.js';
import { portalSettings } from './settings.js';

export { PORTAL_EVENTS } from './events.js';
export { portalSettings } from './settings.js';

/**
 * Customer portal (L15, PC-01 to PC-07). Public storefront, online booking (`portal.booking`),
 * signed-in guest area (`/me`, always scoped to the guest of the token) and the reception desk.
 */
export const portalSiteModule = defineModule({
  key: 'portal-site',
  basePath: '/site',
  auth: 'optional',
  router: { portal: siteRouter },
  settings: Object.values(portalSettings),
});

export const portalBookingsModule = defineModule({
  key: 'portal-bookings',
  basePath: '/bookings',
  auth: 'optional',
  router: { portal: bookingsRouter },
  features: ['portal.booking'],
});

/** `/api/v1/portal/contact` — public contact form of the storefront (every plan). */
export const portalContactModule = defineModule({
  key: 'portal-contact',
  basePath: '/contact',
  auth: 'optional',
  router: { portal: contactRouter },
});

export const portalMeModule = defineModule({
  key: 'portal-me',
  basePath: '/me',
  auth: 'required',
  router: { portal: meRouter },
});

export const portalDeskModule = defineModule({
  key: 'portal',
  router: { t: deskRouter },
  permissions: ['portal.read', 'portal.manage'],
  features: ['portal.booking'],
  events: [
    { type: PORTAL_EVENTS.bookingCreated, realtime: 'department', handler: portalBell },
    { type: PORTAL_EVENTS.depositDeclared, realtime: 'department', handler: portalBell },
    { type: PORTAL_EVENTS.requestCreated, realtime: 'department', handler: portalBell },
    { type: PORTAL_EVENTS.guestRequestCreated, realtime: 'department', handler: portalBell },
    { type: PORTAL_EVENTS.dataRequestCreated, realtime: 'department' },
    { type: PORTAL_EVENTS.contactMessageCreated, realtime: 'department', handler: portalBell },
    { type: PORTAL_EVENTS.guestRequestUpdated, realtime: 'guest' },
  ],
});
