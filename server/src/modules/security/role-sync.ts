import { createHash } from 'node:crypto';
import { SYSTEM_ROLE_KEYS, SYSTEM_ROLE_PERMISSIONS, type SystemRoleKey } from '@hm/shared';
import type { Services } from '../../core/container.js';
import { writePlatformAudit, writeTenantAudit } from '../audit/service.js';
import { ROLE_LABELS } from '../platform-tenants/provision.js';

/**
 * Synchronisation of the system roles of every tenant with `SYSTEM_ROLE_PERMISSIONS`
 * (packages/shared). Tenants created before a change of the mapping receive it: missing
 * permissions are added, removed ones are withdrawn, a missing system role is recreated.
 * Custom roles (`is_system = false`) are never touched. Idempotent; each changed tenant gets a
 * `perm_ver` bump (cached grants invalidated) and an audit entry.
 */
export interface RoleSyncReport {
  /** Hash of the mapping applied (job id of the worker start-up run). */
  version: string;
  tenants: number;
  changedTenants: number;
  added: number;
  removed: number;
  created: number;
}

/** Stable hash of the system role mapping: a new deployment with a new mapping → a new run. */
export function systemRolesVersion(): string {
  const canon = SYSTEM_ROLE_KEYS.map(
    (k) => `${k}=${[...SYSTEM_ROLE_PERMISSIONS[k]].sort().join(',')}`,
  );
  return createHash('sha256').update(canon.join('\n')).digest('hex').slice(0, 16);
}

const DESC_RE = /^Rôle système ([A-Z_]+)$/;

/** System key of a role: `Rôle système KEY` description first, then the default label. */
function keyOf(role: { name: string; description: string | null }): SystemRoleKey | null {
  const m = role.description ? DESC_RE.exec(role.description) : null;
  if (m && (SYSTEM_ROLE_KEYS as readonly string[]).includes(m[1]!)) return m[1] as SystemRoleKey;
  const byName = SYSTEM_ROLE_KEYS.find((k) => ROLE_LABELS[k] === role.name);
  return byName ?? null;
}

export async function syncSystemRoles(
  services: Services,
  opts: { tenantIds?: string[] } = {},
): Promise<RoleSyncReport> {
  const { admin } = services;
  const report: RoleSyncReport = {
    version: systemRolesVersion(),
    tenants: 0,
    changedTenants: 0,
    added: 0,
    removed: 0,
    created: 0,
  };
  const tenants = await admin.tenant.findMany({
    where: opts.tenantIds ? { id: { in: opts.tenantIds } } : {},
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  for (const { id: tenantId } of tenants) {
    report.tenants++;
    const changes: Record<string, { added: string[]; removed: string[]; created?: true }> = {};
    await admin.$transaction(async (tx) => {
      const roles = await tx.role.findMany({
        where: { tenantId, isSystem: true },
        select: {
          id: true,
          name: true,
          description: true,
          rolePermissions: { select: { permissionKey: true } },
        },
      });
      const seen = new Set<SystemRoleKey>();
      for (const role of roles) {
        const key = keyOf(role);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const want = new Set(SYSTEM_ROLE_PERMISSIONS[key]);
        const have = new Set(role.rolePermissions.map((p) => p.permissionKey));
        const added = [...want].filter((p) => !have.has(p));
        const removed = [...have].filter((p) => !want.has(p));
        if (added.length)
          await tx.rolePermission.createMany({
            data: added.map((permissionKey) => ({ tenantId, roleId: role.id, permissionKey })),
            skipDuplicates: true,
          });
        if (removed.length)
          await tx.rolePermission.deleteMany({
            where: { roleId: role.id, permissionKey: { in: removed } },
          });
        if (added.length || removed.length) changes[key] = { added, removed };
      }
      for (const key of SYSTEM_ROLE_KEYS) {
        if (seen.has(key)) continue;
        // Name taken by a custom role: never overwrite it, skip (logged).
        const clash = await tx.role.findFirst({
          where: { tenantId, name: ROLE_LABELS[key] },
          select: { id: true },
        });
        if (clash) {
          services.logger.warn('system role missing and its name is used', { tenantId, key });
          continue;
        }
        await tx.role.create({
          data: {
            tenantId,
            name: ROLE_LABELS[key],
            isSystem: true,
            description: `Rôle système ${key}`,
            rolePermissions: {
              create: SYSTEM_ROLE_PERMISSIONS[key].map((permissionKey) => ({
                tenantId,
                permissionKey,
              })),
            },
          },
        });
        changes[key] = { added: [...SYSTEM_ROLE_PERMISSIONS[key]], removed: [], created: true };
      }
    });
    const keys = Object.keys(changes);
    if (!keys.length) continue;
    report.changedTenants++;
    for (const c of Object.values(changes)) {
      if (c.created) report.created++;
      else {
        report.added += c.added.length;
        report.removed += c.removed.length;
      }
    }
    await services.permVersions.bump(tenantId);
    await writeTenantAudit(services, {
      tenantId,
      userId: null,
      action: 'iam.system_roles.sync',
      entity: 'role',
      after: { version: report.version, changes },
    });
    services.logger.info('system roles synchronised', { tenantId, roles: keys });
  }
  if (report.changedTenants)
    await writePlatformAudit(services, {
      action: 'iam.system_roles.sync',
      entity: 'tenant',
      after: { ...report },
    });
  services.logger.info('system role sync done', { ...report });
  return report;
}
