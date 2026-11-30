import { LOYALTY_TRANSACTION_TYPES, loyaltyPerksSchema, loyaltyRulesSchema } from '@hm/shared';
import { z } from 'zod';
import { currencyCode, dayString, idParams, pageOf, pageQuery, uuid } from '../property/common.js';

export { idParams };

const reason = z.string().trim().min(3).max(200);
const percent = z
  .number()
  .min(0)
  .max(100)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, 'At most two decimals');

export const programBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    currency: currencyCode.default('XOF'),
    /** Points given per `unitAmount` spent (e.g. 1 point per 1 000 XOF). */
    pointsPerUnit: z.number().int().min(1).max(1_000_000),
    unitAmount: z.number().int().min(1).max(1_000_000_000),
    /** Value of one point in minor units when it is used as a payment. */
    pointValue: z.number().int().min(1).max(1_000_000),
    /** Points expire this many months after they were earned; null = never. */
    expiryMonths: z.number().int().min(1).max(120).nullable(),
    rules: loyaltyRulesSchema,
    autoEnroll: z.boolean().default(true),
    isActive: z.boolean().default(true),
  })
  .strict();

export const tierBody = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[A-Z0-9_]{2,30}$/, 'Code in capitals'),
    name: z.string().trim().min(1).max(60),
    minPoints: z.number().int().min(0).max(100_000_000),
    discountPercent: percent.default(0),
    perks: loyaltyPerksSchema.default([]),
    sort: z.number().int().min(0).max(1000).default(0),
    vip: z.boolean().default(false),
  })
  .strict();
export const tierPatch = tierBody.partial().strict();

export const tierSchema = z.object({
  id: uuid,
  programId: uuid,
  code: z.string(),
  name: z.string(),
  minPoints: z.number().int(),
  discountPercent: z.number(),
  perks: z.array(z.string()),
  sort: z.number().int(),
  vip: z.boolean(),
  accounts: z.number().int(),
});

export const programSchema = z.object({
  id: uuid,
  name: z.string(),
  currency: z.string(),
  pointsPerUnit: z.number().int(),
  unitAmount: z.number().int(),
  pointValue: z.number().int(),
  expiryMonths: z.number().int().nullable(),
  rules: loyaltyRulesSchema,
  autoEnroll: z.boolean(),
  isActive: z.boolean(),
  tiers: z.array(tierSchema),
  updatedAt: z.string(),
});
export const programResult = z.object({ program: programSchema.nullable() });

export const transactionSchema = z.object({
  id: uuid,
  accountId: uuid,
  type: z.enum(LOYALTY_TRANSACTION_TYPES),
  points: z.number().int(),
  sourceType: z.string().nullable(),
  sourceId: uuid.nullable(),
  expiresAt: z.string().nullable(),
  lotId: uuid.nullable(),
  reversalOfId: uuid.nullable(),
  reversedById: uuid.nullable(),
  note: z.string().nullable(),
  meta: z.unknown().nullable(),
  createdAt: z.string(),
  createdBy: uuid.nullable(),
});
export const transactionPage = pageOf(transactionSchema);

export const accountSchema = z.object({
  id: uuid,
  programId: uuid,
  guestId: uuid,
  balance: z.number().int(),
  /** Value of the balance if used as a payment (balance × point value), in the program currency. */
  balanceValue: z.number().int(),
  lifetimePoints: z.number().int(),
  /** Points counting for the tier (rolling window or lifetime, per the program policy). */
  qualifyingPoints: z.number().int(),
  tier: tierSchema.omit({ accounts: true }).nullable(),
  nextTier: z
    .object({ id: uuid, name: z.string(), minPoints: z.number().int(), missing: z.number().int() })
    .nullable(),
  expiringSoon: z.array(z.object({ points: z.number().int(), expiresAt: z.string() })),
  createdAt: z.string(),
});

export const guestLoyaltySchema = z.object({
  program: z
    .object({
      id: uuid,
      name: z.string(),
      currency: z.string(),
      pointValue: z.number().int(),
      autoEnroll: z.boolean(),
    })
    .nullable(),
  account: accountSchema.nullable(),
});

export const guestParams = z.object({ guestId: uuid });
export const transactionsQuery = pageQuery.extend({
  type: z.enum(LOYALTY_TRANSACTION_TYPES).optional(),
});

export const adjustBody = z
  .object({
    /** Signed number of points (credit > 0, debit < 0). */
    points: z
      .number()
      .int()
      .min(-10_000_000)
      .max(10_000_000)
      .refine((v) => v !== 0, 'Points must not be zero'),
    reason,
  })
  .strict();
export const reverseBody = z.object({ reason }).strict();

export const mutationResult = z.object({ transaction: transactionSchema, account: accountSchema });

export const reportQuery = z
  .object({
    from: dayString,
    to: dayString,
    groupBy: z.enum(['day', 'month']).default('month'),
  })
  .refine((q) => q.from <= q.to, { message: 'from must not be after to', path: ['from'] });

const flow = z.object({
  points: z.number().int(),
  value: z.number().int(),
  count: z.number().int(),
});
export const reportSchema = z.object({
  program: z
    .object({ id: uuid, name: z.string(), currency: z.string(), pointValue: z.number().int() })
    .nullable(),
  from: z.string(),
  to: z.string(),
  timezone: z.string(),
  outstanding: z.object({
    points: z.number().int(),
    /** Liability: points in circulation × current point value. */
    value: z.number().int(),
    accounts: z.number().int(),
  }),
  totals: z.object({
    EARN: flow,
    REDEEM: flow,
    EXPIRE: flow,
    ADJUST: flow,
    REVERSAL: flow,
  }),
  /** Amount actually settled with points on folios in the period (payments net of reversals). */
  redeemedAmount: z.number().int(),
  series: z.array(
    z.object({
      period: z.string(),
      earned: z.number().int(),
      redeemed: z.number().int(),
      expired: z.number().int(),
      adjusted: z.number().int(),
      reversed: z.number().int(),
    }),
  ),
  byTier: z.array(
    z.object({
      tierId: uuid.nullable(),
      name: z.string().nullable(),
      accounts: z.number().int(),
      points: z.number().int(),
    }),
  ),
});

export const expiryResult = z.object({
  accounts: z.number().int(),
  expired: z.number().int(),
  points: z.number().int(),
  tiersChanged: z.number().int(),
});
