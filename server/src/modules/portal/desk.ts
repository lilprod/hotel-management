import type { Prisma } from '@hm/database';
import { AppError } from '../../lib/errors.js';
import { notificationDeps } from '../notifications/deps.js';
import { resolveFolio } from '../folio/service.js';
import { recordPayment } from '../folio/payments.js';
import { assertPropertyAccess, conflict, formatDay, must, num } from '../property/common.js';
import { now, sendGuestNotice, type RCtx } from '../reservations/context.js';
import {
  cancelReservation,
  confirmReservation,
  settingAt,
} from '../reservations/service.js';
import { reservationSettings } from '../reservations/settings.js';
import { loadStayTaxes, stayAmounts } from '../availability/pricing.js';
import { setting } from './context.js';
import { publishGuestRequestStatus } from './events.js';
import { toDeposit } from './booking.js';
import { postPortalExtras, storedExtrasTotal } from './extras.js';
import { portalSettings } from './settings.js';
import { isServable } from '../security/file-scan.js';

/** Property filter of the caller (`*` = every property of the tenant). */
const scope = (ctx: RCtx): { propertyId?: { in: string[] } } =>
  ctx.grants.permissions.includes('*') ? {} : { propertyId: { in: ctx.grants.propertyIds } };

const DEPOSIT_STATUSES = ['SUBMITTED', 'APPROVED', 'REJECTED'] as const;
type DepositStatus = (typeof DEPOSIT_STATUSES)[number];

// ───────────────────────────── bookings queue ─────────────────────────────

export async function listBookings(ctx: RCtx, q: { status?: string | undefined; limit: number }) {
  const status = q.status && q.status !== 'ALL' ? [q.status] : ['PENDING'];
  const rows = await ctx.db.reservation.findMany({
    where: {
      channel: 'PORTAL',
      status: { in: status as ('PENDING' | 'CONFIRMED' | 'CANCELLED')[] },
      ...scope(ctx),
    },
    include: {
      bookerGuest: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
      reservationRooms: { include: { roomType: { select: { name: true } } } },
      depositDeclarations: { orderBy: { createdAt: 'desc' } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit,
  });
  const taxesOf = new Map<string, Awaited<ReturnType<typeof loadStayTaxes>>>();
  for (const id of new Set(rows.map((r) => r.propertyId)))
    taxesOf.set(id, await loadStayTaxes(ctx.db as never, id));
  return {
    items: rows.map((r) => {
      const live = r.reservationRooms.filter((x) => x.status !== 'CANCELLED');
      const total = stayAmounts(taxesOf.get(r.propertyId) ?? [], live).total + storedExtrasTotal(r.customFields);
      return {
        id: r.id,
        number: r.number,
        status: r.status,
        propertyId: r.propertyId,
        arrival: formatDay(r.arrival),
        departure: formatDay(r.departure),
        adults: r.adults,
        children: r.children,
        notes: r.notes,
        total,
        currency: live[0]?.currency ?? 'XOF',
        expiresAt: r.pendingExpiresAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
        guest: r.bookerGuest,
        rooms: live.map((x) => x.roomType.name),
        deposits: r.depositDeclarations.map(toDeposit),
      };
    }),
  };
}

async function loadPortalReservation(ctx: RCtx, id: string) {
  const r = must(
    await ctx.db.reservation.findFirst({
      where: { id, channel: 'PORTAL' },
      include: { depositDeclarations: true },
    }),
    'Reservation',
  );
  assertPropertyAccess(ctx, r.propertyId);
  return r;
}

/** Confirms a PENDING portal reservation that has no deposit awaiting validation. */
export async function confirmBooking(ctx: RCtx, id: string, notifyGuest: boolean) {
  const r = await loadPortalReservation(ctx, id);
  if (r.depositDeclarations.some((d) => d.status === 'SUBMITTED'))
    throw conflict('Validate or reject the declared deposit first', { reason: 'DEPOSIT_PENDING' });
  return confirmAndPost(ctx, id, notifyGuest);
}

/** Confirms the reservation, then posts its quoted optional services on the stay folio (once). */
async function confirmAndPost(ctx: RCtx, id: string, notifyGuest: boolean) {
  const confirmed = await confirmReservation(ctx, id, notifyGuest);
  await ctx.db.$transaction((tx) => postPortalExtras(ctx, tx as never, id), { timeout: 15_000 });
  return confirmed;
}

/** Refuses a PENDING portal reservation (units freed, no penalty); open deposits are rejected. */
export async function declineBooking(
  ctx: RCtx,
  id: string,
  input: { reason: string; notifyGuest: boolean },
) {
  const r = await loadPortalReservation(ctx, id);
  if (r.status !== 'PENDING')
    throw conflict(`A ${r.status} reservation cannot be declined`, { reason: 'NOT_PENDING' });
  const code = await setting(ctx, portalSettings.declineReason, r.propertyId);
  await ctx.db.depositDeclaration.updateMany({
    where: { reservationId: id, status: 'SUBMITTED' },
    data: {
      status: 'REJECTED',
      rejectReason: input.reason,
      reviewedBy: ctx.actorId,
      reviewedAt: now(),
    },
  });
  return cancelReservation(ctx, id, {
    reasonCode: code,
    note: input.reason,
    waivePenalty: true,
    notifyGuest: input.notifyGuest,
  });
}

// ───────────────────────────── deposits ─────────────────────────────

export async function listDeposits(ctx: RCtx, q: { status?: string | undefined; limit: number }) {
  const status = (DEPOSIT_STATUSES as readonly string[]).includes(q.status ?? '')
    ? (q.status as DepositStatus)
    : 'SUBMITTED';
  const rows = await ctx.db.depositDeclaration.findMany({
    where: { status, reservation: { ...scope(ctx) } },
    include: {
      reservation: {
        select: {
          id: true,
          number: true,
          status: true,
          propertyId: true,
          arrival: true,
          departure: true,
          bookerGuest: { select: { id: true, firstName: true, lastName: true, phone: true } },
        },
      },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: q.limit,
  });
  const storage = notificationDeps(ctx.services).storage;
  const files = rows.flatMap((r) => (r.attachmentFileId ? [r.attachmentFileId] : []));
  const fileRows = files.length
    ? await ctx.db.file.findMany({
        where: { id: { in: files } },
        select: { id: true, key: true, scanStatus: true },
      })
    : [];
  // Antivirus (doc 05 §6): only CLEAN proofs get a signed URL.
  const servable = await Promise.all(fileRows.map((f) => isServable(ctx.services, f)));
  const keyOf = new Map(fileRows.filter((_, i) => servable[i]).map((f) => [f.id, f.key]));
  return {
    items: await Promise.all(
      rows.map(async (d) => {
        const key = d.attachmentFileId ? keyOf.get(d.attachmentFileId) : undefined;
        return {
          ...toDeposit(d),
          reviewedAt: d.reviewedAt?.toISOString() ?? null,
          attachmentUrl: key ? await storage.signedUrl(key) : null,
          reservation: {
            id: d.reservation.id,
            number: d.reservation.number,
            status: d.reservation.status,
            arrival: formatDay(d.reservation.arrival),
            departure: formatDay(d.reservation.departure),
            guest: d.reservation.bookerGuest,
          },
        };
      }),
    ),
  };
}

/**
 * Validates a declared deposit: posts the folio payment (same method, the declared reference,
 * flagged as deposit) and confirms the reservation. A Redis lock makes a double click harmless.
 */
export async function approveDeposit(ctx: RCtx, id: string) {
  const lock = `hm:portal-deposit:${ctx.tenantId}:${id}`;
  if ((await ctx.services.redis.set(lock, '1', 'EX', 60, 'NX')) !== 'OK')
    throw conflict('This deposit is being validated', { reason: 'IN_PROGRESS' });
  try {
    const d = must(
      await ctx.db.depositDeclaration.findFirst({
        where: { id },
        include: { reservation: { select: { id: true, status: true, propertyId: true } } },
      }),
      'Deposit declaration',
    );
    assertPropertyAccess(ctx, d.reservation.propertyId);
    if (d.status !== 'SUBMITTED')
      throw conflict('The declaration was already reviewed', { reason: 'ALREADY_REVIEWED' });
    if (d.reservation.status !== 'PENDING' && d.reservation.status !== 'CONFIRMED')
      throw conflict(`The reservation is ${d.reservation.status}`, { reason: 'RESERVATION_CLOSED' });
    const folio = await resolveFolio(ctx, { reservationId: d.reservationId });
    const paid = await recordPayment(ctx, folio.id, {
      method: d.method,
      amount: num(d.amount),
      ...(d.reference ? { reference: d.reference } : {}),
      isDeposit: true,
    });
    const updated = await ctx.db.depositDeclaration.update({
      where: { id },
      data: {
        status: 'APPROVED',
        folioPaymentId: paid.payment.id,
        reviewedBy: ctx.actorId,
        reviewedAt: now(),
      },
    });
    let reservation = d.reservation.status;
    if (d.reservation.status === 'PENDING') {
      await confirmAndPost(ctx, d.reservationId, true);
      reservation = 'CONFIRMED';
    }
    await ctx.audit({
      action: 'portal.deposit.approve',
      entity: 'deposit_declaration',
      entityId: id,
      after: { paymentId: paid.payment.id, amount: num(d.amount), method: d.method },
    });
    return { deposit: toDeposit(updated), paymentId: paid.payment.id, reservationStatus: reservation };
  } finally {
    await ctx.services.redis.del(lock);
  }
}

export async function rejectDeposit(ctx: RCtx, id: string, reason: string) {
  const d = must(
    await ctx.db.depositDeclaration.findFirst({
      where: { id },
      include: {
        reservation: {
          select: {
            id: true,
            number: true,
            propertyId: true,
            arrival: true,
            departure: true,
            bookerGuest: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
          },
        },
      },
    }),
    'Deposit declaration',
  );
  assertPropertyAccess(ctx, d.reservation.propertyId);
  const n = await ctx.db.depositDeclaration.updateMany({
    where: { id, status: 'SUBMITTED' },
    data: { status: 'REJECTED', rejectReason: reason, reviewedBy: ctx.actorId, reviewedAt: now() },
  });
  if (n.count !== 1)
    throw conflict('The declaration was already reviewed', { reason: 'ALREADY_REVIEWED' });
  const g = d.reservation.bookerGuest;
  if (g?.email) {
    try {
      const prop = await ctx.db.property.findFirst({
        where: { id: d.reservation.propertyId },
        select: { id: true, name: true, phone: true },
      });
      await sendGuestNotice(ctx.services, {
        tenantId: ctx.tenantId,
        channels: await settingAt(ctx, reservationSettings.reminderChannels, d.reservation.propertyId),
        to: { email: g.email, ...(g.phone ? { phone: g.phone } : {}) },
        templateCode: 'portal_deposit_rejected',
        guestId: g.id,
        data: {
          guest: { firstName: g.firstName, lastName: g.lastName },
          hotel: { name: prop?.name ?? '', phone: prop?.phone ?? '' },
          reservation: { number: d.reservation.number },
          deposit: {
            amount: { amount: num(d.amount), currency: d.currency },
            reason,
          },
        },
        idempotencyKey: `deposit:${id}:rejected`,
      });
    } catch (err) {
      ctx.services.logger.warn('deposit rejection notice not sent', { err, id });
    }
  }
  await ctx.audit({
    action: 'portal.deposit.reject',
    entity: 'deposit_declaration',
    entityId: id,
    after: { reason },
  });
  return toDeposit(
    must(await ctx.db.depositDeclaration.findFirst({ where: { id } }), 'Deposit declaration'),
  );
}

// ───────────────────────────── booking requests (Standard) ─────────────────────────────

export async function listBookingRequests(
  ctx: RCtx,
  q: { status?: string | undefined; limit: number },
) {
  const status = (['PENDING', 'CONVERTED', 'DECLINED'] as const).find((s) => s === q.status) ?? 'PENDING';
  const rows = await ctx.db.bookingRequest.findMany({
    where: { status, ...scope(ctx) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: q.limit,
  });
  return {
    items: rows.map((r) => ({
      id: r.id,
      propertyId: r.propertyId,
      status: r.status,
      firstName: r.firstName,
      lastName: r.lastName,
      email: r.email,
      phone: r.phone,
      arrival: formatDay(r.arrival),
      departure: formatDay(r.departure),
      adults: r.adults,
      children: r.children,
      message: r.message,
      reservationId: r.reservationId,
      declineReason: r.declineReason,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

export async function handleBookingRequest(
  ctx: RCtx,
  id: string,
  input: { action: 'CONVERT' | 'DECLINE'; reason?: string | undefined; reservationId?: string | undefined },
) {
  const r = must(await ctx.db.bookingRequest.findFirst({ where: { id } }), 'Booking request');
  assertPropertyAccess(ctx, r.propertyId);
  if (r.status !== 'PENDING')
    throw conflict('The request was already handled', { reason: 'ALREADY_HANDLED' });
  if (input.action === 'CONVERT') {
    if (!input.reservationId)
      throw new AppError('VALIDATION_ERROR', undefined, {
        errors: [{ path: 'reservationId', message: 'The reservation created for this request' }],
      });
    must(await ctx.db.reservation.findFirst({ where: { id: input.reservationId } }), 'Reservation');
  }
  const row = await ctx.db.bookingRequest.update({
    where: { id },
    data: {
      status: input.action === 'CONVERT' ? 'CONVERTED' : 'DECLINED',
      reservationId: input.action === 'CONVERT' ? (input.reservationId ?? null) : null,
      declineReason: input.action === 'DECLINE' ? (input.reason ?? null) : null,
      handledBy: ctx.actorId,
      handledAt: now(),
    },
  });
  await ctx.audit({
    action: `portal.booking_request.${input.action.toLowerCase()}`,
    entity: 'booking_request',
    entityId: id,
  });
  return { id: row.id, status: row.status };
}

// ───────────────────────────── guest requests ─────────────────────────────

export async function listGuestRequests(ctx: RCtx, q: { status?: string | undefined; limit: number }) {
  const status = (['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED'] as const).find((s) => s === q.status);
  const where: Prisma.GuestRequestWhereInput = {
    ...(status ? { status } : { status: { in: ['OPEN', 'IN_PROGRESS'] } }),
    ...scope(ctx),
  };
  const rows = await ctx.db.guestRequest.findMany({
    where,
    include: {
      guest: { select: { firstName: true, lastName: true } },
      stay: { select: { reservationRoom: { select: { room: { select: { number: true } } } } } },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: q.limit,
  });
  return {
    items: rows.map((r) => ({
      id: r.id,
      type: r.type,
      details: r.details,
      status: r.status,
      propertyId: r.propertyId,
      guestName: `${r.guest.firstName} ${r.guest.lastName}`.trim(),
      roomNumber: r.stay.reservationRoom.room?.number ?? null,
      linkedOrderId: r.linkedOrderId,
      maintenanceRequestId: r.maintenanceRequestId,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

export async function setGuestRequestStatus(
  ctx: RCtx,
  id: string,
  status: 'IN_PROGRESS' | 'DONE' | 'CANCELLED',
) {
  const r = must(await ctx.db.guestRequest.findFirst({ where: { id } }), 'Guest request');
  assertPropertyAccess(ctx, r.propertyId);
  await ctx.db.$transaction(async (tx) => {
    await tx.guestRequest.update({ where: { id }, data: { status, handledBy: ctx.actorId } });
    await publishGuestRequestStatus(tx, { id });
  });
  return { id, status };
}

