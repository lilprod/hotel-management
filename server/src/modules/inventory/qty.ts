/**
 * Quantities are exact: stored as NUMERIC(14,3), handled here as integers in thousandths of a
 * unit ("milli", BigInt) and money as integer minor units. No floating-point arithmetic ever
 * touches a stock figure or an amount.
 *
 * Rounding rule (documented once, used everywhere): every division is rounded half away from
 * zero to the nearest integer (`mulDivRound`). That applies to the weighted average cost
 * (integer minor units per stock unit) and to the value of a movement (`qty x unit cost`).
 */

export const MILLI = 1000n;

/** Parses a decimal string / number into thousandths (a 4th decimal rounds half away from zero). */
export function toMilli(v: number | string | { toFixed(d: number): string }): bigint {
  const s = typeof v === 'string' ? v : v.toFixed(3);
  const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(s.trim());
  if (!m) throw new Error(`Invalid quantity ${s}`);
  const frac = (m[3] ?? '').padEnd(4, '0');
  let n = BigInt(m[2]!) * MILLI + BigInt(frac.slice(0, 3));
  if (frac.charCodeAt(3) >= 53) n += 1n; // '5' and above
  return m[1] ? -n : n;
}

/** Thousandths -> NUMERIC string ("12.500"), accepted by Prisma for Decimal columns. */
export function milliString(m: bigint): string {
  const neg = m < 0n;
  const a = neg ? -m : m;
  return `${neg ? '-' : ''}${a / MILLI}.${(a % MILLI).toString().padStart(3, '0')}`;
}

/** Thousandths -> JSON number (exact below 2^53 / 1000). */
export const milliNumber = (m: bigint): number => Number(m) / 1000;

/** `a * b / d`, rounded half away from zero (d > 0). */
export function mulDivRound(a: bigint, b: bigint, d: bigint): bigint {
  if (d <= 0n) throw new Error('Division by a non-positive number');
  const n = a * b;
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const q = (2n * abs + d) / (2n * d);
  return neg ? -q : q;
}

/** Value of `milli` thousandths of a unit at `unitCost` minor units per unit. */
export const valueOf = (milli: bigint, unitCost: bigint): bigint =>
  mulDivRound(milli, unitCost, MILLI);

/**
 * Weighted average cost after receiving `inMilli` at `inCost` on top of `onHandMilli` at `avg`
 * (integer minor units per stock unit, rounded half away from zero). An empty or negative stock
 * takes the cost of the receipt.
 */
export function weightedAverage(
  onHandMilli: bigint,
  avg: bigint,
  inMilli: bigint,
  inCost: bigint,
): bigint {
  if (inMilli <= 0n) return avg;
  const base = onHandMilli > 0n ? onHandMilli : 0n;
  if (base === 0n) return inCost;
  return mulDivRound(base * avg + inMilli * inCost, 1n, base + inMilli);
}
