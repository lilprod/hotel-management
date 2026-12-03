import { defineModule } from '../../core/module.js';
import { activitiesRouter } from './activities-routes.js';
import { ACTIVITY_EVENTS, SPA_EVENTS } from './events.js';
import { spaRemindersDispatchJob, spaRemindersJob } from './jobs.js';
import { spaRouter } from './routes.js';
import { spaSettings } from './settings.js';

export { ACTIVITY_EVENTS, SPA_EVENTS, SPA_DEPARTMENT, ACTIVITIES_DEPARTMENT } from './events.js';
export { dispatchSpaReminders, sendSpaReminders, spaRemindersJob, SPA_QUEUE } from './jobs.js';
export { setSpaStockHook, type SpaStockHook, type SpaStockRef } from './stock-hook.js';
export { findSlots, checkSlot } from './engine.js';

/**
 * Spa (L13, OP-60 to OP-64): treatments, therapists and rooms with hours and unavailabilities,
 * slot engine (therapist AND room free, preparation / cleaning included, GiST exclusion in the
 * database), appointments with EX-44 alerts, reminders, settlement, treatment records, packages
 * and reports.
 */
export const spaModule = defineModule({
  key: 'spa',
  router: { t: spaRouter },
  permissions: [
    'spa.appointments.read',
    'spa.appointments.manage',
    'spa.records.read',
    'spa.records.write',
    'spa.services.manage',
    'spa.packages.manage',
    'spa.reports.read',
  ],
  features: ['spa'],
  settings: Object.values(spaSettings),
  jobs: [spaRemindersJob, spaRemindersDispatchJob],
  events: Object.values(SPA_EVENTS).map((type) => ({ type, realtime: 'department' as const })),
});

/** Activities (L13, OP-65): catalogue, slots with capacity and guide, bookings per participant. */
export const activitiesModule = defineModule({
  key: 'activities',
  router: { t: activitiesRouter },
  permissions: [
    'activities.read',
    'activities.manage',
    'activities.bookings.manage',
    'activities.reports.read',
  ],
  features: ['activities'],
  events: Object.values(ACTIVITY_EVENTS).map((type) => ({ type, realtime: 'department' as const })),
});
