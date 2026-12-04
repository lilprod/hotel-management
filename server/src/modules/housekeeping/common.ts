import { hasPermission } from '@hm/shared';
import { PermissionService } from '../../core/permissions.js';
import { forbidden } from '../../lib/errors.js';
import { assertPropertyAccess, formatDay, must } from '../property/common.js';
import { dayStatusByUser } from '../hr/spa-link.js';
import type { RCtx } from '../reservations/context.js';

export interface PropertyDay {
  id: string;
  name: string;
  timezone: string;
  /** Business date `YYYY-MM-DD` (rolled by the night audit). */
  today: string;
}

/** Loads the property (scope checked) with its business date. */
export async function loadPropertyDay(ctx: RCtx, propertyId: string): Promise<PropertyDay> {
  assertPropertyAccess(ctx, propertyId);
  const p = must(
    await ctx.db.property.findFirst({
      where: { id: propertyId, deletedAt: null },
      select: { id: true, name: true, timezone: true, businessDate: true },
    }),
    'Property',
  );
  return { id: p.id, name: p.name, timezone: p.timezone, today: formatDay(p.businessDate) };
}

export const settingOf = <T>(ctx: RCtx, def: { key: string; default: T }, propertyId: string) =>
  ctx.services.settings.get(def as never, { tenantId: ctx.tenantId, propertyId }) as Promise<T>;

export interface StaffMember {
  id: string;
  name: string;
  /** L10: present when the account is linked to an employee file. */
  onLeave?: boolean;
  /** A published shift covers the day. */
  scheduled?: boolean;
  shift?: { start: string; end: string } | null;
}

/** Marks who is on leave / on a shift on `date` (staff module); unlinked accounts stay neutral. */
export async function withPresence(
  ctx: RCtx,
  members: StaffMember[],
  date: string,
  timezone: string,
): Promise<StaffMember[]> {
  const status = await dayStatusByUser(
    ctx.db,
    members.map((m) => m.id),
    date,
    timezone,
  );
  return members.map((m) => {
    const s = status.get(m.id);
    return s ? { ...m, onLeave: s.onLeave, scheduled: s.scheduled, shift: s.shift } : m;
  });
}

/** Active staff reaching `propertyId` and holding `permission` (role permissions, wildcards). */
export async function staffWith(
  ctx: RCtx,
  propertyId: string,
  permission: string,
): Promise<StaffMember[]> {
  const users = await ctx.db.user.findMany({
    where: { status: 'ACTIVE', deletedAt: null },
    select: {
      id: true,
      name: true,
      userRoles: {
        select: { role: { select: { rolePermissions: { select: { permissionKey: true } } } } },
      },
      userProperties: { select: { propertyId: true } },
    },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  const out: StaffMember[] = [];
  for (const u of users) {
    const permissions = u.userRoles.flatMap((ur) =>
      ur.role.rolePermissions.map((rp) => rp.permissionKey),
    );
    const propertyIds = u.userProperties.map((p) => p.propertyId);
    if (!hasPermission(permissions, permission)) continue;
    if (!PermissionService.reachesProperty({ permissions, propertyIds }, propertyId)) continue;
    out.push({ id: u.id, name: u.name });
  }
  return out;
}

/** The user (not the system) must be allowed `permission`. */
export function requirePermission(ctx: RCtx, permission: string): void {
  if (!PermissionService.allows(ctx.grants, permission))
    throw forbidden('Permission denied', { permission });
}

/** `housekeeping.assign` holders are supervisors: they act on any room. */
export const isSupervisor = (ctx: RCtx): boolean =>
  ctx.actorId === null || PermissionService.allows(ctx.grants, 'housekeeping.assign');
