import type { Prisma, TransactionClient } from '@hm/database';
import { AppError } from '../../lib/errors.js';
import { PermissionService } from '../../core/permissions.js';
import { loadProperty } from '../folio/repository.js';
import { assertPropertyAccess, conflict, formatDay, must, num } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { RESTAURANT_DEPARTMENT, type OutletRef } from './events.js';
import {
  kitchenConfigSchema,
  reservationConfigSchema,
  type KitchenConfig,
  type ReservationConfig,
} from './schemas.js';

export type Ctx = RCtx;
export type Tx = TransactionClient;
export { TX_OPTS } from '../reservations/service.js';

export const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

export const outletInclude = { department: { select: { code: true, name: true } } } as const;
export type OutletRow = Prisma.OutletGetPayload<{ include: typeof outletInclude }>;

/** Active outlet of the tenant, within the caller's property scope. */
export async function loadOutlet(
  ctx: Ctx,
  id: string,
  opts: { active?: boolean } = {},
): Promise<OutletRow> {
  const o = must(
    await ctx.db.outlet.findFirst({ where: { id, deletedAt: null }, include: outletInclude }),
    'Outlet',
  );
  assertPropertyAccess(ctx, o.propertyId);
  if (opts.active && !o.isActive)
    throw conflict('The outlet is closed', { reason: 'OUTLET_INACTIVE' });
  return o;
}

export const outletRef = (o: OutletRow): OutletRef => ({
  id: o.id,
  propertyId: o.propertyId,
  departmentCode: o.department?.code ?? null,
});

export function kitchenConfigOf(o: Pick<OutletRow, 'kitchenConfig'>): KitchenConfig {
  const parsed = kitchenConfigSchema.safeParse(o.kitchenConfig ?? {});
  return parsed.success ? parsed.data : { stations: [], screen: true };
}

export function reservationConfigOf(o: Pick<OutletRow, 'reservationConfig'>): ReservationConfig {
  const parsed = reservationConfigSchema.safeParse(o.reservationConfig ?? {});
  return parsed.success ? parsed.data : reservationConfigSchema.parse({});
}

/** Department code posted on folio lines: the item's, the outlet department's, else by type. */
export function departmentOf(
  itemCode: string | null | undefined,
  outlet: Pick<OutletRow, 'type' | 'department'>,
): string {
  if (itemCode) return itemCode;
  if (outlet.department?.code) return outlet.department.code;
  return outlet.type === 'BAR' ? 'BAR' : RESTAURANT_DEPARTMENT;
}

export const allows = (ctx: Ctx, permission: string) =>
  PermissionService.allows(ctx.grants, permission);

export function requirePermission(ctx: Ctx, permission: string, detail: string) {
  if (!allows(ctx, permission))
    throw new AppError('FORBIDDEN', undefined, { detail, meta: { permission } });
}

export async function businessDateOf(db: unknown, propertyId: string) {
  return (await loadProperty(db as Pick<TransactionClient, 'property'>, propertyId)).businessDate;
}

export const day = (d: Date) => formatDay(d);
export { num };

/** Name in the requested language, French first (menus are entered in French). */
export function i18nName(v: unknown, lang: 'fr' | 'en' = 'fr'): string {
  const o = (v ?? {}) as Record<string, string | undefined>;
  return o[lang] ?? o.fr ?? o.en ?? '';
}

/** Order numbers: gap-free per property and business year. */
export const ORDER_NUMBER_PATTERN = 'CMD-{YYYY}-{seq:6}';
export const SRC_ORDER = 'pos_order';
