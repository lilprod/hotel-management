import { Prisma } from '@hm/database';
import type { z } from 'zod';
import { asTx } from './alerts.js';
import { formatDay, num, toPage } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { recentCommunications } from './communications.js';
import { currentConsents } from './consents.js';
import { listPreferenceRows } from './preferences.js';
import type { listStaysQuery, StayDto } from './schemas.js';
import { allergiesOf, requireGuest, toGuest } from './service.js';

const DAY_MS = 86_400_000;
const nightsBetween = (a: Date, d: Date) =>
  Math.max(0, Math.round((d.getTime() - a.getTime()) / DAY_MS));

const stayWhere = (guestId: string): Prisma.ReservationWhereInput => ({
  OR: [
    { bookerGuestId: guestId },
    { reservationRooms: { some: { reservationGuests: { some: { guestId } } } } },
  ],
});

/**
 * Stays of a guest (reservations as booker or as an occupant) with their folios and the net
 * invoiced amount: four queries whatever the page size (reservations, folios, invoices).
 */
export async function staysOf(
  ctx: RCtx,
  guestId: string,
  q: z.infer<typeof listStaysQuery>,
): Promise<{ items: StayDto[]; nextCursor: string | null }> {
  const rows = await ctx.db.reservation.findMany({
    where: stayWhere(guestId),
    include: {
      company: { select: { name: true } },
      reservationRooms: {
        select: {
          currency: true,
          roomType: { select: { name: true } },
          room: { select: { number: true } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: [{ arrival: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = toPage(rows, q.limit);
  const ids = page.items.map((r) => r.id);
  const folios = ids.length
    ? await ctx.db.folio.findMany({
        where: { reservationId: { in: ids } },
        select: { id: true, reservationId: true, number: true, status: true, balance: true },
        orderBy: [{ number: 'asc' }],
      })
    : [];
  const invoices = folios.length
    ? await ctx.db.invoice.findMany({
        where: { folioId: { in: folios.map((f) => f.id) } },
        select: { folioId: true, total: true },
      })
    : [];
  const invoicedByFolio = new Map<string, number>();
  for (const i of invoices)
    invoicedByFolio.set(i.folioId, (invoicedByFolio.get(i.folioId) ?? 0) + num(i.total));
  const items = page.items.map((r): StayDto => {
    const own = folios.filter((f) => f.reservationId === r.id);
    return {
      reservationId: r.id,
      number: r.number,
      status: r.status,
      role: r.bookerGuestId === guestId ? 'BOOKER' : 'GUEST',
      arrival: formatDay(r.arrival),
      departure: formatDay(r.departure),
      nights: nightsBetween(r.arrival, r.departure),
      rooms: r.reservationRooms.map((x) => ({
        roomType: x.roomType.name,
        roomNumber: x.room?.number ?? null,
      })),
      companyName: r.company?.name ?? null,
      currency: r.reservationRooms[0]?.currency ?? 'XOF',
      invoiced: own.reduce((s, f) => s + (invoicedByFolio.get(f.id) ?? 0), 0),
      folios: own.map((f) => ({
        id: f.id,
        number: f.number,
        status: f.status,
        balance: num(f.balance),
      })),
    };
  });
  return { items, nextCursor: page.nextCursor };
}

/** `GET /guests/:id/stays` — paginated stay history. */
export async function listStays(ctx: RCtx, guestId: string, q: z.infer<typeof listStaysQuery>) {
  await requireGuest(ctx, guestId);
  return staysOf(ctx, guestId, q);
}

/** Stays done, nights, last departure and cumulative revenue (invoices − credit notes). */
async function statsOf(ctx: RCtx, guestId: string) {
  const [counts, revenue] = await Promise.all([
    ctx.db.$queryRaw<{ stays: number; nights: number; last_departure: Date | null }[]>(Prisma.sql`
      SELECT count(DISTINCT rr.reservation_id)::int AS stays,
             COALESCE(sum(rr.departure - rr.arrival), 0)::int AS nights,
             max(rr.departure) AS last_departure
        FROM reservation_rooms rr
        JOIN reservations r ON r.id = rr.reservation_id
       WHERE rr.status IN ('CHECKED_IN', 'CHECKED_OUT', 'COMPLETED')
         AND (r.booker_guest_id = ${guestId}::uuid
              OR EXISTS (SELECT 1 FROM reservation_guests rg
                          WHERE rg.reservation_room_id = rr.id AND rg.guest_id = ${guestId}::uuid))`),
    ctx.db.$queryRaw<{ currency: string; amount: bigint }[]>(Prisma.sql`
      SELECT i.currency, COALESCE(sum(i.total), 0)::bigint AS amount
        FROM invoices i
        JOIN folios f ON f.id = i.folio_id
        JOIN reservations r ON r.id = f.reservation_id
       WHERE r.booker_guest_id = ${guestId}::uuid
       GROUP BY i.currency
       ORDER BY i.currency`),
  ]);
  const c = counts[0];
  return {
    stays: c?.stays ?? 0,
    nights: c?.nights ?? 0,
    lastDeparture: c?.last_departure ? formatDay(c.last_departure) : null,
    revenue: revenue.map((r) => ({ currency: r.currency, amount: Number(r.amount) })),
  };
}

/**
 * `GET /guests/:id/profile` — the 360° view (OP-30): identity, contacts, preferences, stays with
 * folios, cumulative revenue, latest communications, current consents, loyalty and alerts.
 * Every block is one set-based query: the number of queries does not depend on the data.
 */
export async function getProfile(ctx: RCtx, guestId: string) {
  const g = await requireGuest(ctx, guestId);
  const [preferences, stats, stays, communications, consents, loyalty, account, allergies] =
    await Promise.all([
      listPreferenceRows(asTx(ctx.db), guestId),
      statsOf(ctx, guestId),
      staysOf(ctx, guestId, { limit: 10 }),
      recentCommunications(asTx(ctx.db), guestId, 5),
      currentConsents(asTx(ctx.db), guestId),
      ctx.db.loyaltyAccount.findMany({
        where: { guestId },
        include: { program: { select: { name: true } }, tier: { select: { name: true } } },
        orderBy: [{ createdAt: 'asc' }],
      }),
      ctx.db.guestAccount.findFirst({ where: { guestId }, select: { id: true, isActive: true } }),
      allergiesOf(asTx(ctx.db), [guestId]),
    ]);
  return {
    guest: toGuest(g, ctx.services.config.JWT_ACCESS_SECRET, allergies.get(guestId) ?? []),
    preferences,
    stats,
    stays: stays.items,
    hasMoreStays: stays.nextCursor !== null,
    communications,
    consents,
    loyalty: loyalty.map((a) => ({
      programId: a.programId,
      programName: a.program.name,
      balance: a.balance,
      lifetimePoints: a.lifetimePoints,
      tier: a.tier?.name ?? null,
    })),
    hasPortalAccount: !!account,
  };
}
