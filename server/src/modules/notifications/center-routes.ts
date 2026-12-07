import { createModuleRouter } from '../../core/router.js';
import { can } from '../../http/helpers.js';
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
