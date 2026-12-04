/**
 * Planning conflicts (OP-41), pure: no database, no clock. A candidate shift is compared with the
 * other shifts and the leaves of the same employee.
 *
 * - `DOUBLE_SHIFT` (blocking): another shift the same local day, or overlapping in time.
 * - `LEAVE` (blocking): the shift falls on a day of an approved leave.
 * - `LEAVE_PENDING` (warning): a leave request not decided yet covers the day.
 * - `REST` (blocking unless acknowledged): less than the minimal rest between two shifts.
 * - `MAX_HOURS` (warning): planned hours of the week above the configured ceiling.
 */
export type ConflictKind = 'DOUBLE_SHIFT' | 'LEAVE' | 'LEAVE_PENDING' | 'REST' | 'MAX_HOURS';

export interface ShiftSpan {
  id?: string | undefined;
  employeeId: string;
  /** Local day `YYYY-MM-DD` the shift belongs to (its start day). */
  date: string;
  /** Epoch ms, end exclusive. */
  start: number;
  end: number;
  breakMinutes?: number;
}

export interface LeaveSpan {
  id?: string;
  /** Local days, inclusive. */
  from: string;
  to: string;
  status: 'REQUESTED' | 'APPROVED';
}

export interface Conflict {
  kind: ConflictKind;
  blocking: boolean;
  employeeId: string;
  date: string;
  /** Other shift or leave involved. */
  refId?: string | undefined;
  /** Rest too short: actual gap in minutes; weekly hours: planned minutes. */
  minutes?: number | undefined;
  /** Required rest / ceiling in minutes. */
  limit?: number | undefined;
}

export interface ConflictOptions {
  minRestMinutes: number;
  maxWeeklyMinutes: number;
  /** Local days (`YYYY-MM-DD`) the shift covers (start day, and the next one when overnight). */
  coveredDays: readonly string[];
  /** Shifts of the same employee in the same planning week (candidate excluded). */
  weekShifts?: readonly ShiftSpan[];
}

const MIN = 60_000;

export const plannedMinutes = (s: Pick<ShiftSpan, 'start' | 'end' | 'breakMinutes'>) =>
  Math.max(0, Math.round((s.end - s.start) / MIN) - (s.breakMinutes ?? 0));

export function detectConflicts(
  candidate: ShiftSpan,
  others: readonly ShiftSpan[],
  leaves: readonly LeaveSpan[],
  opts: ConflictOptions,
): Conflict[] {
  const out: Conflict[] = [];
  const mine = others.filter((o) => o.employeeId === candidate.employeeId && o.id !== candidate.id);
  const base = { employeeId: candidate.employeeId, date: candidate.date };

  for (const o of mine) {
    if (o.date === candidate.date || (o.start < candidate.end && candidate.start < o.end))
      out.push({ ...base, kind: 'DOUBLE_SHIFT', blocking: true, refId: o.id });
  }

  for (const l of leaves) {
    if (!opts.coveredDays.some((d) => d >= l.from && d <= l.to)) continue;
    out.push({
      ...base,
      kind: l.status === 'APPROVED' ? 'LEAVE' : 'LEAVE_PENDING',
      blocking: l.status === 'APPROVED',
      refId: l.id,
    });
  }

  const doubled = new Set(out.filter((c) => c.kind === 'DOUBLE_SHIFT').map((c) => c.refId));
  for (const o of mine) {
    if (doubled.has(o.id)) continue;
    const gap =
      o.end <= candidate.start
        ? (candidate.start - o.end) / MIN
        : candidate.end <= o.start
          ? (o.start - candidate.end) / MIN
          : null;
    if (gap !== null && gap < opts.minRestMinutes)
      out.push({
        ...base,
        kind: 'REST',
        blocking: true,
        refId: o.id,
        minutes: Math.round(gap),
        limit: opts.minRestMinutes,
      });
  }

  const week = [...(opts.weekShifts ?? mine), candidate].filter(
    (s, i, all) => all.findIndex((x) => (x.id ?? '') === (s.id ?? '') && x.start === s.start) === i,
  );
  const total = week.reduce((sum, s) => sum + plannedMinutes(s), 0);
  if (opts.maxWeeklyMinutes > 0 && total > opts.maxWeeklyMinutes)
    out.push({
      ...base,
      kind: 'MAX_HOURS',
      blocking: false,
      minutes: total,
      limit: opts.maxWeeklyMinutes,
    });
  return out;
}

/** Blocking conflicts left once the acknowledged kinds are set aside (only REST can be). */
export function blockingConflicts(
  conflicts: readonly Conflict[],
  acknowledge: readonly ConflictKind[] = [],
): Conflict[] {
  return conflicts.filter(
    (c) => c.blocking && !(c.kind === 'REST' && acknowledge.includes('REST')),
  );
}
