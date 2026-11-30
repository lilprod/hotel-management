import type { Prisma } from '@hm/database';
import type { PreventiveFrequencyType } from '@hm/shared';
import type { z } from 'zod';
import { addDays, formatDay, localDay, parseDay } from '../availability/dates.js';
import { loadPropertyDay } from '../housekeeping/common.js';
import { must } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { now } from '../reservations/context.js';
import { MAINTENANCE_EVENTS, publishRequestEvent } from './events.js';
import { invalid } from '../property/common.js';
import type { createPlanBody, listPlansQuery, updatePlanBody } from './schemas.js';
import { slaDueAt, TX_OPTS } from './service.js';

type In<T extends z.ZodType> = z.output<T>;

/** Adds `n` calendar months to a day, clamping to the end of a shorter month. */
export function addMonths(day: string, n: number): string {
  const d = parseDay(day);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), last));
  return formatDay(target);
}

/** Day following `day` in a plan's rhythm (DAYS / WEEKS / MONTHS). */
export function advanceDue(day: string, type: PreventiveFrequencyType, value: number): string {
  if (type === 'DAYS') return addDays(day, value);
  if (type === 'WEEKS') return addDays(day, 7 * value);
  if (type === 'MONTHS') return addMonths(day, value);
  throw new Error(`Plan type ${type} has no calendar rhythm`);
}

/** First due day after `today` when the plan was due on `due` (missed runs are not replayed). */
export function nextDueAfter(
  due: string,
  today: string,
  type: PreventiveFrequencyType,
  value: number,
): string {
  let next = advanceDue(due, type, value);
  while (next <= today) next = advanceDue(next, type, value);
  return next;
}

const planInclude = {
  room: { select: { number: true } },
  asset: { select: { name: true } },
} satisfies Prisma.PreventivePlanInclude;
type PlanRow = Prisma.PreventivePlanGetPayload<{ include: typeof planInclude }>;

const toPlan = (p: PlanRow) => ({
  id: p.id,
  propertyId: p.propertyId,
  assetId: p.assetId,
  assetName: p.asset?.name ?? null,
  roomId: p.roomId,
  roomNumber: p.room?.number ?? null,
  title: p.title,
  description: p.description,
  frequencyType: p.frequencyType as PreventiveFrequencyType,
  frequencyValue: p.frequencyValue,
  priority: p.priority,
  nextDueDate: p.nextDueAt ? formatDay(p.nextDueAt) : null,
  lastGeneratedAt: p.lastGeneratedAt ? p.lastGeneratedAt.toISOString() : null,
  isActive: p.isActive,
});

async function loadPlan(ctx: RCtx, id: string) {
  const p = must(
    await ctx.db.preventivePlan.findUnique({ where: { id }, include: planInclude }),
    'Preventive plan',
  );
  await loadPropertyDay(ctx, p.propertyId);
  return p;
}

export async function listPlans(ctx: RCtx, q: In<typeof listPlansQuery>) {
  await loadPropertyDay(ctx, q.propertyId);
  const rows = await ctx.db.preventivePlan.findMany({
    where: { propertyId: q.propertyId, ...(q.active !== undefined ? { isActive: q.active } : {}) },
    include: planInclude,
    orderBy: [{ nextDueAt: 'asc' }, { id: 'asc' }],
    take: 500,
  });
  return { items: rows.map(toPlan) };
}

export async function createPlan(ctx: RCtx, input: In<typeof createPlanBody>) {
  const prop = await loadPropertyDay(ctx, input.propertyId);
  if (input.roomId) {
    const r = await ctx.db.room.findFirst({
      where: { id: input.roomId, propertyId: prop.id, deletedAt: null },
      select: { id: true },
    });
    if (!r) throw invalid('roomId', 'Unknown room in this property', 'not_found');
  }
  if (input.assetId) {
    const a = await ctx.db.asset.findFirst({
      where: { id: input.assetId, propertyId: prop.id, deletedAt: null },
      select: { id: true },
    });
    if (!a) throw invalid('assetId', 'Unknown equipment in this property', 'not_found');
  }
  const calendar = input.frequencyType !== 'OCCUPIED_NIGHTS';
  const row = await ctx.db.preventivePlan.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: prop.id,
      assetId: input.assetId ?? null,
      roomId: input.roomId ?? null,
      title: input.title,
      description: input.description ?? null,
      frequencyType: input.frequencyType,
      frequencyValue: input.frequencyValue,
      priority: input.priority,
      nextDueAt: calendar ? parseDay(input.firstDueDate ?? prop.today) : null,
    },
    include: planInclude,
  });
  await ctx.audit({
    action: 'maintenance.plan_create',
    entity: 'preventive_plan',
    entityId: row.id,
    after: { title: row.title, frequency: `${row.frequencyValue} ${row.frequencyType}` },
  });
  return toPlan(row);
}

export async function updatePlan(ctx: RCtx, id: string, patch: In<typeof updatePlanBody>) {
  const p = await loadPlan(ctx, id);
  const type = (patch.frequencyType ?? p.frequencyType) as PreventiveFrequencyType;
  if (type === 'OCCUPIED_NIGHTS' && !p.roomId)
    throw invalid('frequencyType', 'An occupied-nights plan needs a room', 'invalid_type');
  const row = await ctx.db.preventivePlan.update({
    where: { id },
    data: {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.frequencyType !== undefined ? { frequencyType: patch.frequencyType } : {}),
      ...(patch.frequencyValue !== undefined ? { frequencyValue: patch.frequencyValue } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
      ...(type === 'OCCUPIED_NIGHTS'
        ? { nextDueAt: null }
        : patch.nextDueDate !== undefined
          ? { nextDueAt: parseDay(patch.nextDueDate) }
          : p.nextDueAt === null
            ? { nextDueAt: parseDay(formatDay(now())) }
            : {}),
    },
    include: planInclude,
  });
  return toPlan(row);
}

export async function deletePlan(ctx: RCtx, id: string): Promise<void> {
  const p = await loadPlan(ctx, id);
  // Generated requests keep their link: a plan with history is deactivated, not deleted.
  const used = await ctx.db.maintenanceRequest.count({ where: { preventivePlanId: p.id } });
  if (used) await ctx.db.preventivePlan.update({ where: { id }, data: { isActive: false } });
  else await ctx.db.preventivePlan.delete({ where: { id } });
}

export interface PreventiveResult {
  created: number;
  skipped: number;
  requestIds: string[];
}

/**
 * Generates the work orders of every plan due at `at` (tenant context, job or manual run).
 * Idempotent: a plan produces at most one request per due date (unique
 * `(preventive_plan_id, preventive_due_date)`; `createMany skipDuplicates` makes a concurrent or
 * repeated run a no-op). Missed periods are not replayed: one request, then the next due date is
 * the first rhythm date after today.
 */
export async function generatePreventive(ctx: RCtx, at: Date = now()): Promise<PreventiveResult> {
  const out: PreventiveResult = { created: 0, skipped: 0, requestIds: [] };
  const plans = await ctx.db.preventivePlan.findMany({
    where: { isActive: true, property: { deletedAt: null } },
    include: { ...planInclude, property: { select: { timezone: true } } },
    orderBy: { id: 'asc' },
  });
  for (const plan of plans) {
    const today = localDay(at, plan.property.timezone);
    const type = plan.frequencyType as PreventiveFrequencyType;
    let due: string;
    if (type === 'OCCUPIED_NIGHTS') {
      if (!plan.roomId) continue;
      const since = plan.lastGeneratedAt
        ? localDay(plan.lastGeneratedAt, plan.property.timezone)
        : formatDay(plan.createdAt);
      const nights = await ctx.db.unitNight.count({
        where: {
          unitId: plan.roomId,
          night: { gte: parseDay(since), lt: parseDay(today) },
          reservationRoom: { status: { in: ['CHECKED_IN', 'CHECKED_OUT', 'COMPLETED'] } },
        },
      });
      if (nights < plan.frequencyValue) continue;
      due = today;
    } else {
      if (!plan.nextDueAt) continue;
      due = formatDay(plan.nextDueAt);
      if (due > today) continue;
    }
    const dueAt = await slaDueAt(ctx, plan.propertyId, plan.priority, at);
    const id = crypto.randomUUID();
    const made = await ctx.db.$transaction(async (tx) => {
      const r = await tx.maintenanceRequest.createMany({
        data: [
          {
            id,
            tenantId: ctx.tenantId,
            propertyId: plan.propertyId,
            roomId: plan.roomId,
            assetId: plan.assetId,
            preventivePlanId: plan.id,
            preventiveDueDate: parseDay(due),
            source: 'PREVENTIVE',
            title: plan.title,
            description: plan.description,
            priority: plan.priority,
            dueAt,
          },
        ],
        skipDuplicates: true,
      });
      if (r.count === 1) {
        await tx.workOrder.create({
          data: { tenantId: ctx.tenantId, requestId: id, dueAt },
        });
        await publishRequestEvent(tx, MAINTENANCE_EVENTS.requestCreated, {
          propertyId: plan.propertyId,
          requestId: id,
          roomId: plan.roomId,
          roomNumber: plan.room?.number ?? null,
          title: plan.title,
          priority: plan.priority,
          status: 'OPEN',
        });
      }
      await tx.preventivePlan.update({
        where: { id: plan.id },
        data: {
          lastGeneratedAt: at,
          nextDueAt:
            type === 'OCCUPIED_NIGHTS'
              ? null
              : parseDay(nextDueAfter(due, today, type, plan.frequencyValue)),
        },
      });
      return r.count === 1;
    }, TX_OPTS);
    if (made) {
      out.created++;
      out.requestIds.push(id);
    } else out.skipped++;
  }
  return out;
}
