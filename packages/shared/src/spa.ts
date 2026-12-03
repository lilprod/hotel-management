/** Spa & activities (L13, OP-60..OP-65): shared vocabulary and pure revenue split. */

type Labels = { fr: string; en: string };

/** Therapist gender (doc 04 `therapists.gender`), also the client preference. */
export const SPA_GENDERS = ['F', 'M'] as const;
export type SpaGender = (typeof SPA_GENDERS)[number];

/** How a spa appointment or an activity booking was settled. */
export const SPA_SETTLEMENTS = ['ROOM', 'PAID', 'PACKAGE', 'NONE'] as const;
export type SpaSettlement = (typeof SPA_SETTLEMENTS)[number];

/** Massage pressure asked by the client (appointment preference). */
export const SPA_PRESSURES = ['LIGHT', 'MEDIUM', 'STRONG'] as const;
export type SpaPressure = (typeof SPA_PRESSURES)[number];

export const SPA_UNAVAILABILITY_KINDS = ['ABSENCE', 'MAINTENANCE', 'CLOSURE'] as const;
export type SpaUnavailabilityKind = (typeof SPA_UNAVAILABILITY_KINDS)[number];

export const ACTIVITY_CATEGORIES = [
  'EXCURSION',
  'SPORT',
  'KIDS_CLUB',
  'CULTURE',
  'WELLNESS',
  'OTHER',
] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];
export const ACTIVITY_CATEGORY_LABELS: Record<ActivityCategory, Labels> = {
  EXCURSION: { fr: 'Excursion', en: 'Excursion' },
  SPORT: { fr: 'Sport', en: 'Sport' },
  KIDS_CLUB: { fr: 'Club enfants', en: 'Kids club' },
  CULTURE: { fr: 'Culture', en: 'Culture' },
  WELLNESS: { fr: 'Bien-être', en: 'Wellness' },
  OTHER: { fr: 'Autre', en: 'Other' },
};

export const PACKAGE_COMPONENT_TYPES = ['ROOM_NIGHT', 'SPA', 'MEAL', 'ACTIVITY'] as const;
export type PackageComponentKind = (typeof PACKAGE_COMPONENT_TYPES)[number];

/** Department code a package component's revenue is reported under (TVA, reports, loyalty). */
export const PACKAGE_COMPONENT_DEPARTMENT: Record<PackageComponentKind, string> = {
  ROOM_NIGHT: 'ROOM',
  SPA: 'SPA',
  MEAL: 'RESTAURANT',
  ACTIVITY: 'ACTIVITY',
};

/** Shares are stored as decimal fractions with 4 decimals: 1 = 10 000 basis points of a share. */
export const SHARE_SCALE = 10_000;

/** `"0.2500"` → 2500 (no float arithmetic). */
export function shareToUnits(share: string | number): number {
  const s = typeof share === 'number' ? share.toFixed(4) : share.trim();
  const m = /^(\d+)(?:\.(\d{0,4})\d*)?$/.exec(s);
  if (!m) throw new Error(`Invalid share ${s}`);
  return Number(m[1]) * SHARE_SCALE + Number((m[2] ?? '').padEnd(4, '0'));
}

/**
 * Splits an integer amount by weights with the largest-remainder method: the parts are integers,
 * proportional to the weights, and always add up exactly to `total` (never a float). With all
 * weights at zero the split is even.
 */
export function splitByWeights(total: number, weights: readonly number[]): number[] {
  if (!weights.length) return [];
  if (!Number.isSafeInteger(total) || total < 0)
    throw new Error('total must be a safe integer ≥ 0');
  const w = weights.every((x) => x === 0) ? weights.map(() => 1) : weights;
  if (w.some((x) => !Number.isSafeInteger(x) || x < 0))
    throw new Error('weights must be integers ≥ 0');
  const sum = BigInt(w.reduce((a, b) => a + b, 0));
  const t = BigInt(total);
  const base = w.map((x) => (t * BigInt(x)) / sum);
  const rest = w.map((x, i) => ({ i, r: (t * BigInt(x)) % sum }));
  let left = Number(t - base.reduce((a, b) => a + b, 0n));
  rest.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  const out = base.map(Number);
  for (const { i } of rest) {
    if (left <= 0) break;
    out[i]! += 1;
    left -= 1;
  }
  return out;
}

/** Time of day `HH:mm` ↔ minutes after midnight (therapist hours). */
export function minutesToHhmm(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}
export function hhmmToMinutes(hhmm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) throw new Error(`Invalid time ${hhmm}`);
  return Number(m[1]) * 60 + Number(m[2]);
}
