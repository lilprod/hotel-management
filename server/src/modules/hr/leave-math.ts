/** Leave arithmetic (OP-45), pure. Dates are local calendar days `YYYY-MM-DD`, bounds inclusive. */
import { addDaysTo, weekdayOf } from '../spa/time.js';

/** Days of the range, one entry per calendar day. */
export function daysOf(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDaysTo(d, 1)) out.push(d);
  return out;
}

/** Counted days: calendar days of the range except the excluded weekdays (0 = Sunday). */
export function countLeaveDays(from: string, to: string, excludedWeekdays: readonly number[]) {
  return daysOf(from, to).filter((d) => !excludedWeekdays.includes(weekdayOf(d))).length;
}

/** Counted days falling in `year` (a leave can straddle two years). */
export function countInYear(
  from: string,
  to: string,
  year: number,
  excludedWeekdays: readonly number[],
) {
  return countLeaveDays(
    from < `${year}-01-01` ? `${year}-01-01` : from,
    to > `${year}-12-31` ? `${year}-12-31` : to,
    excludedWeekdays,
  );
}

export const overlapsRange = (a: { from: string; to: string }, b: { from: string; to: string }) =>
  a.from <= b.to && b.from <= a.to;

export interface BalanceLine {
  allowance: number | null;
  used: number;
  pending: number;
  remaining: number | null;
}

export function balanceOf(allowance: number | null, used: number, pending: number): BalanceLine {
  return {
    allowance,
    used,
    pending,
    remaining: allowance === null ? null : allowance - used - pending,
  };
}
