import { describe, expect, it } from 'vitest';
import { computeMetrics, lateMinutesOf, matchShift } from '../src/modules/hr/clock-math.js';
import {
  blockingConflicts,
  detectConflicts,
  plannedMinutes,
  type ShiftSpan,
} from '../src/modules/hr/conflicts.js';
import { balanceOf, countInYear, countLeaveDays, daysOf } from '../src/modules/hr/leave-math.js';

const H = 3_600_000;
const at = (iso: string) => new Date(iso);
const span = (date: string, startH: number, endH: number, extra: Partial<ShiftSpan> = {}) => {
  const base = Date.parse(`${date}T00:00:00Z`);
  return {
    employeeId: 'e1',
    date,
    start: base + startH * H,
    end: base + endH * H,
    ...extra,
  } satisfies ShiftSpan;
};
const opts = (coveredDays: string[], extra = {}) => ({
  minRestMinutes: 11 * 60,
  maxWeeklyMinutes: 48 * 60,
  coveredDays,
  ...extra,
});

describe('planning conflicts (pure)', () => {
  it('flags a second shift the same day as a blocking double shift', () => {
    const c = detectConflicts(
      span('2027-03-15', 14, 22),
      [span('2027-03-15', 6, 14, { id: 'a' })],
      [],
      opts(['2027-03-15']),
    );
    expect(c.map((x) => x.kind)).toContain('DOUBLE_SHIFT');
    expect(blockingConflicts(c).length).toBeGreaterThan(0);
  });

  it('flags an approved leave as blocking and a pending one as a warning', () => {
    const cand = span('2027-03-16', 8, 16);
    const approved = detectConflicts(
      cand,
      [],
      [{ id: 'l', from: '2027-03-15', to: '2027-03-17', status: 'APPROVED' }],
      opts(['2027-03-16']),
    );
    expect(approved.find((x) => x.kind === 'LEAVE')?.blocking).toBe(true);
    const pending = detectConflicts(
      cand,
      [],
      [{ id: 'l', from: '2027-03-16', to: '2027-03-16', status: 'REQUESTED' }],
      opts(['2027-03-16']),
    );
    const w = pending.find((x) => x.kind === 'LEAVE_PENDING');
    expect(w?.blocking).toBe(false);
    expect(blockingConflicts(pending)).toHaveLength(0);
  });

  it('enforces the configurable minimal rest, acknowledgeable by the planner', () => {
    const night = span('2027-03-15', 18, 30, { id: 'n' }); // ends 06:00 next day
    const early = span('2027-03-16', 8, 16);
    const c = detectConflicts(early, [night], [], opts(['2027-03-16']));
    const rest = c.find((x) => x.kind === 'REST');
    expect(rest?.minutes).toBe(120);
    expect(rest?.limit).toBe(660);
    expect(blockingConflicts(c)).not.toHaveLength(0);
    expect(blockingConflicts(c, ['REST'])).toHaveLength(0);
    // A smaller configured rest lets the same pair through.
    const relaxed = detectConflicts(
      early,
      [night],
      [],
      opts(['2027-03-16'], { minRestMinutes: 60 }),
    );
    expect(relaxed.find((x) => x.kind === 'REST')).toBeUndefined();
  });

  it('warns above the weekly ceiling and counts planned hours net of breaks', () => {
    expect(plannedMinutes(span('2027-03-15', 8, 16, { breakMinutes: 60 }))).toBe(7 * 60);
    const week = ['15', '16', '17', '18', '19', '20'].map((d, i) =>
      span(`2027-03-${d}`, 8, 18, { id: `w${i}` }),
    );
    const c = detectConflicts(
      span('2027-03-21', 8, 18),
      week,
      [],
      opts(['2027-03-21'], { weekShifts: week }),
    );
    const m = c.find((x) => x.kind === 'MAX_HOURS');
    expect(m?.blocking).toBe(false);
    expect(m?.minutes).toBe(70 * 60);
  });

  it('ignores the shifts of other employees', () => {
    const c = detectConflicts(
      span('2027-03-15', 8, 16),
      [span('2027-03-15', 8, 16, { employeeId: 'other', id: 'x' })],
      [],
      opts(['2027-03-15']),
    );
    expect(c).toHaveLength(0);
  });
});

describe('timeclock arithmetic uses the zone it is given', () => {
  const settings = { lateGraceMinutes: 5, overtimeMinMinutes: 15, standardDayMinutes: 480 };
  // Shift 08:00-16:00 with a 30 minute break, in two zones.
  const lome = {
    startAt: at('2027-03-15T08:00:00Z'),
    endAt: at('2027-03-15T16:00:00Z'),
    breakMinutes: 30,
  };
  const kolkata = {
    startAt: at('2027-03-15T02:30:00Z'), // 08:00 IST
    endAt: at('2027-03-15T10:30:00Z'),
    breakMinutes: 30,
  };

  it('counts the whole delay once the grace period is exceeded', () => {
    expect(lateMinutesOf(at('2027-03-15T08:05:00Z'), lome, 5)).toBe(0);
    expect(lateMinutesOf(at('2027-03-15T08:12:00Z'), lome, 5)).toBe(12);
    expect(lateMinutesOf(at('2027-03-15T07:50:00Z'), lome, 5)).toBe(0);
    expect(lateMinutesOf(at('2027-03-15T08:30:00Z'), null, 5)).toBe(0);
  });

  it('computes late, early leave and overtime', () => {
    const late = computeMetrics(
      at('2027-03-15T08:20:00Z'),
      at('2027-03-15T16:00:00Z'),
      lome,
      'Africa/Lome',
      settings,
    );
    expect(late).toMatchObject({ lateMinutes: 20, earlyLeaveMinutes: 0, anomaly: 'LATE' });
    expect(late.workedMinutes).toBe(430);
    const early = computeMetrics(
      at('2027-03-15T08:00:00Z'),
      at('2027-03-15T15:00:00Z'),
      lome,
      'Africa/Lome',
      settings,
    );
    expect(early).toMatchObject({ earlyLeaveMinutes: 60, anomaly: 'EARLY_LEAVE' });
    const over = computeMetrics(
      at('2027-03-15T08:00:00Z'),
      at('2027-03-15T17:00:00Z'),
      lome,
      'Africa/Lome',
      settings,
    );
    expect(over).toMatchObject({ overtimeMinutes: 60, anomaly: 'OVERTIME' });
    // Below the overtime threshold: ignored.
    const small = computeMetrics(
      at('2027-03-15T08:00:00Z'),
      at('2027-03-15T16:10:00Z'),
      lome,
      'Africa/Lome',
      settings,
    );
    expect(small.overtimeMinutes).toBe(0);
  });

  it('keeps an open entry without worked time, and flags an entry left open', () => {
    const open = computeMetrics(at('2027-03-15T08:00:00Z'), null, lome, 'Africa/Lome', settings);
    expect(open.workedMinutes).toBeNull();
    const stale = computeMetrics(at('2027-03-15T08:00:00Z'), null, lome, 'Africa/Lome', settings, {
      openTooLong: true,
    });
    expect(stale.anomaly).toBe('MISSING_CLOCK_OUT');
  });

  it('flags an entry without a shift and uses the standard day for overtime', () => {
    const m = computeMetrics(
      at('2027-03-15T08:00:00Z'),
      at('2027-03-15T18:00:00Z'),
      null,
      'Africa/Lome',
      settings,
    );
    expect(m).toMatchObject({ anomaly: 'NO_SHIFT', overtimeMinutes: 120, workedMinutes: 600 });
  });

  it('derives the work date from the establishment zone, not from UTC', () => {
    // 23:30 UTC on the 15th is already the 16th in India (UTC+5:30), still the 15th in Lomé.
    const t = at('2027-03-15T23:30:00Z');
    expect(computeMetrics(t, null, null, 'Africa/Lome', settings).workDate).toBe('2027-03-15');
    expect(computeMetrics(t, null, null, 'Asia/Kolkata', settings).workDate).toBe('2027-03-16');
    // The same wall-clock shift gives the same delay in any zone.
    const a = computeMetrics(at('2027-03-15T08:20:00Z'), null, lome, 'Africa/Lome', settings);
    const b = computeMetrics(at('2027-03-15T02:50:00Z'), null, kolkata, 'Asia/Kolkata', settings);
    expect(a.lateMinutes).toBe(20);
    expect(b.lateMinutes).toBe(20);
    expect(b.workDate).toBe('2027-03-15');
  });

  it('matches the closest shift around the clock-in', () => {
    const morning = { startAt: at('2027-03-15T06:00:00Z'), endAt: at('2027-03-15T14:00:00Z') };
    const evening = { startAt: at('2027-03-15T14:00:00Z'), endAt: at('2027-03-15T22:00:00Z') };
    expect(matchShift(at('2027-03-15T05:30:00Z'), [morning, evening], 180)).toBe(morning);
    expect(matchShift(at('2027-03-15T13:50:00Z'), [morning, evening], 180)).toBe(evening);
    expect(matchShift(at('2027-03-15T02:00:00Z'), [morning, evening], 180)).toBeNull();
    expect(matchShift(at('2027-03-15T23:00:00Z'), [morning, evening], 180)).toBeNull();
  });
});

describe('leave arithmetic', () => {
  it('lists days and excludes configured weekdays (Sunday = 0)', () => {
    expect(daysOf('2027-03-14', '2027-03-16')).toEqual(['2027-03-14', '2027-03-15', '2027-03-16']);
    // 14 March 2027 is a Sunday.
    expect(countLeaveDays('2027-03-14', '2027-03-20', [0])).toBe(6);
    expect(countLeaveDays('2027-03-14', '2027-03-20', [])).toBe(7);
  });

  it('counts the days of a leave falling in a year', () => {
    expect(countInYear('2026-12-28', '2027-01-03', 2027, [])).toBe(3);
    expect(countInYear('2026-12-28', '2027-01-03', 2026, [])).toBe(4);
  });

  it('computes balances with pending days and an unlimited type', () => {
    expect(balanceOf(30, 10, 5)).toMatchObject({ remaining: 15 });
    expect(balanceOf(null, 10, 5).remaining).toBeNull();
  });
});
