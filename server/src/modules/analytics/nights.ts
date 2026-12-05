/**
 * Room-nights on the books, read in one aggregated query per property from the price snapshot
 * (`reservation_rooms.daily_prices`). Used for the estimate of the open business day (OP-100) and
 * for the forecast (OP-102). The snapshot is "as priced"; the net (excluding tax) is taken with the
 * same tax maths as the folio postings, from the LODGING taxes of the property.
 */
import { Prisma } from '@hm/database';
import { taxSpecs } from '../folio/service.js';
import { computeTaxes, type FolioTaxSpec } from '../folio/tax-math.js';
import type { Tx } from './common.js';

export type NightStatus = 'CONFIRMED' | 'CHECKED_IN' | 'PENDING';

interface NightGroup {
  date: string;
  status: NightStatus;
  persons: number;
  total: number;
  rooms: number;
}

export interface NightCell {
  rooms: number;
  /** Revenue excluding tax (minor units). */
  net: number;
}

/** date → status → cell. */
export type NightsByDate = Map<string, Record<NightStatus, NightCell>>;

const empty = (): Record<NightStatus, NightCell> => ({
  CONFIRMED: { rooms: 0, net: 0 },
  CHECKED_IN: { rooms: 0, net: 0 },
  PENDING: { rooms: 0, net: 0 },
});

/** Net of one night "as priced" (integer minor units). */
export function netOfNight(total: number, persons: number, specs: readonly FolioTaxSpec[]): number {
  return Number(computeTaxes(BigInt(total), specs, { persons, withFixed: true }).net);
}

/**
 * Nights of `from..to` (included) of a property for the given statuses. One grouped query by
 * (night, persons, price): the tax maths run once per distinct group, never per reservation.
 */
export async function nightsOnTheBooks(
  tx: Tx,
  propertyId: string,
  from: string,
  to: string,
  statuses: readonly NightStatus[] = ['CONFIRMED', 'CHECKED_IN', 'PENDING'],
): Promise<NightsByDate> {
  const [groups, specs] = await Promise.all([
    tx.$queryRaw<
      { date: string; status: NightStatus; persons: number; total: bigint; rooms: number }[]
    >`
      SELECT e->>'date' AS date, rr.status::text AS status,
             (rr.adults + rr.children)::int AS persons, (e->>'total')::bigint AS total,
             count(*)::int AS rooms
        FROM reservation_rooms rr, jsonb_array_elements(rr.daily_prices) AS e
       WHERE rr.property_id = ${propertyId}::uuid
         AND rr.status::text IN (${Prisma.join(statuses as NightStatus[])})
         AND rr.arrival <= ${to}::date AND rr.departure > ${from}::date
         AND (e->>'date')::date BETWEEN ${from}::date AND ${to}::date
       GROUP BY 1, 2, 3, 4`,
    taxSpecs(tx, { propertyId, appliesTo: { has: 'LODGING' } }),
  ]);
  const out: NightsByDate = new Map();
  for (const g of groups as unknown as NightGroup[]) {
    const day = out.get(g.date) ?? empty();
    const cell = day[g.status];
    cell.rooms += g.rooms;
    cell.net += netOfNight(Number(g.total), g.persons, specs.specs) * g.rooms;
    out.set(g.date, day);
  }
  return out;
}

/** Rooms available per night: active rooms minus the rooms blocked (out of service) that night. */
export async function availablePerNight(
  tx: Tx,
  propertyId: string,
  from: string,
  to: string,
): Promise<Map<string, number>> {
  const rows = await tx.$queryRaw<{ day: string; available: number }[]>`
    SELECT to_char(d::date, 'YYYY-MM-DD') AS day,
           ((SELECT count(*) FROM rooms r
              WHERE r.property_id = ${propertyId}::uuid AND r.is_active AND r.deleted_at IS NULL)
            - (SELECT count(DISTINCT rb.room_id) FROM room_blocks rb
                 JOIN rooms r2 ON r2.id = rb.room_id
                WHERE r2.property_id = ${propertyId}::uuid AND r2.is_active AND r2.deleted_at IS NULL
                  AND rb.from_date <= d::date AND rb.to_date > d::date))::int AS available
      FROM generate_series(${from}::date, ${to}::date, interval '1 day') AS d`;
  return new Map(rows.map((r) => [r.day, Math.max(0, r.available)]));
}
