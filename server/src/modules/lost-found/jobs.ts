import { hasPermission } from '@hm/shared';
import type { Services } from '../../core/container.js';
import { defineJob } from '../../jobs/context.js';
import { formatDay } from '../availability/dates.js';
import { notifyUsers } from '../hr/events.js';
import { now, queuesOf, systemCtx, type RCtx } from '../reservations/context.js';

export const LOST_FOUND_QUEUE = 'lost-found';
/** Journal action written once per item when its retention delay has elapsed. */
export const DUE_ACTION = 'DUE_FOR_DISPOSAL';

export interface ReviewData {
  tenantId: string;
  /** ISO instant (tests / replays); defaults to the clock. */
  now?: string;
}

/** Active users holding `lost_found.manage` on the property. */
async function managers(ctx: RCtx, propertyId: string) {
  const users = await ctx.db.user.findMany({
    where: { status: 'ACTIVE', deletedAt: null },
    select: {
      id: true,
      userRoles: {
        select: { role: { select: { rolePermissions: { select: { permissionKey: true } } } } },
      },
      userProperties: { select: { propertyId: true } },
    },
  });
  return users.filter((u) => {
    const perms = u.userRoles.flatMap((r) => r.role.rolePermissions.map((p) => p.permissionKey));
    return (
      hasPermission(perms, 'lost_found.manage') &&
      (perms.includes('*') || u.userProperties.some((p) => p.propertyId === propertyId))
    );
  });
}

/**
 * Marks "to process" the open items (FOUND / CLAIMED) whose retention delay (`disposalDueAt`, from
 * the `lost_found.disposal_days` setting) has elapsed, once per item (journal event), and notifies
 * the managers of the property. No destructive action: disposal or donation stays a decision of
 * `lost_found.manage`.
 */
export async function reviewLostFound(ctx: RCtx, at: Date = now()) {
  const props = await ctx.db.property.findMany({
    where: { deletedAt: null },
    select: { id: true, name: true, businessDate: true },
  });
  let marked = 0;
  for (const p of props) {
    const today = p.businessDate ? formatDay(p.businessDate) : formatDay(at);
    const items = await ctx.db.lostFoundItem.findMany({
      where: {
        propertyId: p.id,
        status: { in: ['FOUND', 'CLAIMED'] },
        disposalDueAt: { lte: new Date(`${today}T00:00:00.000Z`) },
        events: { none: { action: DUE_ACTION } },
      },
      select: { id: true, description: true },
      orderBy: { foundAt: 'asc' },
    });
    if (!items.length) continue;
    const to = await managers(ctx, p.id);
    await ctx.db.$transaction(async (tx) => {
      await tx.lostFoundEvent.createMany({
        data: items.map((i) => ({
          tenantId: ctx.tenantId,
          itemId: i.id,
          action: DUE_ACTION,
          note: 'Délai de conservation écoulé',
          userId: null,
        })),
      });
      await notifyUsers(
        tx,
        to.map((m) => ({
          tenantId: ctx.tenantId,
          userId: m.id,
          type: 'lost_found.due',
          title: `Objets trouvés à traiter : ${items.length}`,
          body: items
            .slice(0, 3)
            .map((i) => i.description)
            .join(', ')
            .slice(0, 200),
          link: '/operations/lost-found',
        })),
      );
    });
    marked += items.length;
  }
  return { marked };
}

/** `lost-found-review` (per tenant): marks the items whose retention delay elapsed. Idempotent. */
export const lostFoundReviewJob = defineJob<ReviewData>({
  name: 'lost-found-review',
  queue: LOST_FOUND_QUEUE,
  options: { attempts: 3 },
  handler: async (data, { services, tenantId }) =>
    reviewLostFound(systemCtx(services, tenantId!), data.now ? new Date(data.now) : now()),
});

export const reviewJobId = (tenantId: string, at: Date) =>
  `lost-found-review-${tenantId}-${at.toISOString().slice(0, 10)}`;

/** Enqueues the review for every tenant with an open item past its delay (one job per tenant and day). */
export async function runLostFoundTick(services: Services, at: Date = now()) {
  const tenants = await services.admin.lostFoundItem.groupBy({
    by: ['tenantId'],
    where: {
      status: { in: ['FOUND', 'CLAIMED'] },
      disposalDueAt: { lte: at },
      events: { none: { action: DUE_ACTION } },
    },
  });
  const queue = queuesOf(services).queue(LOST_FOUND_QUEUE);
  for (const t of tenants)
    await queue.add(
      lostFoundReviewJob.name,
      { tenantId: t.tenantId, now: at.toISOString() },
      { ...lostFoundReviewJob.options, jobId: reviewJobId(t.tenantId, at) },
    );
  return { tenants: tenants.length };
}

export const lostFoundTickJob = defineJob<{ now?: string }>({
  name: 'lost-found-review-tick',
  queue: LOST_FOUND_QUEUE,
  tenantScoped: false,
  repeat: { pattern: '30 6 * * *' },
  options: { attempts: 3 },
  handler: (data, { services }) =>
    runLostFoundTick(services, data?.now ? new Date(data.now) : now()),
});
