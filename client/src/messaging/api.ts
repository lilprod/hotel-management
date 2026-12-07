import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import type { NotificationChannelKey } from '@hm/shared';

import { apiClient } from '../auth/session';
import { useSocketEvents } from '../reservations/realtime';

/** Staff messaging + notification centre API (`/api/v1/t/messaging`, `/api/v1/t/notifications`). */

export type ConversationType = 'DIRECT' | 'DEPARTMENT' | 'GROUP';

export interface ConversationMember {
  userId: string;
  name: string;
  active: boolean;
  auto: boolean;
  lastReadAt: string | null;
}

export interface LastMessage {
  id: string;
  senderId: string;
  senderName: string;
  body: string | null;
  deleted: boolean;
  hasAttachments: boolean;
  createdAt: string;
}

export interface Conversation {
  id: string;
  type: ConversationType;
  title: string;
  department: { id: string; code: string; name: string } | null;
  createdBy: string | null;
  createdAt: string;
  lastMessageAt: string | null;
  lastMessage: LastMessage | null;
  unread: number;
  members: ConversationMember[];
}

export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
}

export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  body: string | null;
  deleted: boolean;
  editedAt: string | null;
  createdAt: string;
  mentionIds: string[];
  attachments: Attachment[];
}

export interface MessagePage {
  items: Message[];
  nextCursor: string | null;
  reads: { userId: string; lastReadAt: string | null }[];
}

export interface Person {
  id: string;
  name: string;
  position: string | null;
  department: { code: string; name: string } | null;
}

export interface Notice {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface NoticePage {
  items: Notice[];
  nextCursor: string | null;
  unread: number;
}

export interface Preferences {
  channels: { in_app: boolean; email: boolean; sms: boolean };
  defaults: NotificationChannelKey[];
  items: { type: string; group: string; channels: NotificationChannelKey[] }[];
}

const base = '/messaging';

export const qs = (params: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const msgApi = {
  conversations: (q?: string) =>
    apiClient.get<{ items: Conversation[] }>(`${base}/conversations${qs({ q })}`),
  messages: (id: string, before?: string) =>
    apiClient.get<MessagePage>(`${base}/conversations/${id}/messages${qs({ before, limit: 30 })}`),
  people: (q?: string) => apiClient.get<{ items: Person[] }>(`${base}/people${qs({ q })}`),
  open: (userId: string) =>
    apiClient.post<Conversation>(`${base}/conversations`, { type: 'DIRECT', userId }),
  createGroup: (title: string, memberIds: string[]) =>
    apiClient.post<Conversation>(`${base}/conversations`, { type: 'GROUP', title, memberIds }),
  send: (id: string, body: { body: string; fileIds: string[]; mentionIds: string[] }) =>
    apiClient.post<Message>(`${base}/conversations/${id}/messages`, body),
  upload: (id: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return apiClient.post<Attachment>(`${base}/conversations/${id}/attachments`, fd);
  },
  read: (id: string) => apiClient.post<unknown>(`${base}/conversations/${id}/read`, {}),
  edit: (messageId: string, body: string) =>
    apiClient.patch<Message>(`${base}/messages/${messageId}`, { body }),
  remove: (messageId: string) => apiClient.delete<Message>(`${base}/messages/${messageId}`),
  attachmentUrl: (fileId: string) =>
    apiClient.get<{ id: string; name: string; url: string }>(`${base}/attachments/${fileId}/url`),
  addMembers: (id: string, userIds: string[]) =>
    apiClient.post<Conversation>(`${base}/conversations/${id}/members`, { userIds }),
  removeMember: (id: string, userId: string) =>
    apiClient.delete<Conversation>(`${base}/conversations/${id}/members/${userId}`),
  unread: () => apiClient.get<{ unread: number }>(`${base}/unread`),
};

export const noticeApi = {
  list: (unread = false) =>
    apiClient.get<NoticePage>(
      `/notifications${qs({ limit: 20, unread: unread ? 'true' : undefined })}`,
    ),
  count: () => apiClient.get<{ unread: number }>('/notifications/unread-count'),
  read: (id: string) =>
    apiClient.post<{ id: string; unread: number }>(`/notifications/${id}/read`, {}),
  readAll: () => apiClient.post<{ updated: number; unread: number }>('/notifications/read-all', {}),
  preferences: () => apiClient.get<Preferences>('/notifications/preferences'),
  savePreferences: (items: { type: string; channels: NotificationChannelKey[] }[]) =>
    apiClient.put<Preferences>('/notifications/preferences', { items }),
};

export const msgKeys = {
  conversations: ['messaging', 'conversations'] as const,
  messages: (id: string) => ['messaging', 'messages', id] as const,
  people: ['messaging', 'people'] as const,
  unread: ['messaging', 'unread'] as const,
  notices: ['notifications', 'list'] as const,
  preferences: ['notifications', 'preferences'] as const,
};

/** Total of unread messages (navigation badge); refreshed live. */
export function useUnreadMessages(enabled: boolean): number {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: msgKeys.unread,
    queryFn: msgApi.unread,
    enabled,
    staleTime: 30_000,
  });
  useSocketEvents(
    enabled ? ['message.created', 'conversation.updated', 'conversation.removed'] : [],
    () => {
      void qc.invalidateQueries({ queryKey: msgKeys.unread });
    },
  );
  return q.data?.unread ?? 0;
}

/** Refreshes the messaging queries when a realtime event arrives. */
export function useMessagingLive(): void {
  const qc = useQueryClient();
  const onEvent = useCallback(
    (type: string, payload: Record<string, unknown>) => {
      const cid = typeof payload.conversationId === 'string' ? payload.conversationId : null;
      void qc.invalidateQueries({ queryKey: msgKeys.conversations });
      void qc.invalidateQueries({ queryKey: msgKeys.unread });
      if (cid && type !== 'conversation.updated')
        void qc.invalidateQueries({ queryKey: msgKeys.messages(cid) });
    },
    [qc],
  );
  useSocketEvents(
    [
      'message.created',
      'message.updated',
      'message.deleted',
      'conversation.read',
      'conversation.updated',
      'conversation.removed',
    ],
    onEvent,
  );
}
