import { defineModule } from '../../core/module.js';
import { messagingRouter } from './routes.js';

export { syncDepartmentConversations, syncQuietly, departmentOfUser } from './sync.js';
export { MESSAGE_EVENTS, directKey } from './service.js';

/**
 * Internal messaging (L10b, OP-44): direct, department and group conversations, messages with
 * attachments, read receipts and live delivery over Socket.io (conversation rooms joined by the
 * server after the membership check). Not feature-gated: every plan includes it.
 */
export const messagingModule = defineModule({
  key: 'messaging',
  router: { t: messagingRouter },
  permissions: ['messaging.read', 'messaging.send', 'messaging.manage'],
});
