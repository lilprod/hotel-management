import type { AdminClient, Prisma } from '../src/index.js';
import { seedId, SEED_CURRENCY } from './common.js';
import { demoIds, type DemoTenantSpec } from './demo-common.js';
import { JESS_SLUG, JESS_SPEC } from './demo-jess.js';
import { LOME_SLUG, LOME_SPEC } from './demo-lome.js';
import { addDays, nightsFrom, priceNights, roomsOf, type RoomUnit } from './demo-reservations.js';
import { DAY, noise, simulate, type Profile } from './demo-analytics-model.js';

/**
 * Realistic order book of the demo hotels (L16, FIX-7): the handwritten reservations of
 * `demo-reservations.ts` are a handful of showcase stays; the dashboards and the forecast need a
 * book that looks like a hotel running at the occupancy of its history. This module adds, around
 * the business date, deterministic generated stays marked `custom_fields.seedBook`:
 *
 * - today: the arrivals and the departures of the day, and the stays in house so that the night
 *   of the business date is as occupied as the model of the history says (the day before +/- the
 *   arrivals and departures);
 * - the next 90 nights: CONFIRMED stays whose density decreases with the lead time (booking curve
 *   below), ~80 % of the history level at J+7, ~30 % at J+90;
 * - `created_at` / `confirmed_at` spread before each arrival (longer lead for far arrivals), which
 *   feeds the real pick-up curve of the forecast once a year of such data exists.
 *
 * Deterministic (no random: the noise derives from the stay index), idempotent (the generated rows
 * are removed and rebuilt from the same plan) and compatible with the handwritten stays: it fills
 * the free units around them and never uses a room that is blocked (out of order).
 */

const SPECS: Record<string, DemoTenantSpec> = { [LOME_SLUG]: LOME_SPEC, [JESS_SLUG]: JESS_SPEC };
const HORIZON = 90;
/** Share of the history-level occupancy already on the books, by lead time (days). */
const CURVE: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 0.93],
  [7, 0.82],
  [14, 0.72],
  [30, 0.56],
  [60, 0.38],
  [90, 0.3],
];
/** Demo guests that are neither a portal account, nor the VIP, nor the blacklisted one. */
const GUESTS = [4, 6, 8, 9];
const LENGTHS = [2, 3, 1, 2, 4, 3, 2, 5, 3, 2, 1, 4];
const CHANNELS = [
  { channel: 'FRONT_DESK', source: 'FRONT_DESK' },
  { channel: 'PORTAL', source: 'PORTAL' },
  { channel: 'PHONE', source: 'PHONE' },
  { channel: 'PORTAL', source: 'PORTAL' },
  { channel: 'AGENCY', source: 'AGENCY' },
  { channel: 'PHONE', source: 'PHONE' },
] as const;

/** Booking-curve share at `lead` days (linear between the knots). */
export function bookedShare(lead: number): number {
  for (let i = 1; i < CURVE.length; i++) {
    const [l1, v1] = CURVE[i]!;
    const [l0, v0] = CURVE[i - 1]!;
    if (lead <= l1) return v0 + ((v1 - v0) * (lead - l0)) / (l1 - l0);
  }
  return CURVE[CURVE.length - 1]![1];
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

interface PlannedStay {
  k: number;
  arrival: string;
  nights: number;
  unit: RoomUnit;
  status: 'CHECKED_IN' | 'CONFIRMED';
  createdAt: Date;
}

export interface BookPlan {
  stays: PlannedStay[];
  /** Rooms sold per night (generated + existing), from today. */
  occupied: Map<string, number>;
  targets: Map<string, number>;
}

export interface BookInput {
  slug: string;
  profile: Pick<Profile, 'slug' | 'rooms' | 'adr' | 'shares' | 'covers' | 'appointments'>;
  spec: DemoTenantSpec;
  today: string;
  /** Rooms with their housekeeping status. */
  hk: ReadonlyMap<string, string>;
  /** `roomId|night` of the rooms out of service. */
  blocked: ReadonlySet<string>;
  /** `roomId|night` already holding a reservation that this module did not generate. */
  taken: ReadonlySet<string>;
}

/** Pure planning of the generated stays (see the header). */
export function planBook(input: BookInput): BookPlan {
  const { profile, spec, today } = input;
  // A room that is out of order is never booked (its block only covers the days around the date).
  const units = roomsOf(input.slug, spec).filter((u) => input.hk.get(u.id) !== 'OUT_OF_ORDER');
  const tomorrow = addDays(today, 1);
  const taken = new Set(input.taken);
  const occupied = new Map<string, number>();
  const bump = (night: string) => occupied.set(night, (occupied.get(night) ?? 0) + 1);
  for (const key of input.taken) {
    const night = key.split('|')[1]!;
    if (night >= today) bump(night);
  }
  const free = (u: RoomUnit, nights: string[]) =>
    nights.every((n) => !taken.has(`${u.id}|${n}`) && !input.blocked.has(`${u.id}|${n}`));

  // Rooms that can be sold that night (not out of service) and the target of the booking curve.
  const targets = new Map<string, number>();
  for (let l = 0; l < HORIZON; l++) {
    const date = addDays(today, l);
    const available = units.filter((u) => !input.blocked.has(`${u.id}|${date}`)).length;
    const sim = simulate(
      { ...profile, rooms: available } as Profile,
      new Date(`${date}T00:00:00Z`),
    );
    targets.set(date, Math.round(((sim.sold / sim.available) * available * bookedShare(l))));
  }

  const stays: PlannedStay[] = [];
  let k = 0;
  const place = (
    arrival: string,
    wanted: number,
    status: PlannedStay['status'],
    minNights = 1,
  ): boolean => {
    for (let nights = wanted; nights >= minNights; nights--) {
      const list = nightsFrom(arrival, nights);
      const needsReady = arrival <= tomorrow && arrival >= today;
      // Rotate the starting room type and unit so that the stays do not all pile on the same rooms.
      const start = (k * 7) % units.length;
      for (let i = 0; i < units.length; i++) {
        const u = units[(start + i) % units.length]!;
        if (!free(u, list)) continue;
        if (needsReady && !['CLEAN', 'INSPECTED'].includes(input.hk.get(u.id) ?? 'CLEAN')) continue;
        for (const n of list) {
          taken.add(`${u.id}|${n}`);
          if (n >= today) bump(n);
        }
        const lead = Math.max(0, Math.round((Date.parse(arrival) - Date.parse(today)) / DAY));
        const before = 1 + Math.floor(Math.abs(noise(k * 13 + 5)) * (30 + lead));
        const hour = 8 + Math.floor(Math.abs(noise(k * 17 + 3)) * 11);
        const createdAt = new Date(
          Date.parse(`${addDays(arrival, -(lead + before))}T00:00:00Z`) + hour * 3_600_000,
        );
        stays.push({ k, arrival, nights, unit: u, status, createdAt });
        k += 1;
        return true;
      }
    }
    return false;
  };
  const length = () => LENGTHS[k % LENGTHS.length]!;
  const sim0 = simulate(profile as Profile, new Date(`${today}T00:00:00Z`));

  // Last night = tonight's carry-over (arrived before today, still here) + the departures of the
  // day; tonight = carry-over + arrivals. So the carry-over fills the night first, then the
  // departures take rooms that are free again this morning, then the arrivals complete tonight.
  const carryTarget = Math.max(0, targets.get(today)! - sim0.arrivals);
  for (let j = 0; (occupied.get(today) ?? 0) < carryTarget; j++) {
    const back = 1 + (j % 4);
    if (!place(addDays(today, -back), back + 1 + (j % 3), 'CHECKED_IN', back + 1)) break;
  }
  for (let i = 0; i < sim0.departures; i++) {
    const len = 1 + (i % 4);
    if (!place(addDays(today, -len), len, 'CHECKED_IN', len)) break;
  }
  for (let i = 0; i < sim0.arrivals && (occupied.get(today) ?? 0) < targets.get(today)!; i++)
    if (!place(today, length(), 'CONFIRMED')) break;
  // The next nights, following the booking curve; a stay never overshoots the target of a later night.
  for (let l = 1; l < HORIZON; l++) {
    const date = addDays(today, l);
    while ((occupied.get(date) ?? 0) < targets.get(date)!) {
      let len = length();
      while (
        len > 1 &&
        nightsFrom(addDays(date, 1), len - 1).some(
          (n) => targets.has(n) && (occupied.get(n) ?? 0) >= targets.get(n)!,
        )
      )
        len -= 1;
      if (!place(date, len, 'CONFIRMED')) break;
    }
  }
  return { stays, occupied, targets };
}

/** Runs the plan against the database of one demo property. Returns the number of stays written. */
export async function seedFutureBook(
  admin: AdminClient,
  profile: Profile,
  today: Date,
): Promise<number> {
  const slug = profile.slug;
  const spec = SPECS[slug];
  if (!spec) return 0;
  const tenantId = demoIds.tenant(slug);
  const propertyId = demoIds.property(slug);
  const day = today.toISOString().slice(0, 10);
  const from = addDays(day, -8);
  const to = addDays(day, HORIZON + 6);

  // Rebuild: remove what a previous run generated (same plan, same ids).
  const old = await admin.reservation.findMany({
    where: { propertyId, customFields: { path: ['seedBook'], equals: true } },
    select: { id: true },
  });
  if (old.length) {
    const ids = old.map((r) => r.id);
    const lines = await admin.reservationRoom.findMany({
      where: { reservationId: { in: ids } },
      select: { id: true },
    });
    const lineIds = lines.map((l) => l.id);
    await admin.unitNight.deleteMany({ where: { reservationRoomId: { in: lineIds } } });
    await admin.reservationGuest.deleteMany({ where: { reservationRoomId: { in: lineIds } } });
    await admin.stay.deleteMany({ where: { reservationRoomId: { in: lineIds } } });
    await admin.reservationRoom.deleteMany({ where: { id: { in: lineIds } } });
    await admin.reservation.deleteMany({ where: { id: { in: ids } } });
  }

  const [rooms, blocks, taken] = await Promise.all([
    admin.room.findMany({
      where: { propertyId, deletedAt: null },
      select: { id: true, hkStatus: true },
    }),
    admin.roomBlock.findMany({
      where: {
        room: { propertyId },
        fromDate: { lte: new Date(`${to}T00:00:00Z`) },
        toDate: { gte: new Date(`${from}T00:00:00Z`) },
      },
      select: { roomId: true, fromDate: true, toDate: true },
    }),
    admin.$queryRaw<{ unit_id: string; night: string }[]>`
      SELECT un.unit_id, un.night::text AS night
        FROM unit_nights un
        JOIN reservation_rooms rr ON rr.id = un.reservation_room_id
       WHERE rr.property_id = ${propertyId}::uuid AND un.night >= ${from}::date`,
  ]);
  const blocked = new Set<string>();
  for (const b of blocks) {
    const first = b.fromDate.toISOString().slice(0, 10);
    const last = b.toDate.toISOString().slice(0, 10);
    for (let d = first; d < last || d === first; d = addDays(d, 1))
      if (d >= from && d <= to) blocked.add(`${b.roomId}|${d}`);
  }
  const plan = planBook({
    slug,
    profile,
    spec,
    today: day,
    hk: new Map(rooms.map((r) => [r.id, r.hkStatus])),
    blocked,
    taken: new Set(taken.map((t) => `${t.unit_id}|${t.night}`)),
  });

  const year = Number(day.slice(0, 4));
  const ratePlanId = demoIds.ratePlan(slug);
  const reservations: Prisma.ReservationCreateManyInput[] = [];
  const lines: Prisma.ReservationRoomCreateManyInput[] = [];
  const guests: Prisma.ReservationGuestCreateManyInput[] = [];
  const unitNights: Prisma.UnitNightCreateManyInput[] = [];
  const stays: Prisma.StayCreateManyInput[] = [];
  for (const s of plan.stays) {
    const rt = spec.roomTypes.find((r) => r.code === s.unit.roomTypeCode)!;
    const arrival = s.arrival;
    const departure = addDays(arrival, s.nights);
    const reservationId = seedId(`reservation:${slug}:book:${s.k}`);
    const lineId = seedId(`reservation-room:${slug}:book:${s.k}:1`);
    const guestId = seedId(`guest:${slug}:${GUESTS[s.k % GUESTS.length]!}`);
    const via = CHANNELS[s.k % CHANNELS.length]!;
    const adults = s.k % 5 === 0 ? 1 : 2;
    reservations.push({
      id: reservationId,
      tenantId,
      propertyId,
      bookerGuestId: guestId,
      number: `RES-${year}-${pad(1000 + s.k, 6)}`,
      status: s.status,
      channel: via.channel,
      source: via.source,
      segment: s.k % 4 === 3 ? 'BUSINESS' : 'LEISURE',
      arrival: new Date(`${arrival}T00:00:00Z`),
      departure: new Date(`${departure}T00:00:00Z`),
      adults,
      children: 0,
      confirmedAt: s.createdAt,
      createdAt: s.createdAt,
      customFields: { seedBook: true },
    });
    lines.push({
      id: lineId,
      tenantId,
      propertyId,
      reservationId,
      roomTypeId: demoIds.roomType(slug, rt.code),
      roomId: s.unit.id,
      ratePlanId,
      arrival: new Date(`${arrival}T00:00:00Z`),
      departure: new Date(`${departure}T00:00:00Z`),
      adults,
      children: 0,
      status: s.status,
      currency: SEED_CURRENCY,
      dailyPrices: priceNights(slug, spec, rt, nightsFrom(arrival, s.nights)) as unknown as Prisma.InputJsonValue,
      createdAt: s.createdAt,
    });
    guests.push({
      id: seedId(`reservation-guest:${lineId}:${guestId}`),
      tenantId,
      reservationRoomId: lineId,
      guestId,
      isPrimary: true,
    });
    for (const night of nightsFrom(arrival, s.nights))
      unitNights.push({
        id: seedId(`unit-night:${slug}:${s.unit.number}:${night}`),
        tenantId,
        unitId: s.unit.id,
        reservationRoomId: lineId,
        night: new Date(`${night}T00:00:00Z`),
      });
    if (s.status === 'CHECKED_IN')
      stays.push({
        id: seedId(`stay:${lineId}`),
        tenantId,
        propertyId,
        reservationRoomId: lineId,
        checkedInAt: new Date(`${arrival}T14:00:00Z`),
      });
  }
  const chunk = <T>(rows: T[], size = 500) =>
    Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));
  for (const c of chunk(reservations)) await admin.reservation.createMany({ data: c });
  for (const c of chunk(lines)) await admin.reservationRoom.createMany({ data: c });
  for (const c of chunk(guests)) await admin.reservationGuest.createMany({ data: c });
  for (const c of chunk(unitNights, 1000)) await admin.unitNight.createMany({ data: c });
  for (const c of chunk(stays)) await admin.stay.createMany({ data: c });

  // The next reservation number stays above everything seeded.
  const scope = `${tenantId}:${propertyId}`;
  const next = BigInt(1000 + plan.stays.length + 1);
  const seq = await admin.sequence.findFirst({ where: { scope, key: 'reservation', year } });
  if (seq && seq.nextValue < next)
    await admin.sequence.update({ where: { id: seq.id }, data: { nextValue: next } });
  return plan.stays.length;
}
