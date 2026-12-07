import { defineModule } from '../../core/module.js';
import { centerRouter, smsAdminRouter } from './center-routes.js';
import { NOTICE_EVENTS } from './center.js';
import { sendExternalNotice } from './external.js';
import { deliverJob, pdfRenderJob } from './jobs.js';
import { notificationSettings } from './settings.js';

export { overrideNotificationDeps } from './deps.js';
export { createNotifier, notify, NOTIFY_CHANNELS } from './service.js';
export type { NotifyInput, NotifyResult, NotifyChannel, Notifier, Recipient } from './service.js';
export { renderPdf, enqueuePdf, deliverJob, pdfRenderJob, resolveProvider } from './jobs.js';
export type { RenderPdfInput, RenderedPdf } from './jobs.js';
export { notificationSettings } from './settings.js';
export { createNotices, channelsFor, NOTICE_EVENTS } from './center.js';
export type { InAppNotice } from './center.js';

/**
 * Notification pipeline (e-mail / SMS / WhatsApp / in-app), PDF rendering workers and the
 * notification centre (bell + preferences, L10b) on `/api/v1/t/notifications`.
 */
export const notificationsModule = defineModule({
  key: 'notifications',
  router: { t: centerRouter, admin: smsAdminRouter },
  permissions: ['messaging.read'],
  jobs: [deliverJob, pdfRenderJob],
  settings: Object.values(notificationSettings),
  events: [
    { type: NOTICE_EVENTS.created, realtime: 'user' },
    { type: NOTICE_EVENTS.external, handler: sendExternalNotice },
  ],
});
