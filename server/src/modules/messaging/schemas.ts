import { MESSAGING_LIMITS } from '@hm/shared';
import { z } from 'zod';

const uuid = z.string().uuid();

/** Plain text only: tags are refused (the client renders text nodes, links are detected on read). */
const HTML_RE = /<\/?[a-zA-Z!][^>]*>?/;

/** Control characters (except tab and new line) never reach the thread. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export const messageText = z
  .string()
  .max(MESSAGING_LIMITS.bodyMax)
  .transform((s) => s.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, ''))
  .refine((s) => !HTML_RE.test(s), { message: 'HTML is not allowed in a message' });

export const idParams = z.object({ id: uuid });
export const memberParams = z.object({ id: uuid, userId: uuid });

export const listConversationsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

export const createConversationBody = z.discriminatedUnion('type', [
  z.object({ type: z.literal('DIRECT'), userId: uuid }),
  z.object({
    type: z.literal('GROUP'),
    title: z.string().trim().min(1).max(MESSAGING_LIMITS.titleMax),
    memberIds: z.array(uuid).min(1).max(MESSAGING_LIMITS.groupMembersMax),
  }),
]);

export const renameBody = z.object({
  title: z.string().trim().min(1).max(MESSAGING_LIMITS.titleMax),
});

export const addMembersBody = z.object({
  userIds: z.array(uuid).min(1).max(MESSAGING_LIMITS.groupMembersMax),
});

export const listMessagesQuery = z.object({
  /** Cursor: id of the oldest message already loaded; returns the ones before it. */
  before: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const sendMessageBody = z
  .object({
    body: messageText.default(''),
    fileIds: z.array(uuid).max(MESSAGING_LIMITS.attachmentsPerMessage).default([]),
    mentionIds: z.array(uuid).max(MESSAGING_LIMITS.mentionsMax).default([]),
  })
  .refine((v) => v.body.trim().length > 0 || v.fileIds.length > 0, {
    message: 'A message needs a text or an attachment',
    path: ['body'],
  });

export const editMessageBody = z.object({
  body: messageText.refine((s) => s.trim().length > 0, { message: 'A message cannot be empty' }),
});

export const peopleQuery = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});
