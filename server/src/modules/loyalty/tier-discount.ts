import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';
import { discountInTx, onChargePosted, type FCtx } from '../folio/service.js';
import { activeProgram } from './repository.js';

/**
 * Automatic tier discount (L9b follow-up). When the tier of the guest of a folio carries a
 * discount (`loyalty_tiers.discount_percent`), every charge of a configured department gets its
 * discount at creation: one traced DISCOUNT line (reason "Fidélité <tier> −x %") on the charge,
 * reducing its base and percentage taxes, reversible like any discount (and reversed with its
 * charge). Per tenant (or property): enabled or not, and the departments concerned.
 */
export const loyaltySettings = {
  tierDiscount: defineSetting({
    key: 'loyalty.tier_discount',
    schema: z.object({
      enabled: z.boolean(),
      departments: z.array(z.string().regex(/^[A-Z0-9_]{2,20}$/)).max(20),
    }),
    default: { enabled: true, departments: ['ROOM'] } as { enabled: boolean; departments: string[] },
    scopes: ['PLATFORM', 'TENANT', 'PROPERTY'] as const,
    description:
      'Apply the loyalty tier discount automatically on the folio charges of the listed departments',
  }),
};

export const TIER_DISCOUNT_REASON = 'Fidélité';

let installed = false;
/** Plugs the tier discount into the folio charge creation (idempotent). */
export function installLoyaltyHooks(): void {
  if (installed) return;
  installed = true;
  onChargePosted(async (ctx: FCtx, tx, folio, line) => {
    if (line.type === 'TAX' || line.type === 'DISCOUNT' || line.amount <= 0n) return;
    if (!folio.reservationId) return;
    const cfg = (await ctx.services.settings.get(loyaltySettings.tierDiscount as never, {
      tenantId: ctx.tenantId,
      propertyId: folio.propertyId,
    })) as { enabled: boolean; departments: string[] };
    if (!cfg.enabled || !line.departmentCode || !cfg.departments.includes(line.departmentCode))
      return;
    const program = await activeProgram(tx);
    if (!program) return;
    const res = await tx.reservation.findFirst({
      where: { id: folio.reservationId },
      select: { bookerGuestId: true },
    });
    if (!res?.bookerGuestId) return;
    const account = await tx.loyaltyAccount.findFirst({
      where: { programId: program.id, guestId: res.bookerGuestId },
      select: { tierId: true },
    });
    const tier = program.loyaltyTiers.find((t) => t.id === account?.tierId);
    const percent = tier ? Number(tier.discountPercent) : 0;
    if (!tier || percent <= 0) return;
    await discountInTx(ctx, tx, folio, line, {
      lineId: line.id,
      percent,
      reason: `${TIER_DISCOUNT_REASON} ${tier.name} −${percent} %`,
      businessDate: line.businessDate.toISOString().slice(0, 10),
    });
  });
}
