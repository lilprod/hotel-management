import type { Prisma } from '@hm/database';
import { AppError } from '../../lib/errors.js';
import { invoicePdf } from '../invoicing/service.js';
import { loadPricing, quoteLine } from '../availability/pricing.js';
import { QuoteError } from '../rates/quote.js';
import { guestLoyalty } from '../loyalty/service.js';
import { conflict, formatDay, invalid, num } from '../property/common.js';
import { now } from '../reservations/context.js';
import {
  cancelReservation,
  previewPenalty,
  updateReservation,
} from '../reservations/service.js';
import { assertFeature, notYours, setting, type PortalSession } from './context.js';
import { toDeposit } from './booking.js';
import { pick, type Locale } from './site.js';
import { portalSettings } from './settings.js';

/** Reservations the guest may see: booker, or listed as a guest of one of the rooms. */
const visibleTo = (guestId: string): Prisma.ReservationWhereInput => ({
  OR: [
    { bookerGuestId: guestId },
    { reservationRooms: { some: { reservationGuests: { some: { guestId } } } } },
  ],
});

const MODIFIABLE = ['PENDING', 'CONFIRMED'] as const;

const include = {
  reservationRooms: {
    include: { roomType: { select: { name: true, nameI18n: true } }, room: { select: { number: true } } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
  depositDeclarations: { orderBy: { createdAt: 'desc' } },
} satisfies Prisma.ReservationInclude;

type Row = Prisma.ReservationGetPayload<{ include: typeof include }>;

function summary(r: Row, guestId: string, locale: Locale) {
  const live = r.reservationRooms.filter((x) => x.status !== 'CANCELLED' && x.status !== 'NO_SHOW');
  const rooms = live.length ? live : r.reservationRooms;
  const total = rooms.reduce(
    (a, rr) =>
      a + (rr.dailyPrices as { total?: number }[]).reduce((t, n) => t + Number(n.total ?? 0), 0),
    0,
  );
  const isBooker = r.bookerGuestId === guestId;
  const editable = isBooker && (MODIFIABLE as readonly string[]).includes(r.status);
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    channel: r.channel,
    arrival: formatDay(r.arrival),
    departure: formatDay(r.departure),
    adults: r.adults,
    children: r.children,
    notes: r.notes,
    currency: rooms[0]?.currency ?? 'XOF',
    total,
    expiresAt: r.status === 'PENDING' ? (r.pendingExpiresAt?.toISOString() ?? null) : null,
    rooms: rooms.map((rr) => ({
      id: rr.id,
      roomType: pick(rr.roomType.nameI18n, locale, rr.roomType.name),
      roomNumber: r.status === 'CHECKED_IN' ? (rr.room?.number ?? null) : null,
      adults: rr.adults,
      children: rr.children,
    })),
    deposits: r.depositDeclarations.map(toDeposit),
    isBooker,
    canModify: editable,
    canCancel: editable,
    canDeclareDeposit:
      editable && !r.depositDeclarations.some((d) => d.status === 'SUBMITTED'),
    cancelledAt: r.cancelledAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

/** `GET /portal/me/reservations`: upcoming and past stays of the signed-in guest only. */
export async function listReservations(s: PortalSession, scope: 'upcoming' | 'past' | 'all') {
  const today = formatDay(now());
  const rows = await s.ctx.db.reservation.findMany({
    where: {
      AND: [
        visibleTo(s.guestId),
        scope === 'upcoming'
          ? { departure: { gte: new Date(`${today}T00:00:00.000Z`) }, status: { in: ['PENDING', 'CONFIRMED', 'CHECKED_IN'] } }
          : scope === 'past'
            ? {
                OR: [
                  { departure: { lt: new Date(`${today}T00:00:00.000Z`) } },
                  { status: { in: ['CANCELLED', 'NO_SHOW', 'CHECKED_OUT', 'COMPLETED'] } },
                ],
              }
            : {},
      ],
    },
    include,
    orderBy: [{ arrival: scope === 'past' ? 'desc' : 'asc' }, { id: 'asc' }],
    take: 100,
  });
  return { items: rows.map((r) => summary(r, s.guestId, s.locale as Locale)) };
}

async function own(s: PortalSession, id: string, opts: { bookerOnly?: boolean } = {}) {
  const r = await s.ctx.db.reservation.findFirst({
    where: {
      id,
      ...(opts.bookerOnly ? { bookerGuestId: s.guestId } : visibleTo(s.guestId)),
    },
    include,
  });
  if (!r) throw notYours('Reservation');
  return r;
}

export async function getReservationOf(s: PortalSession, id: string) {
  return summary(await own(s, id), s.guestId, s.locale as Locale);
}

// ───────────────────────────── modification ─────────────────────────────

interface Change {
  arrival?: string | undefined;
  departure?: string | undefined;
  adults?: number | undefined;
  children?: number | undefined;
}

async function assertModifiable(s: PortalSession, id: string, change: Change) {
  const r = await own(s, id, { bookerOnly: true });
  if (!(MODIFIABLE as readonly string[]).includes(r.status))
    throw conflict(`A ${r.status} reservation cannot be modified`, { reason: 'NOT_EDITABLE' });
  const live = r.reservationRooms.filter((x) => x.status !== 'CANCELLED' && x.status !== 'NO_SHOW');
  if ((change.adults !== undefined || change.children !== undefined) && live.length !== 1)
    throw conflict('Occupancy of a multi-room booking is changed with the hotel', {
      reason: 'MULTI_ROOM',
    });
  const arrival = change.arrival ?? formatDay(r.arrival);
  const departure = change.departure ?? formatDay(r.departure);
  if (departure <= arrival) throw invalid('departure', 'Departure must be after arrival');
  if (arrival < formatDay(now()) && arrival !== formatDay(r.arrival))
    throw invalid('arrival', 'The arrival date is in the past');
  return { r, live, arrival, departure };
}

/** `GET /portal/me/reservations/:id/quote`: server-side re-pricing of a change (no write). */
export async function quoteChange(s: PortalSession, id: string, change: Change) {
  const { r, live, arrival, departure } = await assertModifiable(s, id, change);
  const pricing = await loadPricing(s.ctx.db as never, r.propertyId, {
    roomTypeIds: live.map((l) => l.roomTypeId),
    ratePlanIds: live.map((l) => l.ratePlanId),
  });
  let newTotal = 0;
  let oldTotal = 0;
  try {
    for (const l of live) {
      const q = quoteLine(pricing, {
        roomTypeId: l.roomTypeId,
        ratePlanId: l.ratePlanId,
        arrival,
        departure,
        adults: change.adults ?? l.adults,
        children: change.children ?? l.children,
      });
      newTotal += q.total;
      oldTotal += (l.dailyPrices as { total?: number }[]).reduce((t, n) => t + Number(n.total ?? 0), 0);
    }
  } catch (e) {
    if (e instanceof QuoteError)
      throw conflict(e.message, { reason: e.code });
    throw e;
  }
  return {
    arrival,
    departure,
    currency: live[0]?.currency ?? 'XOF',
    currentTotal: oldTotal,
    newTotal,
    difference: newTotal - oldTotal,
  };
}

/** `PATCH /portal/me/reservations/:id`: dates / occupancy, re-priced by the server. */
export async function modifyReservation(s: PortalSession, id: string, change: Change) {
  const { r, live } = await assertModifiable(s, id, change);
  const dto = await updateReservation(s.ctx, id, {
    ...(change.arrival ? { arrival: change.arrival } : {}),
    ...(change.departure ? { departure: change.departure } : {}),
    ...(live.length === 1 && (change.adults !== undefined || change.children !== undefined)
      ? {
          rooms: [
            {
              id: live[0]!.id,
              ...(change.adults !== undefined ? { adults: change.adults } : {}),
              ...(change.children !== undefined ? { children: change.children } : {}),
            },
          ],
        }
      : {}),
    requote: true,
  } as never);
  await s.ctx.audit({
    action: 'portal.reservation.modify',
    entity: 'reservation',
    entityId: r.id,
    after: { ...change, total: dto.roomTotal },
  });
  return getReservationOf(s, id);
}

// ───────────────────────────── cancellation ─────────────────────────────

/** Penalty the cancellation would cost now, by the tenant's policy (read only). */
export async function cancellationPreview(s: PortalSession, id: string) {
  await own(s, id, { bookerOnly: true });
  const p = await previewPenalty(s.ctx, id, 'CANCELLATION');
  return { penalty: p.amount, computed: p.computedAmount, currency: p.currency, lines: p.lines };
}

/** `POST /portal/me/reservations/:id/cancel`: the guest must accept the exact penalty shown. */
export async function cancelOwn(
  s: PortalSession,
  id: string,
  input: { note?: string | undefined; acceptPenalty?: number | undefined },
) {
  const r = await own(s, id, { bookerOnly: true });
  if (!(MODIFIABLE as readonly string[]).includes(r.status))
    throw conflict(`A ${r.status} reservation cannot be cancelled`, { reason: 'NOT_EDITABLE' });
  const preview = await previewPenalty(s.ctx, id, 'CANCELLATION');
  if (preview.amount > 0 && input.acceptPenalty !== preview.amount)
    throw new AppError('PRECONDITION_FAILED', undefined, {
      detail: 'A cancellation fee applies: confirm it to cancel',
      meta: { reason: 'PENALTY_NOT_ACCEPTED', penalty: preview.amount, currency: preview.currency },
    });
  const code = await setting(s.ctx, portalSettings.cancelReason, r.propertyId);
  const out = await cancelReservation(s.ctx, id, {
    reasonCode: code,
    ...(input.note ? { note: input.note } : {}),
    waivePenalty: false,
    notifyGuest: true,
  });
  return { reservation: await getReservationOf(s, id), penalty: out.penalty.amount, currency: out.penalty.currency };
}

// ───────────────────────────── billing (PC-05) ─────────────────────────────

async function ownFolioIds(s: PortalSession) {
  const ids = (
    await s.ctx.db.reservation.findMany({ where: visibleTo(s.guestId), select: { id: true } })
  ).map((r) => r.id);
  if (!ids.length) return [];
  const folios = await s.ctx.db.folio.findMany({
    where: { OR: [{ reservationId: { in: ids } }, { reservationRoom: { reservationId: { in: ids } } }] },
    select: { id: true },
  });
  return folios.map((f) => f.id);
}

export async function listInvoicesOf(s: PortalSession) {
  const folioIds = await ownFolioIds(s);
  const rows = folioIds.length
    ? await s.ctx.db.invoice.findMany({
        where: { folioId: { in: folioIds } },
        orderBy: [{ issueDate: 'desc' }, { id: 'desc' }],
        take: 100,
      })
    : [];
  return {
    items: rows.map((i) => ({
      id: i.id,
      number: i.number,
      kind: i.kind === 'CREDIT_NOTE' ? 'CREDIT_NOTE' : 'INVOICE',
      issueDate: formatDay(i.issueDate),
      currency: i.currency,
      total: num(i.total),
      status: i.status,
    })),
  };
}

/** Signed URL of an own invoice PDF (5 minutes). */
export async function invoiceLink(s: PortalSession, id: string) {
  const folioIds = await ownFolioIds(s);
  const inv = await s.ctx.db.invoice.findFirst({
    where: { id, folioId: { in: folioIds } },
    select: { id: true },
  });
  if (!inv) throw notYours('Invoice');
  const out = await invoicePdf(s.ctx, id);
  return { url: out.url, expiresInSeconds: 300 };
}

export async function listPaymentsOf(s: PortalSession) {
  const folioIds = await ownFolioIds(s);
  const rows = folioIds.length
    ? await s.ctx.db.folioPayment.findMany({
        where: { folioId: { in: folioIds }, amount: { gt: 0n }, status: { not: 'REVERSED' } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
      })
    : [];
  return {
    items: rows.map((p) => ({
      id: p.id,
      receiptNumber: p.receiptNumber,
      method: p.method,
      amount: num(p.amount),
      currency: p.currency,
      reference: p.reference,
      isDeposit: p.isDeposit,
      at: p.createdAt.toISOString(),
    })),
  };
}

/** Points balance and tier (feature `loyalty`). */
export async function loyaltyOf(s: PortalSession) {
  await assertFeature(s.ctx.services, s.tenantId, 'loyalty');
  const out = await guestLoyalty(s.ctx, s.guestId);
  if (!out.program || !out.account) return { enrolled: false as const, program: out.program };
  const a = out.account;
  return {
    enrolled: true as const,
    program: out.program,
    balance: a.balance,
    balanceValue: a.balanceValue,
    tier: a.tier ? { name: a.tier.name } : null,
    nextTier: a.nextTier,
    expiringSoon: a.expiringSoon,
  };
}

