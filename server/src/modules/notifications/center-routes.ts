import { createModuleRouter } from '../../core/router.js';
import { can } from '../../http/helpers.js';
import { recordAudit } from '../../middleware/audit.js';
import { platformRole } from '../../middleware/platform-guard.js';
import { getSmsSettings, saveSmsSettings, smsSettingsBody } from './sms-settings.js';
import { withCtx } from '../property/common.js';
import * as center from './center-service.js';

/**
 * Notification centre on `/api/v1/t/notifications`: the signed-in user's own bell. Not gated by a
 * plan feature (every plan); `messaging.read` is the permission carried by every staff role.
 */
export const centerRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/',
    summary: 'My notifications (newest first, cursor) with the unread count',
    middleware: [can('messaging.read')],
    request: { query: center.listQuery },
    handler: (req) => withCtx(req, (ctx) => center.listNotifications(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/unread-count',
    summary: 'Unread notifications of the bell',
    middleware: [can('messaging.read')],
    handler: (req) => withCtx(req, async (ctx) => ({ unread: await center.unreadCount(ctx) })),
  })
  .route({
    method: 'get',
    path: '/preferences',
    summary: 'My notification preferences per type (channels in_app, email, sms)',
    middleware: [can('messaging.read')],
    handler: (req) => withCtx(req, (ctx) => center.getPreferences(ctx)),
  })
  .route({
    method: 'put',
    path: '/preferences',
    summary: 'Save my notification preferences',
    middleware: [can('messaging.read')],
    request: { body: center.preferencesBody },
    handler: (req) => withCtx(req, (ctx) => center.setPreferences(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/sms-settings',
    summary: 'SMS adapter of the establishment (token masked ••••1234, never returned)',
    middleware: [can('settings.manage')],
    handler: (req) => getSmsSettings(req.services, { kind: 'tenant', tenantId: req.tenant!.id }),
  })
  .route({
    method: 'put',
    path: '/sms-settings',
    summary: 'Save the SMS adapter (token encrypted at rest; omit it to keep the stored one)',
    middleware: [can('settings.manage')],
    request: { body: smsSettingsBody },
    handler: async (req) => {
      const out = await saveSmsSettings(
        req.services,
        { kind: 'tenant', tenantId: req.tenant!.id },
        req.valid.body,
      );
      recordAudit(req, {
        action: 'settings.sms.update',
        entity: 'setting',
        entityId: 'notifications.sms_http',
        before: out.audit.before,
        after: out.audit.after,
      });
      return out.view;
    },
  })
  .route({
    method: 'post',
    path: '/read-all',
    summary: 'Mark every notification as read',
    middleware: [can('messaging.read')],
    handler: (req) => withCtx(req, (ctx) => center.markAllRead(ctx)),
  })
  .route({
    method: 'post',
    path: '/:id/read',
    summary: 'Mark a notification as read (own notifications only, else 404)',
    middleware: [can('messaging.read')],
    request: { params: center.idParams },
    handler: (req) => withCtx(req, (ctx) => center.markRead(ctx, req.valid.params.id)),
  });

/** `/api/v1/admin/notifications`: the platform SMS aggregator (fallback of every tenant). */
export const smsAdminRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/sms-settings',
    tags: ['platform: notifications'],
    summary: 'Platform SMS adapter (token masked ••••1234, never returned)',
    middleware: [platformRole()],
    handler: (req) => getSmsSettings(req.services, { kind: 'platform' }),
  })
  .route({
    method: 'put',
    path: '/sms-settings',
    tags: ['platform: notifications'],
    summary: 'Save the platform SMS adapter (token encrypted at rest)',
    middleware: [platformRole()],
    request: { body: smsSettingsBody },
    handler: async (req) => {
      const out = await saveSmsSettings(req.services, { kind: 'platform' }, req.valid.body);
      recordAudit(req, {
        action: 'platform.settings.sms.update',
        entity: 'platform_setting',
        entityId: 'notifications.sms_http',
        before: out.audit.before,
        after: out.audit.after,
      });
      return out.view;
    },
  });
