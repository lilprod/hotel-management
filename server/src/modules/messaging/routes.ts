import { MESSAGE_FILE_TYPES, MESSAGING_LIMITS } from '@hm/shared';
import { createModuleRouter } from '../../core/router.js';
import { can } from '../../http/helpers.js';
import { upload } from '../../lib/upload.js';
import { withRCtx } from '../reservations/context.js';
import {
  addMembersBody,
  createConversationBody,
  editMessageBody,
  idParams,
  listConversationsQuery,
  listMessagesQuery,
  memberParams,
  peopleQuery,
  renameBody,
  sendMessageBody,
} from './schemas.js';
import * as service from './service.js';

const fileUpload = upload({
  mimeTypes: MESSAGE_FILE_TYPES,
  maxBytes: MESSAGING_LIMITS.fileMaxBytes,
});

/**
 * Internal messaging on the staff surface `/api/v1/t/messaging`. Included in every plan (no
 * feature gate); a user only ever sees the conversations they belong to (404 otherwise).
 */
export const messagingRouter = createModuleRouter()
  .route({
    method: 'get',
    path: '/conversations',
    summary: 'My conversations: last message, unread count, search (name, department, text)',
    middleware: [can('messaging.read')],
    request: { query: listConversationsQuery },
    handler: (req) => withRCtx(req, (ctx) => service.listConversations(ctx, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/conversations',
    summary: 'Open the direct conversation with a colleague (unique per pair) or create a group',
    middleware: [can('messaging.send')],
    request: { body: createConversationBody },
    status: 201,
    handler: (req) => withRCtx(req, (ctx) => service.createConversation(ctx, req.valid.body)),
  })
  .route({
    method: 'get',
    path: '/unread',
    summary: 'Total of unread messages (navigation badge)',
    middleware: [can('messaging.read')],
    handler: (req) => withRCtx(req, (ctx) => service.unreadSummary(ctx)),
  })
  .route({
    method: 'get',
    path: '/people',
    summary: 'Active colleagues to write to or mention',
    middleware: [can('messaging.read')],
    request: { query: peopleQuery },
    handler: (req) => withRCtx(req, (ctx) => service.people(ctx, req.valid.query)),
  })
  .route({
    method: 'get',
    path: '/conversations/:id',
    summary: 'A conversation of mine with its members',
    middleware: [can('messaging.read')],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => service.getConversation(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/conversations/:id',
    summary: 'Rename a group (messaging.manage)',
    middleware: [can('messaging.manage')],
    request: { params: idParams, body: renameBody },
    handler: (req) =>
      withRCtx(req, (ctx) => service.renameConversation(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/conversations/:id/members',
    summary: 'Add members to a group or a department conversation (messaging.manage)',
    middleware: [can('messaging.manage')],
    request: { params: idParams, body: addMembersBody },
    handler: (req) =>
      withRCtx(req, (ctx) => service.addMembers(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/conversations/:id/members/:userId',
    summary: 'Remove a member added by hand (messaging.manage); department members follow HR',
    middleware: [can('messaging.manage')],
    request: { params: memberParams },
    handler: (req) =>
      withRCtx(req, (ctx) =>
        service.removeMember(ctx, req.valid.params.id, req.valid.params.userId),
      ),
  })
  .route({
    method: 'get',
    path: '/conversations/:id/messages',
    summary: 'Messages of a conversation, newest page first by cursor (`before`), with read marks',
    middleware: [can('messaging.read')],
    request: { params: idParams, query: listMessagesQuery },
    handler: (req) =>
      withRCtx(req, (ctx) => service.listMessages(ctx, req.valid.params.id, req.valid.query)),
  })
  .route({
    method: 'post',
    path: '/conversations/:id/messages',
    summary: 'Send a message (text without HTML, up to 5 uploaded files, mentions)',
    middleware: [can('messaging.send')],
    request: { params: idParams, body: sendMessageBody },
    status: 201,
    handler: (req) =>
      withRCtx(req, (ctx) => service.sendMessage(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'post',
    path: '/conversations/:id/attachments',
    summary: 'Upload an image or PDF (5 MB) to attach to a message of the conversation',
    middleware: [can('messaging.send'), fileUpload],
    request: { params: idParams },
    status: 201,
    handler: (req) =>
      withRCtx(req, (ctx) => service.uploadAttachment(ctx, req.valid.params.id, req.file)),
  })
  .route({
    method: 'post',
    path: '/conversations/:id/read',
    summary: 'Mark the conversation as read',
    middleware: [can('messaging.read')],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => service.markRead(ctx, req.valid.params.id)),
  })
  .route({
    method: 'patch',
    path: '/messages/:id',
    summary: 'Edit my message (short window)',
    middleware: [can('messaging.send')],
    request: { params: idParams, body: editMessageBody },
    handler: (req) =>
      withRCtx(req, (ctx) => service.editMessage(ctx, req.valid.params.id, req.valid.body)),
  })
  .route({
    method: 'delete',
    path: '/messages/:id',
    summary: 'Delete my message (logical: the content is no longer served, audit kept)',
    middleware: [can('messaging.send')],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => service.deleteMessage(ctx, req.valid.params.id)),
  })
  .route({
    method: 'get',
    path: '/attachments/:id/url',
    summary: 'Signed URL (5 minutes) of an attachment of one of my conversations',
    middleware: [can('messaging.read')],
    request: { params: idParams },
    handler: (req) => withRCtx(req, (ctx) => service.attachmentUrl(ctx, req.valid.params.id)),
  });
