import type { Prisma, TransactionClient } from '@hm/database';
import { PermissionService } from '../../core/permissions.js';
import { AppError } from '../../lib/errors.js';
import { taxSpecs } from '../folio/service.js';
import type { FolioTaxSpec } from '../folio/tax-math.js';
import { assertPropertyAccess, conflict, must, num } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';

export type Ctx = RCtx;
export type Tx = TransactionClient;
export { TX_OPTS } from '../reservations/service.js';
export { num };

export const SPA_FEATURE = 'spa';
export const ACTIVITIES_FEATURE = 'activities';
export const SPA_DEPT = 'SPA';
export const ACTIVITY_DEPT = 'ACTIVITY';

/** `folio_lines.source_type` of the L13 postings (unique per live source, see migration). */
export const SRC = {
  appointment: 'spa_appointment',
  spaFee: 'spa_fee',
  booking: 'activity_booking',
  activityFee: 'activity_fee',
  packageComponent: 'package_component',
} as const;

export const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

/** Name in the requested language, French first (catalogues are entered in French). */
export function i18nName(v: unknown, lang: 'fr' | 'en' = 'fr'): string {
  const o = (v ?? {}) as Record<string, string | undefined>;
  return o[lang] ?? o.fr ?? o.en ?? '';
}

export const allows = (ctx: Ctx, permission: string) =>
  PermissionService.allows(ctx.grants, permission);

export function requirePermission(ctx: Ctx, permission: string, detail: string) {
  if (!allows(ctx, permission))
    throw new AppError('FORBIDDEN', undefined, { detail, meta: { permission } });
}

/** Property of the tenant within the caller's scope (time zone, business date, currency). */
export async function loadProperty(ctx: Ctx | { db: unknown }, propertyId: string) {
  const db = ctx.db as Pick<Tx, 'property'>;
  const p = must(
    await db.property.findFirst({
      where: { id: propertyId, deletedAt: null },
      select: {
        id: true,
        name: true,
        timezone: true,
        businessDate: true,
        currency: true,
        phone: true,
        address: true,
      },
    }),
    'Property',
  );
  if ('grants' in ctx) assertPropertyAccess(ctx as Ctx, p.id);
  return p;
}

export async function loadServiceRow(ctx: Ctx, id: string, opts: { active?: boolean } = {}) {
  const s = must(
    await ctx.db.spaService.findFirst({ where: { id, deletedAt: null } }),
    'Spa service',
  );
  assertPropertyAccess(ctx, s.propertyId);
  if (opts.active && !s.isActive)
    throw conflict('The treatment is not offered any more', { reason: 'SERVICE_INACTIVE' });
  return s;
}

export const therapistInclude = {
  employee: { select: { id: true, firstName: true, lastName: true, userId: true } },
  hours: { orderBy: [{ weekday: 'asc' }, { startMin: 'asc' }] },
} as const satisfies Prisma.TherapistInclude;
export type TherapistRow = Prisma.TherapistGetPayload<{ include: typeof therapistInclude }>;
export const therapistName = (t: Pick<TherapistRow, 'employee'>) =>
  `${t.employee.firstName} ${t.employee.lastName}`.trim();

/**
 * Taxes of a spa treatment or an activity: the tax chosen on the catalogue entry, else the
 * property taxes whose rule applies to the department (`taxes.applies_to` ∋ SPA / ACTIVITY).
 * Fixed per-night taxes (tourist tax) never apply here.
 */
export async function departmentTaxes(
  db: unknown,
  propertyId: string,
  taxId: string | null | undefined,
  appliesTo: 'SPA' | 'ACTIVITY' | 'RESTAURANT',
): Promise<FolioTaxSpec[]> {
  const d = db as Pick<Tx, 'tax'>;
  const { specs } = taxId
    ? await taxSpecs(d, { id: taxId })
    : await taxSpecs(d, { propertyId, appliesTo: { has: appliesTo } });
  return specs.filter((t) => t.type !== 'FIXED_PER_PERSON_NIGHT');
}

/** Exclusion-constraint name hidden in a database error (concurrent booking), if any. */
export function exclusionOf(err: unknown): 'THERAPIST' | 'ROOM' | null {
  let text = '';
  try {
    text = `${(err as Error)?.message ?? ''} ${JSON.stringify(err)}`;
  } catch {
    text = String(err);
  }
  if (text.includes('appointments_therapist_no_overlap')) return 'THERAPIST';
  if (text.includes('appointments_treatment_room_no_overlap')) return 'ROOM';
  if (/23P01|exclusion/i.test(text)) return 'THERAPIST';
  return null;
}
