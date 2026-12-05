import { Prisma, type TransactionClient } from '@hm/database';
import { reportDefinition, type FeatureKey, type ReportDefinition } from '@hm/shared';
import { PermissionService } from '../../core/permissions.js';
import { AppError, forbidden, notFound } from '../../lib/errors.js';
import { formatDay, assertPropertyAccess, invalid, parseDay } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';

/** Request or job context (system actor for the scheduled sends). */
export type Ctx = RCtx;
export { Prisma, formatDay, parseDay };
export type Tx = TransactionClient;

export const ANALYTICS_BASE = 'analytics.read';
export const ADVANCED_FEATURE: FeatureKey = 'analytics.advanced';
export const SCHEDULED_FEATURE: FeatureKey = 'reports.scheduled';

/** Longest period of a report (a leap year plus a day). */
export const MAX_DAYS = 367;

export interface PropertyInfo {
  id: string;
  name: string;
  timezone: string;
  currency: string;
  /** Current (not yet closed) business date. */
  businessDate: string;
}

/**
 * Properties of the caller's scope: one when `propertyId` is given (checked against the scope),
 * else every property the caller reaches. The tenant comes from the context (RLS), never from the
 * request.
 */
export async function scopedProperties(ctx: Ctx, propertyId?: string): Promise<PropertyInfo[]> {
  if (propertyId) assertPropertyAccess(ctx, propertyId);
  const all = ctx.grants.permissions.includes('*');
  const rows = await ctx.db.property.findMany({
    where: {
      deletedAt: null,
      ...(propertyId ? { id: propertyId } : {}),
      ...(!propertyId && !all ? { id: { in: ctx.grants.propertyIds } } : {}),
    },
    select: { id: true, name: true, timezone: true, currency: true, businessDate: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  if (propertyId && !rows.length) throw notFound('Property not found');
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    timezone: p.timezone,
    currency: p.currency,
    businessDate: formatDay(p.businessDate),
  }));
}

export function checkRange(from: string, to: string): void {
  if (to < from) throw invalid('to', 'The end precedes the start', 'BAD_RANGE');
  const span = (parseDay(to).getTime() - parseDay(from).getTime()) / 86_400_000;
  if (span >= MAX_DAYS)
    throw invalid('to', `The range is limited to ${MAX_DAYS} days`, 'RANGE_TOO_LARGE');
}

export const allows = (ctx: Ctx, permission: string) =>
  PermissionService.allows(ctx.grants, permission);

export function requirePermission(ctx: Ctx, permission: string): void {
  if (!allows(ctx, permission))
    throw forbidden(`Missing permission ${permission}`, { permission });
}

export const hasFeature = (ctx: Ctx, feature: string) =>
  ctx.services.entitlements.has(ctx.tenantId, feature);

export async function requireFeatureIn(ctx: Ctx, feature: string): Promise<void> {
  if (!(await hasFeature(ctx, feature)))
    throw new AppError('FEATURE_NOT_IN_PLAN', undefined, {
      detail: `Feature ${feature} is not included in your subscription`,
      meta: { feature },
    });
}

/** Permission and plan features of one report of the catalogue. */
export async function assertReportAccess(ctx: Ctx, key: string): Promise<ReportDefinition> {
  const def = reportDefinition(key);
  if (!def) throw new AppError('NOT_FOUND', undefined, { detail: `Unknown report ${key}` });
  requirePermission(ctx, def.permission);
  for (const f of def.features) await requireFeatureIn(ctx, f);
  return def;
}

/** Runs several raw queries in one transaction of the tenant-scoped client. */
export function inTx<T>(ctx: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return ctx.db.$transaction(fn);
}

/** `bigint` aggregates of raw queries → safe integers. */
export const n = (v: bigint | number | null | undefined): number => Number(v ?? 0);

export function ids(list: readonly string[]) {
  return Prisma.join(list.map((id) => Prisma.sql`${id}::uuid`));
}
