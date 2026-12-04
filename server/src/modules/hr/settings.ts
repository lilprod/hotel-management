import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';

const scopes = ['PLATFORM', 'TENANT', 'PROPERTY'] as const;

/** Staff & HR settings (hierarchy PROPERTY > TENANT > PLATFORM > default). Nothing is hard-coded. */
export const hrSettings = {
  minRestHours: defineSetting({
    key: 'hr.min_rest_hours',
    schema: z.number().min(0).max(24),
    default: 11,
    scopes,
    description: 'Minimum rest between the end of a shift and the start of the next one, in hours',
  }),
  maxWeeklyHours: defineSetting({
    key: 'hr.max_weekly_hours',
    schema: z.number().int().min(1).max(168),
    default: 48,
    scopes,
    description: 'Planned hours per week above which the planning warns (breaks excluded)',
  }),
  lateGraceMinutes: defineSetting({
    key: 'hr.late_grace_minutes',
    schema: z.number().int().min(0).max(120),
    default: 5,
    scopes,
    description:
      'Minutes after the shift start (or before its end) that are not counted as a delay',
  }),
  overtimeMinMinutes: defineSetting({
    key: 'hr.overtime_min_minutes',
    schema: z.number().int().min(0).max(240),
    default: 15,
    scopes,
    description: 'Worked minutes beyond the plan under which no overtime is recorded',
  }),
  standardDayMinutes: defineSetting({
    key: 'hr.standard_day_minutes',
    schema: z.number().int().min(60).max(1440),
    default: 480,
    scopes,
    description: 'Worked minutes of a day without a planned shift above which they are overtime',
  }),
  shiftMatchWindowMinutes: defineSetting({
    key: 'hr.shift_match_window_minutes',
    schema: z.number().int().min(0).max(720),
    default: 180,
    scopes,
    description: 'A clock-in up to this many minutes before a shift starts is attached to it',
  }),
  openEntryMaxHours: defineSetting({
    key: 'hr.open_entry_max_hours',
    schema: z.number().int().min(1).max(48),
    default: 16,
    scopes,
    description: 'An entry still open after this many hours is flagged (forgotten clock-out)',
  }),
  pinMaxAttempts: defineSetting({
    key: 'hr.pin_max_attempts',
    schema: z.number().int().min(1).max(20),
    default: 5,
    scopes,
    description: 'Wrong PIN attempts before the employee PIN is locked',
  }),
  pinLockMinutes: defineSetting({
    key: 'hr.pin_lock_minutes',
    schema: z.number().int().min(1).max(1440),
    default: 15,
    scopes,
    description: 'Duration of the PIN lock after too many failures, in minutes',
  }),
  pinLength: defineSetting({
    key: 'hr.pin_length',
    schema: z.number().int().min(4).max(8),
    default: 4,
    scopes,
    description: 'Minimum number of digits of a timeclock PIN',
  }),
  leaveExcludedWeekdays: defineSetting({
    key: 'hr.leave_excluded_weekdays',
    schema: z.array(z.number().int().min(0).max(6)).max(6),
    default: [0] as number[],
    scopes,
    description: 'Weekdays (0 = Sunday) that are not counted in a leave duration',
  }),
};
