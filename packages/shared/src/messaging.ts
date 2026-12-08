/** Internal messaging and notification centre (L10b, OP-44). Shared by the server and the client. */

export const MESSAGING_LIMITS = {
  /** Characters of a message (plain text, no HTML). */
  bodyMax: 4000,
  attachmentsPerMessage: 5,
  fileMaxBytes: 5_000_000,
  /** The author may edit a message during this window. */
  editWindowMinutes: 15,
  /** Messages a user may send per minute (all conversations). */
  sendsPerMinute: 30,
  titleMax: 80,
  groupMembersMax: 100,
  mentionsMax: 20,
} as const;

export const MESSAGE_FILE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;

export const CONVERSATION_TYPES = ['DIRECT', 'DEPARTMENT', 'GROUP'] as const;
export type ConversationKind = (typeof CONVERSATION_TYPES)[number];

export const NOTIFICATION_CHANNELS = ['in_app', 'email', 'sms'] as const;
export type NotificationChannelKey = (typeof NOTIFICATION_CHANNELS)[number];

export interface NotificationTypeDef {
  type: string;
  group: 'tasks' | 'hr' | 'maintenance' | 'portal' | 'messaging';
}

/** Types of the bell (in-app) notifications; the preferences page lists exactly these. */
export const NOTIFICATION_TYPES: readonly NotificationTypeDef[] = [
  { type: 'tasks.assigned', group: 'tasks' },
  { type: 'tasks.department_assigned', group: 'tasks' },
  { type: 'tasks.status_changed', group: 'tasks' },
  { type: 'tasks.commented', group: 'tasks' },
  { type: 'hr.schedule_published', group: 'hr' },
  { type: 'hr.shift_changed', group: 'hr' },
  { type: 'hr.leave_requested', group: 'hr' },
  { type: 'hr.leave_decided', group: 'hr' },
  { type: 'maintenance.urgent', group: 'maintenance' },
  { type: 'portal.booking_created', group: 'portal' },
  { type: 'portal.deposit_declared', group: 'portal' },
  { type: 'portal.booking_request', group: 'portal' },
  { type: 'portal.guest_request', group: 'portal' },
  { type: 'portal.contact_message', group: 'portal' },
  { type: 'messaging.mention', group: 'messaging' },
];

/** Channels enabled when the user never saved a preference for a type. */
export const DEFAULT_NOTIFICATION_CHANNELS: readonly NotificationChannelKey[] = ['in_app'];

/** Safe links of a message: http(s) only, never script or data URLs. */
export function messageLinks(body: string): { start: number; end: number; url: string }[] {
  const out: { start: number; end: number; url: string }[] = [];
  const re = /https?:\/\/[^\s<>"'`]+/gi;
  for (const m of body.matchAll(re)) {
    const trimmed = m[0].replace(/[.,;:!?)\]]+$/, '');
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    } catch {
      continue;
    }
    out.push({ start: m.index, end: m.index + trimmed.length, url: trimmed });
  }
  return out;
}
