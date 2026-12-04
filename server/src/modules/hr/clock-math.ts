/**
 * Timeclock arithmetic (OP-42), pure: delays, early leaves, worked time and overtime of one
 * entry against its planned shift. Local days use the time zone of the establishment, always
 * passed in (never a constant).
 */
import { localDayOf } from '../spa/time.js';

const MIN = 60_000;

export interface PlannedShift {
  startAt: Date;
  endAt: Date;
  breakMinutes: number;
}

export interface ClockSettings {
  lateGraceMinutes: number;
  overtimeMinMinutes: number;
  standardDayMinutes: number;
}

export type Anomaly = 'NO_SHIFT' | 'LATE' | 'EARLY_LEAVE' | 'OVERTIME' | 'MISSING_CLOCK_OUT';

export interface EntryMetrics {
  /** Local day of the clock-in. */
  workDate: string;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  /** Null while the entry is open. */
  workedMinutes: number | null;
  overtimeMinutes: number;
  anomaly: Anomaly | null;
}

const minutesBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / MIN);

/** Delay after the grace period; the whole delay is counted once the grace is exceeded. */
export function lateMinutesOf(clockIn: Date, shift: PlannedShift | null, graceMinutes: number) {
  if (!shift) return 0;
  const late = minutesBetween(shift.startAt, clockIn);
  return late > graceMinutes ? late : 0;
}

export function computeMetrics(
  clockIn: Date,
  clockOut: Date | null,
  shift: PlannedShift | null,
  timeZone: string,
  s: ClockSettings,
  opts: { openTooLong?: boolean } = {},
): EntryMetrics {
  const workDate = localDayOf(clockIn, timeZone);
  const lateMinutes = lateMinutesOf(clockIn, shift, s.lateGraceMinutes);
  if (!clockOut)
    return {
      workDate,
      lateMinutes,
      earlyLeaveMinutes: 0,
      workedMinutes: null,
      overtimeMinutes: 0,
      anomaly: opts.openTooLong ? 'MISSING_CLOCK_OUT' : lateMinutes ? 'LATE' : null,
    };

  const gross = Math.max(0, minutesBetween(clockIn, clockOut));
  // The planned break is deducted only when the person stayed at least as long as the break.
  const breakMin = shift && gross > shift.breakMinutes ? shift.breakMinutes : 0;
  const workedMinutes = gross - breakMin;

  let earlyLeaveMinutes = 0;
  let overtimeMinutes = 0;
  if (shift) {
    const early = minutesBetween(clockOut, shift.endAt);
    earlyLeaveMinutes = early > s.lateGraceMinutes ? early : 0;
    const planned = Math.max(0, minutesBetween(shift.startAt, shift.endAt) - shift.breakMinutes);
    const over = workedMinutes - planned;
    overtimeMinutes = over > 0 && over >= s.overtimeMinMinutes ? over : 0;
  } else {
    const over = workedMinutes - s.standardDayMinutes;
    overtimeMinutes = over > 0 && over >= s.overtimeMinMinutes ? over : 0;
  }

  const anomaly: Anomaly | null = !shift
    ? 'NO_SHIFT'
    : lateMinutes
      ? 'LATE'
      : earlyLeaveMinutes
        ? 'EARLY_LEAVE'
        : overtimeMinutes
          ? 'OVERTIME'
          : null;
  return { workDate, lateMinutes, earlyLeaveMinutes, workedMinutes, overtimeMinutes, anomaly };
}

/** Shift an entry belongs to: the closest start among shifts the clock-in falls in or just before. */
export function matchShift<T extends { startAt: Date; endAt: Date }>(
  clockIn: Date,
  shifts: readonly T[],
  windowMinutes: number,
): T | null {
  const t = clockIn.getTime();
  let best: T | null = null;
  let bestGap = Infinity;
  for (const s of shifts) {
    const from = s.startAt.getTime() - windowMinutes * MIN;
    if (t < from || t >= s.endAt.getTime()) continue;
    const gap = Math.abs(t - s.startAt.getTime());
    if (gap < bestGap) {
      best = s;
      bestGap = gap;
    }
  }
  return best;
}
