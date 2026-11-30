import { z } from 'zod';
import { FOLIO_LINE_TYPES } from './enums.js';

/**
 * Loyalty (OP-31, L9b): earning rules of a program (`loyalty_programs.rules`, JSONB validated by
 * this schema on the server and in the settings screen).
 *
 * Earning base of an invoice = Σ (net amount excluding taxes of each line × multiplier), where the
 * multiplier of a line is, in this order: its department (`byDepartment`), its folio line type
 * (`byLineType`), then `defaultMultiplier`. Tax lines never earn. Points =
 * ⌊ base × points_per_unit / unit_amount ⌋, after removing the share paid with points.
 */

/** A multiplier between 0 (no points) and 10, with at most two decimals (×1, ×1.5, ×2). */
export const loyaltyMultiplierSchema = z
  .number()
  .min(0)
  .max(10)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, 'At most two decimals');

/** Line types a rule may target (tax lines are always excluded). */
export const LOYALTY_RULE_LINE_TYPES = FOLIO_LINE_TYPES.filter((t) => t !== 'TAX');

/** Tier qualification: points earned over a rolling window (default 12 months) or lifetime. */
export const LOYALTY_TIER_BASES = ['ROLLING_MONTHS', 'LIFETIME'] as const;
export type LoyaltyTierBasis = (typeof LOYALTY_TIER_BASES)[number];

export const loyaltyTierPolicySchema = z
  .object({
    basis: z.enum(LOYALTY_TIER_BASES).default('ROLLING_MONTHS'),
    months: z.number().int().min(1).max(60).default(12),
    /** Downgrade when the qualifying points fall below the tier (daily job); upgrades are immediate. */
    downgrade: z.boolean().default(true),
  })
  .strict();

export const loyaltyRulesSchema = z
  .object({
    defaultMultiplier: loyaltyMultiplierSchema.default(1),
    byDepartment: z
      .record(
        z.string().regex(/^[A-Z0-9_]{1,40}$/, 'Department code in capitals'),
        loyaltyMultiplierSchema,
      )
      .default({}),
    byLineType: z
      .partialRecord(z.enum(LOYALTY_RULE_LINE_TYPES), loyaltyMultiplierSchema)
      .default({}),
    tierPolicy: loyaltyTierPolicySchema.default({
      basis: 'ROLLING_MONTHS',
      months: 12,
      downgrade: true,
    }),
  })
  .strict();
export type LoyaltyRules = z.infer<typeof loyaltyRulesSchema>;

/** Default rules: lodging ×1, restaurant and bar ×1, spa ×2; penalties and adjustments earn nothing. */
export const DEFAULT_LOYALTY_RULES: LoyaltyRules = {
  defaultMultiplier: 1,
  byDepartment: { ROOM: 1, RESTAURANT: 1, BAR: 1, SPA: 2, NO_SHOW: 0, CITY_LEDGER: 0 },
  byLineType: { PENALTY: 0, ADJUSTMENT: 0 },
  tierPolicy: { basis: 'ROLLING_MONTHS', months: 12, downgrade: true },
};

/** Perks of a tier (`loyalty_tiers.perks`): short labels shown to the staff. */
export const loyaltyPerksSchema = z.array(z.string().trim().min(1).max(120)).max(20);

/** `source_type` values of loyalty transactions. */
export const LOYALTY_SOURCES = {
  invoice: 'invoice',
  creditNote: 'credit_note',
  folioPayment: 'folio_payment',
  paymentReversal: 'folio_payment_reversal',
  manual: 'manual',
  expiry: 'expiry',
  guestMerge: 'guest_merge',
} as const;
