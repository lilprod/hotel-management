/**
 * Local time of a property (IANA zone from `properties.timezone`, never hard-coded): the spa works
 * in local hours ("09:00") while appointments are stored as instants.
 */

const DAY_MS = 86_400_000;

function partsOf(at: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(at));
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return {
    year: v('year'),
    month: v('month'),
    day: v('day'),
    hour: v('hour') % 24,
    minute: v('minute'),
    second: v('second'),
  };
}

/** Offset (ms) of `timeZone` at instant `at`: local wall clock − UTC. */
export function zoneOffsetMs(at: number, timeZone: string): number {
  const p = partsOf(at, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - (at - (at % 1000));
}

/**
 * Instant of the local wall-clock time `day` + `minutes` in `timeZone`. Two passes settle the
 * offset around a DST change; a non-existent local time (spring gap) moves forward.
 */
export function localToInstant(day: string, minutes: number, timeZone: string): Date {
  const wall = Date.parse(`${day}T00:00:00.000Z`) + minutes * 60_000;
  let at = wall - zoneOffsetMs(wall, timeZone);
  const second = wall - zoneOffsetMs(at, timeZone);
  if (second !== at) at = second;
  return new Date(at);
}

/** Local calendar day (`YYYY-MM-DD`) of an instant. */
export function localDayOf(at: Date | number, timeZone: string): string {
  const p = partsOf(typeof at === 'number' ? at : at.getTime(), timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Local minutes after midnight of an instant. */
export function localMinutesOf(at: Date | number, timeZone: string): number {
  const p = partsOf(typeof at === 'number' ? at : at.getTime(), timeZone);
  return p.hour * 60 + p.minute;
}

/** Local `YYYY-MM-DDTHH:mm` of an instant (planning grid values). */
export function localStamp(at: Date | number, timeZone: string): string {
  const m = localMinutesOf(at, timeZone);
  return `${localDayOf(at, timeZone)}T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Day of week (0 = Sunday) of a `YYYY-MM-DD` day. */
export function weekdayOf(day: string): number {
  return new Date(Date.parse(`${day}T00:00:00.000Z`)).getUTCDay();
}

export function addDaysTo(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** [start, end) instants of a local day (23 or 25 hours around a DST change). */
export function localDayRange(day: string, timeZone: string): { start: Date; end: Date } {
  return {
    start: localToInstant(day, 0, timeZone),
    end: localToInstant(addDaysTo(day, 1), 0, timeZone),
  };
}
