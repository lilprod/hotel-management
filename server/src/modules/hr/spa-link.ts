/**
 * Bridge between the staff module and the spa availabilities (L13 hook).
 *
 * - A therapist whose `hours_source` is `HR` has its working hours derived from the PUBLISHED
 *   shifts of its employee (`staff_schedules`); drafts never reach the spa. A `MANUAL` therapist
 *   keeps its weekly hours.
 * - Approved leaves make every therapist of the employee unavailable (both modes).
 *
 * The planned break of a shift is not removed from the working interval (its position is not
 * modelled). Intervals never span midnight (spa engine rule): an overnight shift is cut there.
 * Only the days of the queried window are produced, so the weekday-based hours of the spa engine
 * stay unambiguous.
 */
import type { TransactionClient } from '@hm/database';
import { addDaysTo, localDayOf, localMinutesOf, localToInstant, weekdayOf } from '../spa/time.js';

type Models = 'employee' | 'staffSchedule' | 'leave';
/** The request client or an open transaction: both expose the same delegates. */

type AnyDb = object; // typed structurally to avoid deep generic comparisons of Prisma clients
type Db = Pick<TransactionClient, Models>;

export interface HrInterval {
  start: number;
  end: number;
}

export interface HrAvailability {
  /** Working intervals of the days of the window (weekday-based, as the spa hours). */
  hours: { weekday: number; startMin: number; endMin: number }[];
  /** Approved leaves, as busy ranges. */
  leaves: HrInterval[];
  /** Local day + interval of the shifts, for planning displays. */
  days: { date: string; startMin: number; endMin: number }[];
}

const DAY = 86_400_000;

/** Availabilities of employees over `[window.start, window.end)` in the property time zone. */
export async function hrAvailability(
  anyDb: AnyDb,
  employeeIds: readonly string[],
  window: HrInterval,
  tz: string,
): Promise<Map<string, HrAvailability>> {
  const db = anyDb as unknown as Db;
  const out = new Map<string, HrAvailability>();
  for (const id of employeeIds) out.set(id, { hours: [], leaves: [], days: [] });
  if (!employeeIds.length) return out;
  const firstDay = localDayOf(window.start, tz);
  const lastDay = localDayOf(window.end - 1, tz);
  const [shifts, leaves] = await Promise.all([
    db.staffSchedule.findMany({
      where: {
        employeeId: { in: [...employeeIds] },
        status: 'PUBLISHED',
        startAt: { lt: new Date(window.end + DAY) },
        endAt: { gt: new Date(window.start - DAY) },
      },
      select: { employeeId: true, startAt: true, endAt: true },
    }),
    db.leave.findMany({
      where: {
        employeeId: { in: [...employeeIds] },
        status: 'APPROVED',
        fromDate: { lte: new Date(`${lastDay}T00:00:00.000Z`) },
        toDate: { gte: new Date(`${firstDay}T00:00:00.000Z`) },
      },
      select: { employeeId: true, fromDate: true, toDate: true },
    }),
  ]);
  for (const s of shifts) {
    const a = out.get(s.employeeId)!;
    const startDay = localDayOf(s.startAt, tz);
    const endDay = localDayOf(new Date(s.endAt.getTime() - 1), tz);
    const startMin = localMinutesOf(s.startAt, tz);
    const endMin = endDay === startDay ? localMinutesOf(s.endAt, tz) || 1440 : 1440;
    const parts = [{ date: startDay, startMin, endMin }];
    if (endDay > startDay)
      parts.push({ date: endDay, startMin: 0, endMin: localMinutesOf(s.endAt, tz) || 1440 });
    for (const p of parts) {
      if (p.date < firstDay || p.date > lastDay || p.endMin <= p.startMin) continue;
      a.days.push(p);
      a.hours.push({ weekday: weekdayOf(p.date), startMin: p.startMin, endMin: p.endMin });
    }
  }
  for (const l of leaves) {
    const from = l.fromDate.toISOString().slice(0, 10);
    const to = l.toDate.toISOString().slice(0, 10);
    out.get(l.employeeId)!.leaves.push({
      start: localToInstant(from, 0, tz).getTime(),
      end: localToInstant(addDaysTo(to, 1), 0, tz).getTime(),
    });
  }
  return out;
}

export interface DayStatus {
  /** A published shift covers the day. */
  scheduled: boolean;
  /** An approved leave covers the day. */
  onLeave: boolean;
  /** Local `HH:mm` bounds of the shift, when scheduled. */
  shift: { start: string; end: string } | null;
}

const hhmm = (m: number) =>
  `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * Presence of staff accounts on one local day: used by the housekeeping and maintenance pick lists
 * (agents / technicians) to flag who is on leave or on a shift. Users without an employee file are
 * absent from the result (neutral: nothing is known about them).
 */
export async function dayStatusByUser(
  db: AnyDb,
  userIds: readonly string[],
  date: string,
  tz: string,
): Promise<Map<string, DayStatus>> {
  const dbx = db as unknown as Db;
  const out = new Map<string, DayStatus>();
  if (!userIds.length) return out;
  const emps = await dbx.employee.findMany({
    where: { userId: { in: [...userIds] }, deletedAt: null },
    select: { id: true, userId: true },
  });
  if (!emps.length) return out;
  const av = await hrAvailability(
    db,
    emps.map((e) => e.id),
    {
      start: localToInstant(date, 0, tz).getTime(),
      end: localToInstant(addDaysTo(date, 1), 0, tz).getTime(),
    },
    tz,
  );
  for (const e of emps) {
    const a = av.get(e.id)!;
    const d = a.days.find((x) => x.date === date);
    out.set(e.userId!, {
      scheduled: !!d,
      onLeave: a.leaves.length > 0,
      shift: d ? { start: hhmm(d.startMin), end: hhmm(d.endMin) } : null,
    });
  }
  return out;
}
