import type { z } from 'zod';
import { linkGuestRequest } from '../maintenance/service.js';
import { conflict, formatDay } from '../property/common.js';
import { createOrder, addItems } from '../restaurant/orders.js';
import { sendToKitchen } from '../restaurant/kitchen.js';
import {
  availability as tableAvailability,
  createTableReservation,
  setReservationStatus,
  toReservation as toTableReservation,
} from '../restaurant/table-reservations.js';
import {
  availability as spaAvailability,
  cancelAppointment,
  createAppointment,
} from '../spa/appointments.js';
import { cancelBooking, chargeBooking, createBooking } from '../spa/activities.js';
import { assertFeature, notYours, type PortalSession } from './context.js';
import { publishGuestRequestCreated } from './events.js';
import type {
  activityBookingBody,
  activitySlotsQuery,
  guestRequestBody,
  spaBookingBody,
  tableBookingBody,
} from './schemas.js';
import { pick, type Locale } from './site.js';

export interface StayView {
  stayId: string;
  propertyId: string;
  reservationId: string;
  reservationRoomId: string;
  roomNumber: string | null;
  roomId: string | null;
  departure: string;
}

/**
 * The in-house stay of the guest (reservation CHECKED_IN, not checked out, guest listed on the
 * room). Everything of PC-04 requires it: without one the guest has no room to charge or serve.
 */
export async function currentStay(s: PortalSession): Promise<StayView | null> {
  const stay = await s.ctx.db.stay.findFirst({
    where: {
      checkedOutAt: null,
      reservationRoom: {
        status: 'CHECKED_IN',
        reservationGuests: { some: { guestId: s.guestId } },
      },
    },
    include: {
      reservationRoom: {
        select: {
          id: true,
          reservationId: true,
          departure: true,
          roomId: true,
          room: { select: { number: true } },
        },
      },
    },
    orderBy: { checkedInAt: 'desc' },
  });
  if (!stay) return null;
  return {
    stayId: stay.id,
    propertyId: stay.propertyId,
    reservationId: stay.reservationRoom.reservationId,
    reservationRoomId: stay.reservationRoom.id,
    roomNumber: stay.reservationRoom.room?.number ?? null,
    roomId: stay.reservationRoom.roomId,
    departure: formatDay(stay.reservationRoom.departure),
  };
}

export async function requireStay(s: PortalSession): Promise<StayView> {
  const st = await currentStay(s);
  if (!st)
    throw conflict('Stay services are available during your stay', { reason: 'NO_ACTIVE_STAY' });
  return st;
}

/** `GET /portal/me/stay`: the stay and the services the plan offers. */
export async function stayOverview(s: PortalSession) {
  const stay = await currentStay(s);
  const has = (k: string) => s.ctx.services.entitlements.has(s.tenantId, k);
  const [restaurant, spa, activities, maintenance] = await Promise.all([
    has('restaurant'),
    has('spa'),
    has('activities'),
    has('lodging.core'),
  ]);
  const property = stay
    ? await s.ctx.db.property.findFirst({
        where: { id: stay.propertyId },
        select: { timezone: true },
      })
    : null;
  return {
    stay: stay ? { ...stay, timezone: property?.timezone ?? 'Africa/Lome' } : null,
    services: { restaurant, spa, activities, maintenance },
  };
}

// ───────────────────────────── guest requests ─────────────────────────────

const toRequest = (r: {
  id: string;
  type: string;
  details: string | null;
  status: string;
  linkedOrderId: string | null;
  maintenanceRequestId: string | null;
  createdAt: Date;
  updatedAt: Date;
}) => ({
  id: r.id,
  type: r.type,
  details: r.details,
  status: r.status,
  linkedOrderId: r.linkedOrderId,
  hasMaintenance: r.maintenanceRequestId !== null,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

export async function listRequests(s: PortalSession) {
  const rows = await s.ctx.db.guestRequest.findMany({
    where: { guestId: s.guestId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 100,
  });
  return { items: rows.map(toRequest) };
}

export async function getRequest(s: PortalSession, id: string) {
  const r = await s.ctx.db.guestRequest.findFirst({ where: { id, guestId: s.guestId } });
  if (!r) throw notYours('Request');
  return toRequest(r);
}

/**
 * `POST /portal/me/requests`: ROOM_SERVICE (an order for the room when the tenant has a
 * restaurant), AMENITY, MAINTENANCE (linked to the maintenance module) or OTHER.
 */
export async function createRequest(s: PortalSession, body: z.infer<typeof guestRequestBody>) {
  const stay = await requireStay(s);
  const { ctx } = s;
  let orderId: string | null = null;
  if (body.type === 'ROOM_SERVICE' && body.items?.length) {
    await assertFeature(ctx.services, s.tenantId, 'restaurant');
    const outletId =
      body.outletId ??
      (
        await ctx.db.outlet.findFirst({
          where: { propertyId: stay.propertyId, isActive: true, deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        })
      )?.id;
    if (!outletId) throw conflict('No room service is available', { reason: 'NO_OUTLET' });
    const order = await createOrder(ctx, {
      outletId,
      type: 'ROOM',
      roomId: stay.roomId,
      guestId: s.guestId,
      notes: body.details.slice(0, 300),
    });
    await addItems(ctx, order.id, {
      items: body.items.map((i) => ({ menuItemId: i.menuItemId, qty: i.qty, modifiers: [] })),
      acknowledgeAllergies: body.acknowledgeAllergies,
    });
    await sendToKitchen(ctx, order.id, {});
    orderId = order.id;
  }
  const row = await ctx.db.$transaction(async (tx) => {
    const created = await tx.guestRequest.create({
      data: {
        tenantId: s.tenantId,
        propertyId: stay.propertyId,
        stayId: stay.stayId,
        guestId: s.guestId,
        type: body.type,
        details: body.details,
        linkedOrderId: orderId,
      },
    });
    await publishGuestRequestCreated(tx, {
      requestId: created.id,
      type: created.type,
      propertyId: stay.propertyId,
    });
    return created;
  });
  if (body.type === 'MAINTENANCE') {
    // Wired to the maintenance module when the plan has it; otherwise the reception handles it.
    await linkGuestRequest(ctx, row.id).catch((err: unknown) => {
      ctx.services.logger.warn('guest request not linked to maintenance', { err, id: row.id });
    });
  }
  await ctx.audit({
    action: 'portal.request.create',
    entity: 'guest_request',
    entityId: row.id,
    after: { type: body.type, orderId },
  });
  return getRequest(s, row.id);
}

export async function cancelRequest(s: PortalSession, id: string) {
  const r = await s.ctx.db.guestRequest.findFirst({ where: { id, guestId: s.guestId } });
  if (!r) throw notYours('Request');
  if (r.status !== 'OPEN') throw conflict('The request is already being handled', { reason: 'NOT_OPEN' });
  await s.ctx.db.guestRequest.update({ where: { id }, data: { status: 'CANCELLED' } });
  return getRequest(s, id);
}

// ───────────────────────────── restaurant ─────────────────────────────

/** Menu of the room-service / restaurant outlets of the property (feature `restaurant`). */
export async function restaurantOutlets(s: PortalSession, locale: Locale) {
  await assertFeature(s.ctx.services, s.tenantId, 'restaurant');
  const stay = await currentStay(s);
  const propertyWhere = stay ? { propertyId: stay.propertyId } : {};
  const outlets = await s.ctx.db.outlet.findMany({
    where: { isActive: true, deletedAt: null, ...propertyWhere },
    orderBy: { createdAt: 'asc' },
    include: {
      menuItems: {
        where: { deletedAt: null, isAvailable: true },
        orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }],
        take: 120,
      },
    },
  });
  return {
    items: outlets.map((o) => ({
      id: o.id,
      name: o.name,
      type: o.type,
      menu: o.menuItems.map((m) => ({
        id: m.id,
        name: pick(m.nameI18n, locale),
        price: Number(m.price),
        currency: m.currency,
      })),
    })),
  };
}

export async function tableSlots(
  s: PortalSession,
  q: { outletId: string; date: string; partySize: number },
) {
  await assertFeature(s.ctx.services, s.tenantId, 'restaurant');
  const stay = await currentStay(s);
  const out = await tableAvailability(s.ctx, {
    outletId: q.outletId,
    date: q.date,
    partySize: q.partySize,
    resident: stay ? 'true' : 'false',
  });
  return {
    resident: stay !== null,
    slots: out.slots.filter((x) => x.bookable).map((x) => ({ startAt: x.startAt, endAt: x.endAt })),
  };
}

/** Table booking: residents get the resident priority, the stay and the room are found server side. */
export async function bookTable(s: PortalSession, body: z.infer<typeof tableBookingBody>) {
  await assertFeature(s.ctx.services, s.tenantId, 'restaurant');
  const stay = await currentStay(s);
  const r = await createTableReservation(s.ctx, {
    outletId: body.outletId,
    partySize: body.partySize,
    startAt: body.startAt,
    guestId: s.guestId,
    ...(stay ? { stayId: stay.stayId } : {}),
    ...(body.notes ? { notes: body.notes } : {}),
  } as never);
  return r;
}

export async function listTableBookings(s: PortalSession) {
  const rows = await s.ctx.db.tableReservation.findMany({
    where: { guestId: s.guestId },
    include: {
      table: { select: { number: true } },
      guest: { select: { firstName: true, lastName: true } },
      outlet: { select: { name: true } },
    },
    orderBy: { startAt: 'desc' },
    take: 50,
  });
  return {
    items: rows.map((r) => ({ ...toTableReservation(r), outletName: r.outlet.name })),
  };
}

export async function cancelTableBooking(s: PortalSession, id: string) {
  const r = await s.ctx.db.tableReservation.findFirst({ where: { id, guestId: s.guestId } });
  if (!r) throw notYours('Reservation');
  return setReservationStatus(s.ctx, id, { status: 'CANCELLED' } as never);
}

// ───────────────────────────── spa ─────────────────────────────

export async function spaServices(s: PortalSession, locale: Locale) {
  await assertFeature(s.ctx.services, s.tenantId, 'spa');
  const stay = await currentStay(s);
  const prop = stay
    ? { propertyId: stay.propertyId }
    : {};
  const rows = await s.ctx.db.spaService.findMany({
    where: { isActive: true, deletedAt: null, ...prop },
    orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }],
    take: 80,
  });
  return {
    items: rows.map((x) => ({
      id: x.id,
      propertyId: x.propertyId,
      name: pick(x.nameI18n, locale),
      description: pick(x.descriptionI18n, locale) || null,
      durationMin: x.durationMin,
      price: Number(x.price),
      currency: x.currency,
      contraindications: x.contraindications,
    })),
  };
}

export async function spaSlots(s: PortalSession, q: { serviceId: string; date: string }) {
  await assertFeature(s.ctx.services, s.tenantId, 'spa');
  const svc = await s.ctx.db.spaService.findFirst({
    where: { id: q.serviceId, isActive: true, deletedAt: null },
    select: { propertyId: true },
  });
  if (!svc) throw notYours('Treatment');
  const out = await spaAvailability(s.ctx, {
    propertyId: svc.propertyId,
    serviceId: q.serviceId,
    date: q.date,
    limit: 60,
  } as never);
  // Only start times: therapist and cabin are assigned by the engine.
  const starts = [...new Set(out.slots.map((x) => x.start))];
  return { date: out.date, timezone: out.timezone, durationMin: out.durationMin, slots: starts };
}

export async function bookSpa(s: PortalSession, body: z.infer<typeof spaBookingBody>) {
  await assertFeature(s.ctx.services, s.tenantId, 'spa');
  const svc = await s.ctx.db.spaService.findFirst({
    where: { id: body.serviceId, isActive: true, deletedAt: null },
    select: { propertyId: true },
  });
  if (!svc) throw notYours('Treatment');
  const stay = await currentStay(s);
  const a = await createAppointment(s.ctx, {
    propertyId: svc.propertyId,
    serviceId: body.serviceId,
    guestId: s.guestId,
    startAt: body.startAt,
    ...(stay ? { stayId: stay.stayId } : {}),
    ...(body.notes ? { notes: body.notes } : {}),
    acknowledgeAlerts: body.acknowledgeAlerts,
  } as never);
  return {
    id: a.id,
    serviceName: a.serviceName,
    startAt: a.startAt,
    endAt: a.endAt,
    status: a.status,
    price: a.price,
    currency: a.currency,
    chargedToRoom: stay !== null,
  };
}

export async function listSpaBookings(s: PortalSession) {
  const rows = await s.ctx.db.appointment.findMany({
    where: { guestId: s.guestId },
    include: { spaService: { select: { nameI18n: true } } },
    orderBy: { startAt: 'desc' },
    take: 50,
  });
  return {
    items: rows.map((a) => ({
      id: a.id,
      serviceName: pick(a.spaService.nameI18n, 'fr'),
      startAt: a.startAt.toISOString(),
      endAt: a.endAt.toISOString(),
      status: a.status,
      price: a.price === null ? null : Number(a.price),
      currency: a.currency,
    })),
  };
}

export async function cancelSpaBooking(s: PortalSession, id: string) {
  const a = await s.ctx.db.appointment.findFirst({ where: { id, guestId: s.guestId } });
  if (!a) throw notYours('Appointment');
  const out = await cancelAppointment(s.ctx, id, {
    reason: 'Annulation par le client (portail)',
    waiveFee: false,
  });
  return { id: out.id, status: out.status, feeAmount: out.feeAmount };
}

// ───────────────────────────── activities ─────────────────────────────

export async function activitySlots(s: PortalSession, q: z.infer<typeof activitySlotsQuery>) {
  await assertFeature(s.ctx.services, s.tenantId, 'activities');
  const stay = await currentStay(s);
  const where = {
    isCancelled: false,
    startAt: { gte: new Date(`${q.from}T00:00:00.000Z`), lt: new Date(`${q.to}T23:59:59.999Z`) },
    activity: {
      isActive: true,
      deletedAt: null,
      ...(stay ? { propertyId: stay.propertyId } : {}),
      ...(q.activityId ? { id: q.activityId } : {}),
    },
  };
  const rows = await s.ctx.db.activitySlot.findMany({
    where,
    include: { activity: true },
    orderBy: { startAt: 'asc' },
    take: 200,
  });
  return {
    items: rows
      .filter((r) => r.capacity - r.booked > 0 && r.startAt.getTime() > Date.now())
      .map((r) => ({
        id: r.id,
        activityId: r.activityId,
        name: pick(r.activity.nameI18n, 'fr'),
        startAt: r.startAt.toISOString(),
        endAt: r.endAt.toISOString(),
        remaining: Math.max(0, r.capacity - r.booked),
        pricePerPerson: Number(r.activity.pricePerPerson),
        currency: r.activity.currency,
      })),
  };
}

export async function bookActivity(s: PortalSession, body: z.infer<typeof activityBookingBody>) {
  await assertFeature(s.ctx.services, s.tenantId, 'activities');
  const stay = await currentStay(s);
  const booked = await createBooking(s.ctx, {
    slotId: body.slotId,
    guestId: s.guestId,
    participants: body.participants,
    ...(stay ? { stayId: stay.stayId } : {}),
    ...(body.notes ? { notes: body.notes } : {}),
  } as never);
  // In house: the price goes on the room folio at once (the guest is told so before confirming).
  if (stay && (booked.amount ?? 0) > 0) {
    const charged = await chargeBooking(s.ctx, booked.id, { stayId: stay.stayId });
    return { ...charged.booking, chargedToRoom: true };
  }
  return { ...booked, chargedToRoom: false };
}

export async function listActivityBookings(s: PortalSession) {
  const rows = await s.ctx.db.activityBooking.findMany({
    where: { guestId: s.guestId },
    include: { slot: { include: { activity: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return {
    items: rows.map((b) => ({
      id: b.id,
      activityName: pick(b.slot.activity.nameI18n, 'fr'),
      startAt: b.slot.startAt.toISOString(),
      participants: b.participants,
      status: b.status,
      amount: b.amount === null ? null : Number(b.amount),
      currency: b.currency,
    })),
  };
}

export async function cancelActivityBooking(s: PortalSession, id: string) {
  const b = await s.ctx.db.activityBooking.findFirst({ where: { id, guestId: s.guestId } });
  if (!b) throw notYours('Booking');
  return cancelBooking(s.ctx, id, { reason: 'Annulation par le client (portail)' });
}
