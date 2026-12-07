import type { Prisma, TransactionClient } from '@hm/database';
import {
  DEFAULT_NOTIFICATION_CHANNELS,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type NotificationChannelKey,
} from '@hm/shared';
import { publishEvent } from '../../core/events.js';

/** Notification centre (bell, L10b): in-app notices written in the caller's transaction. */

export const NOTICE_EVENTS = {
  /** A bell notification was created: pushed to the user's room (`payload.userId`). */
  created: 'notification.created',
  /** E-mail / SMS channels the user chose for a notice: sent by the worker (handler). */
  external: 'notification.external',
} as const;

export interface InAppNotice {
  tenantId: string;
  userId: string;
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
}

type NoticeTx = Pick<TransactionClient, 'notification' | 'notificationPreference' | 'outboxEvent'>;

const KNOWN = new Set(NOTIFICATION_TYPES.map((t) => t.type));

/** Channels the user enabled for `type` (their preference, else the default: bell only). */
export function channelsFor(
  prefs: ReadonlyMap<string, readonly string[]>,
  userId: string,
  type: string,
): NotificationChannelKey[] {
  const chosen = prefs.get(`${userId}:${type}`) ?? DEFAULT_NOTIFICATION_CHANNELS;
  return NOTIFICATION_CHANNELS.filter((c) => chosen.includes(c));
}

/**
 * Writes the bell notifications of `notices` honouring each user's preferences (a type switched
 * off for the bell is not created), pushes `notification.created` to the user's room through the
 * outbox, and queues the e-mail / SMS channels the user opted into (`notification.external`).
 */
export async function createNotices(tx: NoticeTx, notices: readonly InAppNotice[]) {
  if (!notices.length) return [];
  const userIds = [...new Set(notices.map((n) => n.userId))];
  const prefRows = await tx.notificationPreference.findMany({
    where: { userId: { in: userIds } },
    select: { userId: true, type: true, channels: true },
  });
  const prefs = new Map(prefRows.map((p) => [`${p.userId}:${p.type}`, p.channels]));

  const withChannels = notices.map((n) => ({ n, channels: channelsFor(prefs, n.userId, n.type) }));
  const inApp = withChannels.filter((x) => x.channels.includes('in_app'));
  const rows = inApp.length
    ? await tx.notification.createManyAndReturn({
        data: inApp.map(({ n }) => ({
          tenantId: n.tenantId,
          userId: n.userId,
          type: n.type,
          title: n.title.slice(0, 200),
          body: n.body?.slice(0, 1000) ?? null,
          link: n.link && n.link.startsWith('/') ? n.link : null,
        })),
      })
    : [];
  for (const r of rows)
    await publishEvent(tx, NOTICE_EVENTS.created, {
      userId: r.userId,
      id: r.id,
      type: r.type,
      title: r.title,
      body: r.body,
      link: r.link,
      createdAt: r.createdAt.toISOString(),
    } as Prisma.InputJsonValue);
  for (const { n, channels } of withChannels) {
    const external = channels.filter((c) => c !== 'in_app');
    if (!external.length || !KNOWN.has(n.type)) continue;
    await publishEvent(tx, NOTICE_EVENTS.external, {
      userId: n.userId,
      type: n.type,
      title: n.title.slice(0, 200),
      body: n.body?.slice(0, 1000) ?? null,
      link: n.link && n.link.startsWith('/') ? n.link : null,
      channels: external,
    } as Prisma.InputJsonValue);
  }
  return rows;
}
