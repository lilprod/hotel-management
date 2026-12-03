/**
 * Slot engine of the spa (OP-62), pure: no database, no clock. Given a treatment, a local day,
 * the therapists (skills, gender, weekly hours, busy ranges) and the treatment rooms
 * (capabilities, busy ranges), it lists the start times where a qualified therapist AND a
 * compatible room are both free for the whole busy range of the appointment:
 *
 *   [start − preparation, start + duration + cleaning)
 *
 * The range must fit inside one working interval of the therapist (local hours of the property
 * time zone) and avoid the spa closures. Proposals are sorted by time, then by preference
 * (requested gender, requested therapist), then by the lightest therapist day (fair load).
 *
 * The engine only proposes; the database guarantees (GiST exclusion on the same busy range)
 * that two concurrent bookings of one slot cannot both succeed.
 */
import { localToInstant, weekdayOf } from './time.js';

export interface Interval {
  /** Epoch milliseconds, end exclusive. */
  start: number;
  end: number;
}

export interface EngineService {
  durationMin: number;
  prepMin: number;
  bufferMin: number;
  /** Skill the therapist must have (`therapists.skills`), if any. */
  requiredSkill?: string | null | undefined;
  /** Capability the room must have (`treatment_rooms.capabilities`), if any. */
  roomTypeRequired?: string | null | undefined;
  /** Catalogue preference (`F` / `M`), used when the client states none. */
  preferredTherapistGender?: string | null | undefined;
}

export interface EngineTherapist {
  id: string;
  name: string;
  gender?: string | null | undefined;
  skills: readonly string[];
  /** Weekly hours: weekday 0 (Sunday) … 6, minutes after local midnight, end exclusive. */
  hours: readonly { weekday: number; startMin: number; endMin: number }[];
  /** Appointments (busy ranges) and absences. */
  busy: readonly Interval[];
}

export interface EngineRoom {
  id: string;
  name: string;
  capabilities: readonly string[];
  /** Appointments (busy ranges) and maintenance. */
  busy: readonly Interval[];
}

export interface SlotQuery {
  /** Local day `YYYY-MM-DD`. */
  day: string;
  timeZone: string;
  /** Grid of the proposed start times, in minutes from local midnight (default 15). */
  stepMin?: number;
  /** Nothing starting before this instant is proposed (now). */
  notBefore?: number;
  /** Client preference (soft): `F` / `M`. */
  gender?: string | null | undefined;
  /** Hard filter: only this gender. */
  strictGender?: boolean;
  /** Hard filter: only this therapist / this room. */
  therapistId?: string | null | undefined;
  roomId?: string | null | undefined;
  /** Spa closures of the day. */
  closures?: readonly Interval[];
  /** Appointment being moved: its own busy ranges are ignored. */
  ignore?: readonly Interval[];
}

export interface Slot {
  /** Treatment start / end (ISO instants). */
  start: string;
  end: string;
  /** Busy range including preparation and cleaning. */
  blockStart: string;
  blockEnd: string;
  therapistId: string;
  therapistName: string;
  therapistGender: string | null;
  roomId: string | null;
  roomName: string | null;
  /** The therapist matches the requested (or catalogue) gender. */
  genderMatch: boolean;
  /** Ranking key: lower is better (0 = best). */
  rank: number;
}

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;
const MIN = 60_000;

const qualified = (t: EngineTherapist, s: EngineService) =>
  !s.requiredSkill || t.skills.includes(s.requiredSkill);
const compatible = (r: EngineRoom, s: EngineService) =>
  !s.roomTypeRequired || r.capabilities.includes(s.roomTypeRequired);

/** Removes the ranges of the moved appointment from a busy list. */
function without(busy: readonly Interval[], ignore: readonly Interval[]): Interval[] {
  if (!ignore.length) return [...busy];
  return busy.filter((b) => !ignore.some((i) => i.start === b.start && i.end === b.end));
}

/** Minutes the therapist is already booked on the day (fair-load ranking). */
const loadOf = (busy: readonly Interval[], day: Interval) =>
  busy.reduce(
    (sum, b) => sum + Math.max(0, Math.min(b.end, day.end) - Math.max(b.start, day.start)),
    0,
  ) / MIN;

/**
 * Free slots of `service` on the local day. Rooms are mandatory when the property has any
 * (one compatible free room is picked, in the given order); with no room at all the treatment
 * only needs a therapist.
 */
export function findSlots(
  service: EngineService,
  therapists: readonly EngineTherapist[],
  rooms: readonly EngineRoom[],
  q: SlotQuery,
): Slot[] {
  if (service.durationMin <= 0) return [];
  const step = Math.max(5, q.stepMin ?? 15);
  const weekday = weekdayOf(q.day);
  const ignore = q.ignore ?? [];
  const closures = q.closures ?? [];
  const wanted = q.gender ?? service.preferredTherapistGender ?? null;
  const dayRange = {
    start: localToInstant(q.day, 0, q.timeZone).getTime(),
    end: localToInstant(q.day, 1440, q.timeZone).getTime(),
  };
  const usableRooms = rooms
    .filter((r) => compatible(r, service) && (!q.roomId || r.id === q.roomId))
    .map((r) => ({ ...r, busy: without(r.busy, ignore) }));
  const needRoom = rooms.length > 0;
  if (needRoom && !usableRooms.length) return [];

  const out: Slot[] = [];
  for (const t of therapists) {
    if (!qualified(t, service)) continue;
    if (q.therapistId && t.id !== q.therapistId) continue;
    if (q.strictGender && wanted && t.gender !== wanted) continue;
    const busy = without(t.busy, ignore);
    const load = loadOf(busy, dayRange);
    const genderMatch = !wanted || t.gender === wanted;
    for (const h of t.hours) {
      if (h.weekday !== weekday) continue;
      const work = {
        start: localToInstant(q.day, h.startMin, q.timeZone).getTime(),
        end: localToInstant(q.day, h.endMin, q.timeZone).getTime(),
      };
      // Treatment starts on the grid, the preparation must fit in the working interval too.
      const first = Math.ceil((h.startMin + service.prepMin) / step) * step;
      for (let m = first; m + service.durationMin + service.bufferMin <= h.endMin; m += step) {
        const start = localToInstant(q.day, m, q.timeZone).getTime();
        const end = start + service.durationMin * MIN;
        const block = { start: start - service.prepMin * MIN, end: end + service.bufferMin * MIN };
        if (block.start < work.start || block.end > work.end) continue;
        if (q.notBefore !== undefined && start < q.notBefore) continue;
        if (closures.some((c) => overlaps(c, block))) continue;
        if (busy.some((b) => overlaps(b, block))) continue;
        let room: (typeof usableRooms)[number] | undefined;
        if (needRoom) {
          room = usableRooms.find((r) => !r.busy.some((b) => overlaps(b, block)));
          if (!room) continue;
        }
        out.push({
          start: new Date(start).toISOString(),
          end: new Date(end).toISOString(),
          blockStart: new Date(block.start).toISOString(),
          blockEnd: new Date(block.end).toISOString(),
          therapistId: t.id,
          therapistName: t.name,
          therapistGender: t.gender ?? null,
          roomId: room?.id ?? null,
          roomName: room?.name ?? null,
          genderMatch,
          rank: (genderMatch ? 0 : 1000) + Math.min(999, Math.round(load)),
        });
      }
    }
  }
  const seen = new Set<string>();
  return out
    .sort(
      (a, b) =>
        a.start.localeCompare(b.start) ||
        a.rank - b.rank ||
        a.therapistName.localeCompare(b.therapistName),
    )
    .filter((s) => {
      const k = `${s.start}|${s.therapistId}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

/**
 * Checks one precise proposal (booking or move): the therapist works then, both resources are
 * free and qualified. Returns the reason of a refusal, or null.
 */
export function checkSlot(
  service: EngineService,
  therapist: EngineTherapist,
  room: EngineRoom | null,
  roomsExist: boolean,
  startAt: Date,
  q: Pick<SlotQuery, 'timeZone' | 'closures' | 'ignore'>,
): string | null {
  if (!qualified(therapist, service)) return 'THERAPIST_NOT_QUALIFIED';
  if (roomsExist && !room) return 'ROOM_REQUIRED';
  if (room && !compatible(room, service)) return 'ROOM_NOT_COMPATIBLE';
  const start = startAt.getTime();
  const block = {
    start: start - service.prepMin * MIN,
    end: start + (service.durationMin + service.bufferMin) * MIN,
  };
  const ignore = q.ignore ?? [];
  // The working interval is looked up on the local day of the block start and the day before
  // (an interval never spans midnight, but the block can start the previous evening).
  const inHours = [0, -1].some((shift) => {
    const ref = new Date(block.start + shift * 86_400_000);
    const day = ref.toISOString().slice(0, 10);
    const days = [
      day,
      new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10),
    ];
    return days.some((d) =>
      therapist.hours.some((h) => {
        if (h.weekday !== weekdayOf(d)) return false;
        const ws = localToInstant(d, h.startMin, q.timeZone).getTime();
        const we = localToInstant(d, h.endMin, q.timeZone).getTime();
        return block.start >= ws && block.end <= we;
      }),
    );
  });
  if (!inHours) return 'OUTSIDE_HOURS';
  if ((q.closures ?? []).some((c) => overlaps(c, block))) return 'SPA_CLOSED';
  if (without(therapist.busy, ignore).some((b) => overlaps(b, block))) return 'THERAPIST_BUSY';
  if (room && without(room.busy, ignore).some((b) => overlaps(b, block))) return 'ROOM_BUSY';
  return null;
}
