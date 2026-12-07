import type { AppClient } from '@hm/database';
import type { Services } from '../../core/container.js';
import { isUniqueViolation } from '../availability/inventory.js';

/**
 * Department conversations (L10b): one `DEPARTMENT` conversation per department, whose automatic
 * members are the active users linked to an active employee file of that department. The sync runs
 * when the employee file changes (department, account link, deactivation) and when an account is
 * enabled, disabled or re-roled; members added by hand (`auto = false`, e.g. the owner) are never
 * touched, and the history stays readable by the people who remain.
 */

export const departmentKey = (departmentId: string) => `p:${departmentId}`;

interface SyncCtx {
  services: Services;
  db: AppClient;
  tenantId: string;
}

export async function syncDepartmentConversations(
  ctx: SyncCtx,
  departmentIds: readonly (string | null | undefined)[],
): Promise<void> {
  const ids = [...new Set(departmentIds.filter((x): x is string => !!x))];
  for (const id of ids) await syncOne(ctx, id);
}

async function syncOne(ctx: SyncCtx, departmentId: string): Promise<void> {
  const { db } = ctx;
  const dept = await db.department.findFirst({
    where: { id: departmentId, deletedAt: null },
    select: { id: true, propertyId: true, isActive: true },
  });
  const key = departmentKey(departmentId);
  let conv = await db.conversation.findFirst({
    where: { uniqueKey: key },
    select: { id: true, conversationMembers: { select: { userId: true, auto: true } } },
  });
  const staff = dept?.isActive
    ? await db.employee.findMany({
        where: {
          departmentId,
          deletedAt: null,
          isActive: true,
          user: { is: { status: 'ACTIVE', deletedAt: null } },
        },
        select: { userId: true },
      })
    : [];
  const wanted = new Set(staff.flatMap((s) => (s.userId ? [s.userId] : [])));

  if (!conv) {
    if (!dept || !wanted.size) return;
    try {
      const created = await db.conversation.create({
        data: {
          tenantId: ctx.tenantId,
          propertyId: dept.propertyId,
          departmentId,
          type: 'DEPARTMENT',
          uniqueKey: key,
        },
        select: { id: true },
      });
      conv = { id: created.id, conversationMembers: [] };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      conv = await db.conversation.findFirst({
        where: { uniqueKey: key },
        select: { id: true, conversationMembers: { select: { userId: true, auto: true } } },
      });
      if (!conv) throw err;
    }
  }

  const present = new Map(conv.conversationMembers.map((m) => [m.userId, m.auto]));
  const add = [...wanted].filter((u) => !present.has(u));
  const remove = conv.conversationMembers
    .filter((m) => m.auto && !wanted.has(m.userId))
    .map((m) => m.userId);

  if (add.length)
    await db.conversationMember.createMany({
      data: add.map((userId) => ({
        tenantId: ctx.tenantId,
        conversationId: conv.id,
        userId,
        auto: true,
        // A newcomer does not see the history as unread.
        lastReadAt: new Date(),
      })),
      skipDuplicates: true,
    });
  if (remove.length)
    await db.conversationMember.deleteMany({
      where: { conversationId: conv.id, userId: { in: remove }, auto: true },
    });

  const rt = ctx.services.realtime;
  for (const userId of add) {
    rt?.joinConversation?.(ctx.tenantId, conv.id, userId);
    rt?.emitToUser(ctx.tenantId, userId, 'conversation.updated', { conversationId: conv.id });
  }
  for (const userId of remove) {
    rt?.leaveConversation?.(ctx.tenantId, conv.id, userId);
    rt?.emitToUser(ctx.tenantId, userId, 'conversation.removed', { conversationId: conv.id });
  }
}

/** Department of the employee file linked to `userId` (live file), if any. */
export async function departmentOfUser(db: AppClient, userId: string): Promise<string | null> {
  const emp = await db.employee.findFirst({
    where: { userId, deletedAt: null },
    select: { departmentId: true },
  });
  return emp?.departmentId ?? null;
}

/**
 * Safe entry point for the HR / IAM hooks: a sync failure is logged and never blocks the business
 * operation that triggered it (the next list of conversations repairs the caller's membership).
 */
export async function syncQuietly(
  ctx: SyncCtx,
  departmentIds: readonly (string | null | undefined)[],
): Promise<void> {
  try {
    await syncDepartmentConversations(ctx, departmentIds);
  } catch (err) {
    ctx.services.logger.warn('department conversation sync failed', { err });
  }
}
