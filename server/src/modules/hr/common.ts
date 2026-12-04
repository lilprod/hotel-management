import type { Prisma, TransactionClient } from '@hm/database';
import { PermissionService } from '../../core/permissions.js';
import { AppError } from '../../lib/errors.js';
import { assertPropertyAccess, conflict, invalid, must } from '../property/common.js';
import { now, type RCtx } from '../reservations/context.js';
import { settingAt } from '../reservations/service.js';

export type Ctx = RCtx;
export type Tx = TransactionClient;
export { TX_OPTS } from '../reservations/service.js';
export { now, settingAt, must, invalid, conflict, assertPropertyAccess };

export const SHIFTS_FEATURE = 'hr.shifts';
export const TIMECLOCK_FEATURE = 'hr.timeclock';

export const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
export const day = (d: Date | null | undefined) => d?.toISOString().slice(0, 10) ?? null;
export const parseDay = (s: string) => new Date(`${s}T00:00:00.000Z`);

export const allows = (ctx: Ctx, permission: string) =>
  PermissionService.allows(ctx.grants, permission);

export function requirePermission(ctx: Ctx, permission: string, detail?: string) {
  if (!allows(ctx, permission))
    throw new AppError('FORBIDDEN', undefined, {
      detail: detail ?? `Missing permission ${permission}`,
      meta: { permission },
    });
}

export const employeeInclude = {
  department: { select: { id: true, code: true, name: true, propertyId: true } },
  user: { select: { id: true, name: true, email: true, status: true } },
} as const satisfies Prisma.EmployeeInclude;
export type EmployeeRow = Prisma.EmployeeGetPayload<{ include: typeof employeeInclude }>;

export const fullName = (e: { firstName: string; lastName: string }) =>
  `${e.firstName} ${e.lastName}`.trim();

/** Live (not deactivated) employee of the tenant, within the caller's property scope. */
export async function loadEmployee(
  ctx: Ctx,
  id: string,
  opts: { includeInactive?: boolean } = {},
): Promise<EmployeeRow> {
  const e = must(
    await ctx.db.employee.findFirst({
      where: { id, ...(opts.includeInactive ? {} : { deletedAt: null }) },
      include: employeeInclude,
    }),
    'Employee',
  );
  if (e.department) assertPropertyAccess(ctx, e.department.propertyId);
  return e;
}

/** The employee file linked to the caller's account, if any. */
export async function myEmployee(ctx: Ctx): Promise<EmployeeRow | null> {
  if (!ctx.userId) return null;
  return ctx.db.employee.findFirst({
    where: { userId: ctx.userId, deletedAt: null },
    include: employeeInclude,
  });
}

export async function requireMyEmployee(ctx: Ctx): Promise<EmployeeRow> {
  const e = await myEmployee(ctx);
  if (!e)
    throw new AppError('FORBIDDEN', undefined, {
      detail: 'Your account is not linked to an employee file',
      meta: { reason: 'NO_EMPLOYEE_FILE' },
    });
  return e;
}

export interface PropertyClock {
  propertyId: string;
  timezone: string;
}

/**
 * Property whose local time rules an employee: the property of its department, else the first
 * property of the tenant (single-property hotels without departments).
 */
export async function propertyOfEmployee(
  ctx: Ctx | { db: unknown },
  e: { department: { propertyId: string } | null },
): Promise<PropertyClock> {
  const db = ctx.db as Pick<Tx, 'property'>;
  const p = await db.property.findFirst({
    where: { deletedAt: null, ...(e.department ? { id: e.department.propertyId } : {}) },
    orderBy: { createdAt: 'asc' },
    select: { id: true, timezone: true },
  });
  if (!p) throw new AppError('NOT_FOUND', undefined, { detail: 'No property configured' });
  return { propertyId: p.id, timezone: p.timezone };
}

export async function loadProperty(ctx: Ctx, propertyId: string) {
  const p = must(
    await ctx.db.property.findFirst({
      where: { id: propertyId, deletedAt: null },
      select: { id: true, name: true, timezone: true, businessDate: true },
    }),
    'Property',
  );
  assertPropertyAccess(ctx, p.id);
  return p;
}

export async function loadDepartment(ctx: Ctx, id: string) {
  const d = must(
    await ctx.db.department.findFirst({ where: { id, deletedAt: null } }),
    'Department',
  );
  assertPropertyAccess(ctx, d.propertyId);
  return d;
}

/** Local ISO week (Monday start) days containing `date`, as `YYYY-MM-DD`. */
export function weekOf(date: string, addDays: (d: string, n: number) => string, weekday: number) {
  const offset = (weekday + 6) % 7;
  const start = addDays(date, -offset);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

export { conflict as conflictError };
