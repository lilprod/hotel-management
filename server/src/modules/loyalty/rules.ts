/**
 * Pure loyalty rules (L9b, OP-31): earning, FIFO lots and expiry, tiers. No database access, so
 * every rule is unit-tested and deterministic (integers only, never floats on amounts).
 */
import type { LoyaltyRules } from '@hm/shared';

// ─────────────────────────────── earning ───────────────────────────────

/** Folio line as the earning sees it (amounts in minor units, signed). */
export interface EarnLine {
  id: string;
  type: string;
  departmentCode: string | null;
  amount: bigint;
  sourceType: string | null;
  sourceId: string | null;
  reversalOfId: string | null;
}

export interface EarnProgram {
  pointsPerUnit: number;
  unitAmount: bigint;
}

export interface EarnInput {
  /** Lines covered by the invoice (charges, discounts, taxes, reversals). */
  lines: readonly EarnLine[];
  /** Lines referenced by discounts / reversals but not on the invoice (earlier invoices). */
  related?: ReadonlyMap<string, EarnLine>;
  program: EarnProgram;
  rules: LoyaltyRules;
  /** Invoice total, taxes included. */
  total: bigint;
  /** Part of the total settled with loyalty points (never earns). */
  paidWithPoints: bigint;
}

export interface EarnResult {
  points: number;
  /** Weighted earning base before the points share is removed (minor units, ×1 = amount). */
  weightedBase: number;
  /** Earning base after removing the share paid with points. */
  base: number;
  /** Net amount (excluding taxes) and multiplier per department. */
  byDepartment: Record<string, { net: number; multiplier: number }>;
}

/** Multiplier of a line in hundredths (×1.5 → 150). */
export function multiplierOf(
  rules: LoyaltyRules,
  departmentCode: string | null,
  type: string,
): number {
  const dep = departmentCode ? rules.byDepartment[departmentCode] : undefined;
  const byType = (rules.byLineType as Record<string, number | undefined>)[type];
  const m = dep ?? byType ?? rules.defaultMultiplier;
  return Math.round(m * 100);
}

/**
 * Department and type a line earns under: a discount earns (negatively) as the line it discounts,
 * a reversal as the line it reverses.
 */
function origin(
  l: EarnLine,
  byId: ReadonlyMap<string, EarnLine>,
  depth = 0,
): { departmentCode: string | null; type: string } {
  if (depth > 4) return { departmentCode: l.departmentCode, type: l.type };
  const parentId = l.reversalOfId ?? (l.type === 'DISCOUNT' ? l.sourceId : null);
  const parent = parentId ? byId.get(parentId) : undefined;
  if (parent) return origin(parent, byId, depth + 1);
  return { departmentCode: l.departmentCode, type: l.type };
}

/**
 * Points earned by an invoice: Σ net (HT) × multiplier over the non-tax lines, reduced by the share
 * of the total paid with points, then ⌊ base × points_per_unit / unit_amount ⌋. Never negative.
 */
export function computeEarn(input: EarnInput): EarnResult {
  const byId = new Map<string, EarnLine>(input.related ?? []);
  for (const l of input.lines) byId.set(l.id, l);
  const byDepartment: EarnResult['byDepartment'] = {};
  let weighted100 = 0n;
  for (const l of input.lines) {
    if (l.type === 'TAX') continue;
    const o = origin(l, byId);
    if (o.type === 'TAX') continue;
    const m = multiplierOf(input.rules, o.departmentCode, o.type);
    weighted100 += l.amount * BigInt(m);
    const key = o.departmentCode ?? o.type;
    const row = (byDepartment[key] ??= { net: 0, multiplier: m / 100 });
    row.net += Number(l.amount);
  }
  if (weighted100 < 0n) weighted100 = 0n;
  const total = input.total > 0n ? input.total : 0n;
  const paid =
    input.paidWithPoints < 0n ? 0n : input.paidWithPoints > total ? total : input.paidWithPoints;
  // base100 × (total − paid) / total, kept exact until the final floor.
  const num100 = total === 0n ? 0n : weighted100 * (total - paid);
  const den = total === 0n ? 1n : total;
  const points =
    num100 === 0n
      ? 0n
      : (num100 * BigInt(input.program.pointsPerUnit)) / (den * input.program.unitAmount * 100n);
  return {
    points: Number(points),
    weightedBase: Number(weighted100 / 100n),
    base: Number(num100 / (den * 100n)),
    byDepartment,
  };
}

/**
 * Points a credit note takes back from an earning: proportional to the credited share of the
 * invoice, cumulated over every credit note of that invoice (rounded to the nearest point), all
 * remaining points when the invoice is fully credited. Never more than what was earned.
 */
export function creditNoteShare(i: {
  earned: number;
  alreadyReversed: number;
  invoiceTotal: bigint;
  /** Credited so far on the invoice, this credit note included (absolute value). */
  creditedTotal: bigint;
  fullyCredited: boolean;
}): number {
  if (i.earned <= 0) return 0;
  let target: number;
  if (i.fullyCredited || i.invoiceTotal <= 0n || i.creditedTotal >= i.invoiceTotal)
    target = i.earned;
  else {
    const scaled = BigInt(i.earned) * i.creditedTotal * 2n + i.invoiceTotal;
    target = Number(scaled / (2n * i.invoiceTotal));
  }
  return Math.max(0, Math.min(i.earned, target) - i.alreadyReversed);
}

// ─────────────────────────────── lots (FIFO) ───────────────────────────────

export interface LedgerEntry {
  id: string;
  type: 'EARN' | 'REDEEM' | 'EXPIRE' | 'ADJUST' | 'REVERSAL';
  /** Signed: credits > 0, debits < 0. */
  points: number;
  createdAt: Date;
  expiresAt: Date | null;
  lotId: string | null;
  reversalOfId: string | null;
}

export interface Lot {
  id: string;
  type: LedgerEntry['type'];
  points: number;
  remaining: number;
  createdAt: Date;
  expiresAt: Date | null;
}

const lotOrder = (a: Lot, b: Lot) => {
  const ea = a.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const eb = b.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY;
  if (ea !== eb) return ea - eb;
  const ca = a.createdAt.getTime() - b.createdAt.getTime();
  return ca !== 0 ? ca : a.id.localeCompare(b.id);
};

/**
 * Replays an account's ledger (chronological order) into credit lots and what remains of each.
 * Every credit opens a lot; a targeted debit (an EXPIRE or a credit-note reversal naming its lot,
 * the exact reversal of a credit) consumes its lot first; every other debit consumes the lots
 * first-expiring-first (FIFO on `expires_at`, never-expiring last, then oldest first).
 */
export function replayLots(entries: readonly LedgerEntry[]): Lot[] {
  const lots: Lot[] = [];
  const byId = new Map<string, Lot>();
  const sorted = [...entries].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
  for (const e of sorted) {
    if (e.points > 0) {
      const lot: Lot = {
        id: e.id,
        type: e.type,
        points: e.points,
        remaining: e.points,
        createdAt: e.createdAt,
        expiresAt: e.expiresAt,
      };
      lots.push(lot);
      byId.set(e.id, lot);
      continue;
    }
    let due = -e.points;
    const targetId = e.lotId ?? (e.type === 'REVERSAL' ? e.reversalOfId : null);
    const target = targetId ? byId.get(targetId) : undefined;
    if (target && target.remaining > 0) {
      const take = Math.min(target.remaining, due);
      target.remaining -= take;
      due -= take;
    }
    if (due <= 0) continue;
    for (const lot of [...lots].sort(lotOrder)) {
      if (lot.remaining <= 0) continue;
      const take = Math.min(lot.remaining, due);
      lot.remaining -= take;
      due -= take;
      if (due === 0) break;
    }
  }
  return lots;
}

/** Lots whose expiry date is reached with points left, oldest expiry first. */
export function dueLots(lots: readonly Lot[], at: Date): Lot[] {
  return lots
    .filter((l) => l.remaining > 0 && l.expiresAt !== null && l.expiresAt.getTime() <= at.getTime())
    .sort(lotOrder);
}

/** Expiry instant of points earned at `at`: same day `months` later (end of month clamped). */
export function expiryOf(at: Date, months: number | null): Date | null {
  if (!months) return null;
  const d = new Date(at.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

// ─────────────────────────────── tiers ───────────────────────────────

export interface TierRef {
  id: string;
  minPoints: number;
  sort: number;
}

/** Tiers in rank order (lowest threshold first). */
export const rankTiers = <T extends TierRef>(tiers: readonly T[]): T[] =>
  [...tiers].sort(
    (a, b) => a.minPoints - b.minPoints || a.sort - b.sort || a.id.localeCompare(b.id),
  );

/** Highest tier whose threshold the qualifying points reach (null below the first tier). */
export function tierFor<T extends TierRef>(tiers: readonly T[], qualifying: number): T | null {
  let out: T | null = null;
  for (const t of rankTiers(tiers)) if (qualifying >= t.minPoints) out = t;
  return out;
}

/**
 * Tier after a recalculation: an upgrade is immediate; a downgrade only happens in `full` mode
 * (daily job) and when the policy allows it.
 */
export function nextTier<T extends TierRef>(
  tiers: readonly T[],
  currentId: string | null,
  qualifying: number,
  mode: 'upgrade' | 'full',
  downgrade: boolean,
): T | null {
  const ranked = rankTiers(tiers);
  const target = tierFor(ranked, qualifying);
  const current = ranked.find((t) => t.id === currentId) ?? null;
  const rank = (t: T | null) => (t ? ranked.indexOf(t) : -1);
  if (rank(target) > rank(current)) return target;
  if (rank(target) < rank(current) && mode === 'full' && downgrade) return target;
  return current;
}

/** Next tier above the current one and the points still missing (for the guest file). */
export function progressOf<T extends TierRef>(
  tiers: readonly T[],
  currentId: string | null,
  qualifying: number,
) {
  const ranked = rankTiers(tiers);
  const idx = ranked.findIndex((t) => t.id === currentId);
  const next = ranked.slice(idx + 1).find((t) => t.minPoints > qualifying) ?? null;
  return { next, missing: next ? next.minPoints - qualifying : 0 };
}
