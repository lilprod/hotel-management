import {
  DEFAULT_NOTIFICATION_CHANNELS,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
} from '@hm/shared';
import { z } from 'zod';
import { providerSettings } from '../../lib/providers/index.js';
import { notFound } from '../../lib/errors.js';
import { invalid, type Ctx } from '../property/common.js';
import { notificationSettings } from './settings.js';

/** Notification centre of the signed-in staff member (bell, mark read, preferences). */

export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().uuid().optional(),
  unread: z
    .enum(['true', 'false', '1', '0'])
    .transform((v) => v === 'true' || v === '1')
    .optional(),
});

export const idParams = z.object({ id: z.string().uuid() });

export const preferencesBody = z.object({
  items: z
    .array(
      z.object({
        type: z.string().min(1).max(64),
        channels: z.array(z.enum(NOTIFICATION_CHANNELS)).max(NOTIFICATION_CHANNELS.length),
      }),
    )
    .max(NOTIFICATION_TYPES.length),
});

const toDto = (n: {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: Date | null;
  createdAt: Date;
}) => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  link: n.link,
  read: !!n.readAt,
  readAt: n.readAt?.toISOString() ?? null,
  createdAt: n.createdAt.toISOString(),
});

export async function unreadCount(ctx: Ctx): Promise<number> {
  return ctx.db.notification.count({ where: { userId: ctx.userId, readAt: null } });
}

export async function listNotifications(ctx: Ctx, q: z.infer<typeof listQuery>) {
  const rows = await ctx.db.notification.findMany({
    where: { userId: ctx.userId, ...(q.unread ? { readAt: null } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const hasMore = rows.length > q.limit;
  const items = hasMore ? rows.slice(0, q.limit) : rows;
  return {
    items: items.map(toDto),
    nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null,
    unread: await unreadCount(ctx),
  };
}

export async function markRead(ctx: Ctx, id: string) {
  const mine = await ctx.db.notification.findFirst({
    where: { id, userId: ctx.userId },
    select: { id: true },
  });
  if (!mine) throw notFound('Notification not found');
  await ctx.db.notification.updateMany({
    where: { id, userId: ctx.userId, readAt: null },
    data: { readAt: new Date() },
  });
  return { id, unread: await unreadCount(ctx) };
}

export async function markAllRead(ctx: Ctx) {
  const { count } = await ctx.db.notification.updateMany({
    where: { userId: ctx.userId, readAt: null },
    data: { readAt: new Date() },
  });
  return { updated: count, unread: 0 };
}

/** SMS is offered only when the tenant has a real SMS adapter configured. */
async function smsAvailable(ctx: Ctx): Promise<boolean> {
  const at = { tenantId: ctx.tenantId };
  const name = await ctx.services.settings.get(providerSettings.sms, at);
  if (name === 'sms-http')
    return !!(await ctx.services.settings.get(notificationSettings.smsHttp, at));
  return name !== 'sms-console';
}

export async function getPreferences(ctx: Ctx) {
  const rows = await ctx.db.notificationPreference.findMany({ where: { userId: ctx.userId } });
  const byType = new Map(rows.map((r) => [r.type, r.channels]));
  return {
    channels: { in_app: true, email: true, sms: await smsAvailable(ctx) },
    defaults: [...DEFAULT_NOTIFICATION_CHANNELS],
    items: NOTIFICATION_TYPES.map((t) => ({
      type: t.type,
      group: t.group,
      channels: (byType.get(t.type) ?? [...DEFAULT_NOTIFICATION_CHANNELS]).filter((c) =>
        (NOTIFICATION_CHANNELS as readonly string[]).includes(c),
      ),
    })),
  };
}

export async function setPreferences(ctx: Ctx, input: z.infer<typeof preferencesBody>) {
  const known = new Set(NOTIFICATION_TYPES.map((t) => t.type));
  const sms = await smsAvailable(ctx);
  for (const [i, it] of input.items.entries()) {
    if (!known.has(it.type))
      throw invalid(`items.${i}.type`, 'Unknown notification type', 'invalid_type');
    if (it.channels.includes('sms') && !sms)
      throw invalid(`items.${i}.channels`, 'SMS is not available for this establishment');
  }
  for (const it of input.items) {
    const channels = [...new Set(it.channels)];
    await ctx.db.notificationPreference.upsert({
      where: { userId_type: { userId: ctx.userId, type: it.type } },
      create: { tenantId: ctx.tenantId, userId: ctx.userId, type: it.type, channels },
      update: { channels },
    });
  }
  return getPreferences(ctx);
}
