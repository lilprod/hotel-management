/**
 * L9b — loyalty rules (pure, no database): earning, credit-note share, FIFO lots and expiry,
 * tiers (immediate upgrade, downgrade on the daily recalculation only).
 */
import { DEFAULT_LOYALTY_RULES, loyaltyRulesSchema, type LoyaltyRules } from '@hm/shared';
import { describe, expect, it } from 'vitest';
import {
  computeEarn,
  creditNoteShare,
  dueLots,
  expiryOf,
  multiplierOf,
  nextTier,
  progressOf,
  replayLots,
  tierFor,
  type EarnLine,
  type LedgerEntry,
} from '../src/modules/loyalty/rules.js';

const rules: LoyaltyRules = loyaltyRulesSchema.parse({
  byDepartment: { ROOM: 1, RESTAURANT: 1, SPA: 2 },
  byLineType: { PENALTY: 0 },
});
const program = { pointsPerUnit: 1, unitAmount: 1_000n };
let n = 0;
const line = (o: Partial<EarnLine> & { amount: bigint }): EarnLine => ({
  id: o.id ?? `l${n++}`,
  type: o.type ?? 'EXTRA',
  departmentCode: o.departmentCode ?? null,
  amount: o.amount,
  sourceType: o.sourceType ?? null,
  sourceId: o.sourceId ?? null,
  reversalOfId: o.reversalOfId ?? null,
});

describe('earning (computeEarn)', () => {
  it('weights the lines excluding taxes per department: lodging ×1, restaurant ×1, spa ×2', () => {
    const room = line({ id: 'room', type: 'ROOM', departmentCode: 'ROOM', amount: 30_000n });
    const lines = [
      room,
      line({
        type: 'TAX',
        departmentCode: 'TVA18',
        amount: 5_400n,
        sourceType: 'tax',
        sourceId: 'room',
      }),
      line({ type: 'POS', departmentCode: 'RESTAURANT', amount: 12_500n }),
      line({ type: 'SPA', departmentCode: 'SPA', amount: 10_000n }),
    ];
    const r = computeEarn({ lines, program, rules, total: 59_150n, paidWithPoints: 0n });
    // 30 000 + 12 500 + 2 × 10 000 = 62 500 → 62 points (1 point per 1 000 XOF, floored).
    expect(r.points).toBe(62);
    expect(r.weightedBase).toBe(62_500);
    expect(r.byDepartment).toEqual({
      ROOM: { net: 30_000, multiplier: 1 },
      RESTAURANT: { net: 12_500, multiplier: 1 },
      SPA: { net: 10_000, multiplier: 2 },
    });
  });

  it('applies the line-type rule, then the default multiplier; a discount earns as its charge', () => {
    const spa = line({ id: 'spa', type: 'SPA', departmentCode: 'SPA', amount: 20_000n });
    const lines = [
      spa,
      line({
        type: 'DISCOUNT',
        departmentCode: 'DISCOUNT',
        amount: -5_000n,
        sourceType: 'discount',
        sourceId: 'spa',
      }),
      line({ type: 'PENALTY', departmentCode: 'MISC', amount: 9_000n }),
      line({ type: 'MINIBAR', departmentCode: 'MINIBAR', amount: 3_000n }),
    ];
    const r = computeEarn({ lines, program, rules, total: 27_000n, paidWithPoints: 0n });
    // (20 000 − 5 000) × 2 + 9 000 × 0 + 3 000 × 1 = 33 000.
    expect(r.points).toBe(33);
    expect(multiplierOf(rules, 'MISC', 'PENALTY')).toBe(0);
    expect(multiplierOf(rules, null, 'MINIBAR')).toBe(100);
    expect(multiplierOf(rules, 'SPA', 'PENALTY')).toBe(200);
  });

  it('a reversal earns negatively under the department of the reversed line (even on an earlier invoice)', () => {
    const original = line({ id: 'orig', type: 'SPA', departmentCode: 'SPA', amount: 10_000n });
    const reversal = line({
      type: 'SPA',
      departmentCode: null,
      amount: -10_000n,
      reversalOfId: 'orig',
    });
    const room = line({ type: 'ROOM', departmentCode: 'ROOM', amount: 40_000n });
    const r = computeEarn({
      lines: [room, reversal],
      related: new Map([['orig', original]]),
      program,
      rules,
      total: 30_000n,
      paidWithPoints: 0n,
    });
    expect(r.points).toBe(20); // 40 000 − 2 × 10 000
  });

  it('removes the share paid with points (points used never earn) and never goes negative', () => {
    const lines = [line({ type: 'ROOM', departmentCode: 'ROOM', amount: 30_000n })];
    const full = computeEarn({ lines, program, rules, total: 35_400n, paidWithPoints: 0n });
    const part = computeEarn({ lines, program, rules, total: 35_400n, paidWithPoints: 2_000n });
    const all = computeEarn({ lines, program, rules, total: 35_400n, paidWithPoints: 99_000n });
    expect(full.points).toBe(30);
    // 30 000 × 33 400 / 35 400 = 28 305 → 28 points.
    expect(part.points).toBe(28);
    expect(part.base).toBe(28_305);
    expect(all.points).toBe(0);
    const negative = computeEarn({
      lines: [line({ type: 'ROOM', departmentCode: 'ROOM', amount: -5_000n })],
      program,
      rules,
      total: -5_000n,
      paidWithPoints: 0n,
    });
    expect(negative.points).toBe(0);
  });

  it('is deterministic with fractional multipliers and other point ratios (integers only)', () => {
    const r2 = loyaltyRulesSchema.parse({ byDepartment: { BAR: 1.5 } });
    const lines = [line({ type: 'POS', departmentCode: 'BAR', amount: 3_333n })];
    const a = computeEarn({
      lines,
      program: { pointsPerUnit: 3, unitAmount: 500n },
      rules: r2,
      total: 3_333n,
      paidWithPoints: 0n,
    });
    const b = computeEarn({
      lines,
      program: { pointsPerUnit: 3, unitAmount: 500n },
      rules: r2,
      total: 3_333n,
      paidWithPoints: 0n,
    });
    // 3 333 × 1.5 = 4 999.5 → × 3 / 500 = 29.997 → 29.
    expect(a).toEqual(b);
    expect(a.points).toBe(29);
  });

  it('validates the rules: two decimals at most, upper-case departments, tax lines not targetable', () => {
    expect(loyaltyRulesSchema.safeParse({ byDepartment: { SPA: 1.234 } }).success).toBe(false);
    expect(loyaltyRulesSchema.safeParse({ byDepartment: { spa: 2 } }).success).toBe(false);
    expect(loyaltyRulesSchema.safeParse({ byLineType: { TAX: 1 } }).success).toBe(false);
    expect(loyaltyRulesSchema.safeParse({ defaultMultiplier: 11 }).success).toBe(false);
    expect(loyaltyRulesSchema.safeParse({ unknown: 1 }).success).toBe(false);
    expect(loyaltyRulesSchema.parse({})).toMatchObject({
      defaultMultiplier: 1,
      tierPolicy: { basis: 'ROLLING_MONTHS', months: 12, downgrade: true },
    });
    expect(loyaltyRulesSchema.parse(DEFAULT_LOYALTY_RULES)).toEqual(DEFAULT_LOYALTY_RULES);
  });
});

describe('credit note share', () => {
  it('is proportional to the credited share, cumulated, rounded half up, all of it when fully credited', () => {
    const base = { earned: 50, invoiceTotal: 47_200n };
    // 11 800 / 47 200 = 25 % of 50 = 12.5 → 13.
    expect(
      creditNoteShare({
        ...base,
        alreadyReversed: 0,
        creditedTotal: 11_800n,
        fullyCredited: false,
      }),
    ).toBe(13);
    // A second credit note of the same amount: 50 % cumulated = 25, 13 already taken → 12.
    expect(
      creditNoteShare({
        ...base,
        alreadyReversed: 13,
        creditedTotal: 23_600n,
        fullyCredited: false,
      }),
    ).toBe(12);
    // Fully credited: the remainder, whatever the rounding.
    expect(
      creditNoteShare({
        ...base,
        alreadyReversed: 25,
        creditedTotal: 40_000n,
        fullyCredited: true,
      }),
    ).toBe(25);
    // Never more than earned.
    expect(
      creditNoteShare({
        ...base,
        alreadyReversed: 50,
        creditedTotal: 47_200n,
        fullyCredited: true,
      }),
    ).toBe(0);
    expect(
      creditNoteShare({
        ...base,
        earned: 0,
        alreadyReversed: 0,
        creditedTotal: 1n,
        fullyCredited: false,
      }),
    ).toBe(0);
  });
});

describe('lots (FIFO) and expiry', () => {
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
  const e = (
    o: Partial<LedgerEntry> & Pick<LedgerEntry, 'id' | 'type' | 'points' | 'createdAt'>,
  ): LedgerEntry => ({
    expiresAt: null,
    lotId: null,
    reversalOfId: null,
    ...o,
  });

  it('consumes the first-expiring lot first, never-expiring lots last', () => {
    const lots = replayLots([
      e({
        id: 'a',
        type: 'EARN',
        points: 100,
        createdAt: d('2025-01-10'),
        expiresAt: d('2026-01-10'),
      }),
      e({ id: 'm', type: 'ADJUST', points: 40, createdAt: d('2025-02-01') }), // merge: never expires
      e({
        id: 'b',
        type: 'EARN',
        points: 50,
        createdAt: d('2025-03-01'),
        expiresAt: d('2026-03-01'),
      }),
      e({ id: 'r', type: 'REDEEM', points: -120, createdAt: d('2025-04-01') }),
    ]);
    expect(lots.map((l) => [l.id, l.remaining])).toEqual([
      ['a', 0],
      ['m', 40],
      ['b', 30],
    ]);
    expect(dueLots(lots, d('2026-02-01'))).toEqual([]);
    expect(dueLots(lots, d('2026-03-01')).map((l) => [l.id, l.remaining])).toEqual([['b', 30]]);
  });

  it('a targeted debit consumes its lot first: expiry of a lot, credit-note reversal, exact reversal', () => {
    const lots = replayLots([
      e({
        id: 'a',
        type: 'EARN',
        points: 100,
        createdAt: d('2025-01-01'),
        expiresAt: d('2026-01-01'),
      }),
      e({
        id: 'b',
        type: 'EARN',
        points: 60,
        createdAt: d('2025-02-01'),
        expiresAt: d('2026-02-01'),
      }),
      e({ id: 'cn', type: 'REVERSAL', points: -20, createdAt: d('2025-03-01'), lotId: 'b' }),
      e({ id: 'x', type: 'EXPIRE', points: -100, createdAt: d('2026-01-02'), lotId: 'a' }),
      e({ id: 'rv', type: 'REVERSAL', points: -60, createdAt: d('2026-01-03'), reversalOfId: 'b' }),
    ]);
    // b: 60 − 20 (credit note) − 40 (reversal, its lot first) ; the remaining 20 of the reversal
    // would go FIFO but nothing is left.
    expect(lots.map((l) => [l.id, l.remaining])).toEqual([
      ['a', 0],
      ['b', 0],
    ]);
  });

  it('a reversed redemption opens a new lot; a partly consumed lot only expires what is left', () => {
    const lots = replayLots([
      e({
        id: 'a',
        type: 'EARN',
        points: 100,
        createdAt: d('2025-01-01'),
        expiresAt: d('2026-01-01'),
      }),
      e({ id: 'r', type: 'REDEEM', points: -30, createdAt: d('2025-06-01') }),
      e({
        id: 'rr',
        type: 'REVERSAL',
        points: 30,
        createdAt: d('2025-06-02'),
        reversalOfId: 'r',
        expiresAt: d('2026-06-02'),
      }),
    ]);
    expect(lots.map((l) => [l.id, l.remaining])).toEqual([
      ['a', 70],
      ['rr', 30],
    ]);
    expect(dueLots(lots, d('2026-01-01')).map((l) => [l.id, l.remaining])).toEqual([['a', 70]]);
  });

  it('computes the expiry date months later, end of month clamped; none without expiry', () => {
    expect(expiryOf(d('2026-01-31'), 1)?.toISOString().slice(0, 10)).toBe('2026-02-28');
    expect(expiryOf(d('2026-11-29'), 12)?.toISOString().slice(0, 10)).toBe('2027-11-29');
    expect(expiryOf(d('2026-11-29'), -12)?.toISOString().slice(0, 10)).toBe('2025-11-29');
    expect(expiryOf(d('2026-11-29'), null)).toBeNull();
  });
});

describe('tiers', () => {
  const tiers = [
    { id: 'gold', minPoints: 500, sort: 1 },
    { id: 'silver', minPoints: 100, sort: 0 },
    { id: 'platinum', minPoints: 2_000, sort: 2 },
  ];

  it('picks the highest tier whose threshold is reached', () => {
    expect(tierFor(tiers, 99)).toBeNull();
    expect(tierFor(tiers, 100)?.id).toBe('silver');
    expect(tierFor(tiers, 1_999)?.id).toBe('gold');
    expect(tierFor(tiers, 5_000)?.id).toBe('platinum');
  });

  it('upgrades immediately, downgrades only on the full recalculation and when allowed', () => {
    expect(nextTier(tiers, 'silver', 600, 'upgrade', true)?.id).toBe('gold');
    expect(nextTier(tiers, 'gold', 50, 'upgrade', true)?.id).toBe('gold');
    expect(nextTier(tiers, 'gold', 150, 'full', true)?.id).toBe('silver');
    expect(nextTier(tiers, 'gold', 50, 'full', true)).toBeNull();
    expect(nextTier(tiers, 'gold', 50, 'full', false)?.id).toBe('gold');
    expect(nextTier(tiers, null, 2_500, 'upgrade', false)?.id).toBe('platinum');
  });

  it('tells how many points are missing for the next tier', () => {
    expect(progressOf(tiers, 'silver', 320)).toMatchObject({ next: { id: 'gold' }, missing: 180 });
    expect(progressOf(tiers, null, 20)).toMatchObject({ next: { id: 'silver' }, missing: 80 });
    expect(progressOf(tiers, 'platinum', 3_000)).toEqual({ next: null, missing: 0 });
  });
});
