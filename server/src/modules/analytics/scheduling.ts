/**
 * Calendar maths of the scheduled reports (OP-104): next due instant in the time zone of the
 * property, and the period a run reports on. Pure functions, no I/O.
 */
import type { ReportFrequency } from '@hm/shared';
import { addDays } from '../availability/dates.js';
import { localDayOf, localToInstant } from '../spa/time.js';
import { lastDayOfMonth, shiftMonthStart } from './kpi.js';

export interface ScheduleRule {
  frequency: ReportFrequency;
  /** ISO weekday 1 (Monday) to 7. */
  weekday?: number | null | undefined;
  monthDay?: number | null | undefined;
  /** Local "HH:MM". */
  sendTime: string;
  timezone: string;
}

/** ISO weekday (1 = Monday ... 7 = Sunday) of a `YYYY-MM-DD` day. */
export function isoWeekday(day: string): number {
  const d = new Date(`${day}T00:00:00.000Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

function matches(rule: ScheduleRule, day: string): boolean {
  if (rule.frequency === 'DAILY') return true;
  if (rule.frequency === 'WEEKLY') return isoWeekday(day) === rule.weekday;
  return Number(day.slice(8, 10)) === rule.monthDay;
}

/** First due instant strictly after `after` (local date + time in the rule's time zone). */
export function nextRun(rule: ScheduleRule, after: Date): Date {
  const [hh, mm] = rule.sendTime.split(':').map(Number) as [number, number];
  const start = localDayOf(after, rule.timezone);
  for (let i = 0; i <= 62; i++) {
    const day = addDays(start, i);
    if (!matches(rule, day)) continue;
    const at = localToInstant(day, hh * 60 + mm, rule.timezone);
    if (at.getTime() > after.getTime()) return at;
  }
  throw new Error('No next run found');
}

/** Local day of a run: the key of its delivery (one per schedule and run). */
export const runKeyOf = (at: Date, timeZone: string) => localDayOf(at, timeZone);

/**
 * Period reported by the run of local day `runDay`: the previous day (daily), the previous
 * Monday-to-Sunday week (weekly) or the previous calendar month (monthly).
 */
export function periodOf(frequency: ReportFrequency, runDay: string): { from: string; to: string } {
  if (frequency === 'DAILY') {
    const d = addDays(runDay, -1);
    return { from: d, to: d };
  }
  if (frequency === 'WEEKLY') {
    const lastSunday = addDays(runDay, -isoWeekday(runDay));
    return { from: addDays(lastSunday, -6), to: lastSunday };
  }
  const from = shiftMonthStart(runDay, -1);
  return { from, to: lastDayOfMonth(from) };
}
