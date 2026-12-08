import type { TransactionClient } from '@hm/database';
import type { Request } from 'express';
import type { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { notificationDeps } from '../notifications/deps.js';
import { accountKey, ipKey, rateLimit, sha256 } from '../auth/tokens.js';
import { loadStayTaxes, stayAmounts } from '../availability/pricing.js';
import { searchAvailability } from '../availability/service.js';
import { localDay, nightsOf } from '../availability/dates.js';
import { conflict, invalid, num } from '../property/common.js';
import { now, sendGuestNotice, type RCtx } from '../reservations/context.js';
import { createReservation, settingAt } from '../reservations/service.js';
import { reservationSettings } from '../reservations/settings.js';
import { getCaptchaVerifier } from '../signup/captcha.js';
import { optionalSession, portalCtx, setting, tenantIdOf, type PortalSession } from './context.js';
import { PORTAL_EVENTS, publishToReception } from './events.js';
import { priceExtras, storedExtrasTotal } from './extras.js';
import type { bookingBody, declareDepositBody, requestBody } from './schemas.js';
import { portalSettings } from './settings.js';
import { percentOf, storefrontProperty } from './site.js';
import { queueFileScan } from '../security/file-scan.js';

type Booking = z.infer<typeof bookingBody>;
type DepositIn = z.infer<typeof declareDepositBody>;

const ATTACHMENT_TTL_S = 24 * 3600;
export const ATTACHMENT_MIMES = ['image/jpeg', 'image/png', 'application/pdf'] as const;
export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;

export const portalUrlOf = (req: Request) => `https://${req.tenant?.hostname ?? ''}/account`;

const attachmentKey = (tid: string, fileId: string) => `hm:portal-attach:${tid}:${fileId}`;

export { percentOf };

/** Anti-abuse of the public portal forms: rate limit (IP, e-mail), honeypot, captcha. */
export async function antiAbuse(
  req: Request,
  scope: string,
  body: { website?: string | undefined; captchaToken?: string | undefined; email?: string },
) {
  const tid = tenantIdOf(req);
  await rateLimit(req.services, [
    { key: `portal:${scope}:ip:${ipKey(req)}`, limit: 8, windowS: 60 },
    ...(body.email
      ? [{ key: `portal:${scope}:acct:${tid}:${accountKey(body.email)}`, limit: 6, windowS: 3600 }]
      : []),
  ]);
  if (body.website && body.website.trim() !== '') {
    // Honeypot filled: answer like a success path would fail validation-free, create nothing.
    req.services.logger.warn('portal honeypot triggered', { scope, ip: ipKey(req) });
    throw new AppError('BAD_REQUEST', undefined, { detail: 'Request refused' });
  }
  if (!(await getCaptchaVerifier(req.services).verify(body.captchaToken, { ip: ipKey(req) })))
    throw invalid('captchaToken', 'Captcha verification failed', 'CAPTCHA_FAILED');
}

/** Checks a deposit attachment: staged by this tenant through `uploadAttachment`. */
async function assertAttachment(ctx: RCtx, fileId: string | undefined) {
  if (!fileId) return null;
  const ok = await ctx.services.redis.get(attachmentKey(ctx.tenantId, fileId));
  if (!ok) throw invalid('deposit.attachmentFileId', 'Unknown or expired attachment');
  return fileId;
}

/**
 * Deposit amount of a declaration (server computed, XOF integer). With a percentage in the policy
 * the amount is that share of the total; with 0 % the guest states the amount (bounded by total).
 */
export async function depositAmount(
  ctx: RCtx,
  propertyId: string,
  total: number,
  input: Pick<DepositIn, 'amount'>,
  alreadyPaid = 0,
): Promise<{ amount: number; required: number }> {
  const percent = await setting(ctx, portalSettings.depositPercent, propertyId);
  // What is still due to reach the hotel's percentage (a complementary deposit on a CONFIRMED stay).
  const required = Math.max(0, percentOf(total, percent) - alreadyPaid);
  const amount = input.amount ?? required;
  if (amount <= 0) throw invalid('deposit.amount', 'A deposit amount is required', 'AMOUNT_REQUIRED');
  if (amount > total - alreadyPaid) throw invalid('deposit.amount', 'The deposit exceeds the stay total');
  if (amount < required)
    throw invalid('deposit.amount', `The deposit must be at least ${required}`, 'AMOUNT_TOO_LOW');
  return { amount, required };
}

async function assertDepositMethod(ctx: RCtx, propertyId: string, method: string) {
  const allowed = await setting(ctx, portalSettings.depositMethods, propertyId);
  if (!(allowed as readonly string[]).includes(method))
    throw invalid('deposit.method', `Method ${method} is not accepted by this hotel`);
}

export interface DepositView {
  id: string;
  amount: number;
  currency: string;
  method: string;
  reference: string | null;
  status: string;
  rejectReason: string | null;
  createdAt: string;
}

export const toDeposit = (d: {
  id: string;
  amount: bigint;
  currency: string;
  method: string;
  reference: string | null;
  status: string;
  rejectReason: string | null;
  createdAt: Date;
}): DepositView => ({
  id: d.id,
  amount: num(d.amount),
  currency: d.currency,
  method: d.method,
  reference: d.reference,
  status: d.status,
  rejectReason: d.rejectReason,
  createdAt: d.createdAt.toISOString(),
});

async function writeDeclaration(
  ctx: RCtx,
  tx: TransactionClient,
  r: { id: string; number: string; propertyId: string },
  currency: string,
  amount: number,
  input: DepositIn,
  attachment: string | null,
) {
  const d = await tx.depositDeclaration.create({
    data: {
      tenantId: ctx.tenantId,
      reservationId: r.id,
      currency,
      amount: BigInt(amount),
      method: input.method,
      reference: input.reference,
      attachmentFileId: attachment,
      status: 'SUBMITTED',
    },
  });
  await publishToReception(tx, PORTAL_EVENTS.depositDeclared, {
    propertyId: r.propertyId,
    reservationId: r.id,
    number: r.number,
    declarationId: d.id,
    amount,
    method: input.method,
  });
  return d;
}

/**
 * `POST /portal/bookings` (PC-02, feature `portal.booking`): creates a PENDING reservation whose
 * prices come from the rate grid on the server (the client only names unit types), with
 * `pending_expires_at` from the tenant hold setting. Payment: at the hotel, or a declared deposit
 * (Mixx / Moov Money / transfer + reference) awaiting validation by the reception.
 */
export async function createBooking(req: Request, body: Booking) {
  const tenantId = tenantIdOf(req);
  const { services } = req;
  const session = await optionalSession(req);
  const guestIn = body.guest;
  if (!session && !guestIn)
    throw invalid('guest', 'Your contact details are required', 'GUEST_REQUIRED');
  await antiAbuse(req, 'booking', {
    website: body.website,
    captchaToken: body.captchaToken,
    ...(session || !guestIn ? {} : { email: guestIn.email }),
  });

  const ctx = portalCtx(req, session?.accountId);
  const prop = await storefrontProperty(req, body.propertyId);
  const today = localDay(now(), prop.timezone);
  if (body.arrival < today) throw invalid('arrival', 'The arrival date is in the past');

  const [required, hold, extrasDef] = await Promise.all([
    setting(ctx, portalSettings.depositRequired, prop.id),
    setting(ctx, portalSettings.holdHours, prop.id),
    setting(ctx, portalSettings.bookingExtras, prop.id),
  ]);
  if (required && body.payment.mode !== 'DEPOSIT')
    throw invalid('payment', 'A deposit is required to book online', 'DEPOSIT_REQUIRED');
  if (body.payment.mode === 'DEPOSIT') await assertDepositMethod(ctx, prop.id, body.payment.deposit.method);
  // Services: only the ones with a catalogue price, priced here with the same rule as the quote.
  const persons = body.rooms.reduce((n, l) => n + l.adults + l.children, 0);
  const priced = priceExtras(
    extrasDef,
    body.extras,
    { nights: nightsOf(body.arrival, body.departure).length, persons },
    body.locale,
  );
  if ('unknown' in priced) throw invalid('extras', `Unknown service ${priced.unknown}`);
  const extrasTotal = priced.total;

  // Guest: the signed-in account, else an existing profile with the same e-mail, else a new one.
  let guestRef: { id: string } | { firstName: string; lastName: string; email: string; phone?: string };
  if (session) guestRef = { id: session.guestId };
  else {
    const g = guestIn!;
    const existing = await services.db.guest.findFirst({
      where: {
        email: { equals: g.email, mode: 'insensitive' },
        deletedAt: null,
        anonymizedAt: null,
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, isBlacklisted: true },
    });
    if (existing?.isBlacklisted)
      throw conflict('Online booking is not available for this guest', {
        reason: 'BOOKING_UNAVAILABLE',
      });
    guestRef = existing
      ? { id: existing.id }
      : { firstName: g.firstName, lastName: g.lastName, email: g.email, ...(g.phone ? { phone: g.phone } : {}) };
  }

  // Rate plan per line: only public plans, the cheapest unless the guest picked a public one.
  const wanted = new Map<string, number>();
  for (const l of body.rooms) wanted.set(l.roomTypeId, (wanted.get(l.roomTypeId) ?? 0) + 1);
  const lines: {
    roomTypeId: string;
    ratePlanId: string;
    adults: number;
    children: number;
  }[] = [];
  for (const l of body.rooms) {
    const avail = await searchAvailability(ctx, {
      propertyId: prop.id,
      arrival: body.arrival,
      departure: body.departure,
      adults: l.adults,
      children: l.children,
      roomTypeId: l.roomTypeId,
      rooms: wanted.get(l.roomTypeId) ?? 1,
    });
    const rt = avail.roomTypes[0];
    if (!rt || !rt.sellable)
      throw conflict('These dates are no longer available', { reason: 'NO_AVAILABILITY' });
    const plans = rt.ratePlans
      .filter((p) => p.isPublic && p.available && p.quote)
      .sort(
        (a, b) =>
          Number((a.quote as { total: number }).total) -
          Number((b.quote as { total: number }).total),
      );
    const plan = l.ratePlanId ? plans.find((p) => p.ratePlanId === l.ratePlanId) : plans[0];
    if (!plan) throw conflict('This rate is not available', { reason: 'NO_AVAILABILITY' });
    lines.push({
      roomTypeId: l.roomTypeId,
      ratePlanId: plan.ratePlanId,
      adults: l.adults,
      children: l.children,
    });
  }

  const expires = new Date(now().getTime() + hold * 3_600_000);
  const noteParts = [
    priced.items.length ? `Services: ${priced.items.map((x) => x.label).join(', ')}` : '',
    body.notes ?? '',
  ].filter(Boolean);
  const attachment =
    body.payment.mode === 'DEPOSIT' ? await assertAttachment(ctx, body.payment.deposit.attachmentFileId) : null;

  // The deposit is only known once the server priced the dossier: validated before the write
  // from the quotes of the availability search, recomputed from the stored totals inside it.
  let declared: { id: string; amount: number; status: string } | null = null;
  const created = await createReservation(
    ctx,
    {
      propertyId: prop.id,
      arrival: body.arrival,
      departure: body.departure,
      guest: guestRef as never,
      rooms: lines,
      status: 'PENDING',
      optionExpiresAt: expires.toISOString(),
      channel: 'PORTAL',
      source: 'PORTAL',
      ...(noteParts.length ? { notes: noteParts.join('\n') } : {}),
      notifyGuest: false,
      joinWaitlistIfUnavailable: false,
    } as never,
    {
      afterWrite: async (tx, reservationId) => {
        if (priced.items.length) {
          const cur = await tx.reservation.findFirstOrThrow({
            where: { id: reservationId },
            select: { customFields: true },
          });
          await tx.reservation.update({
            where: { id: reservationId },
            data: { customFields: { ...(cur.customFields as object), portalExtras: priced.items } as never },
          });
        }
        if (body.payment.mode !== 'DEPOSIT') return;
        const rows = await tx.reservationRoom.findMany({
          where: { reservationId },
          select: { dailyPrices: true, currency: true, adults: true, children: true },
        });
        // Base of the deposit = the total shown to the guest (taxes included), same calculator.
        const stay = stayAmounts(await loadStayTaxes(tx, prop.id), rows).total;
        const { amount } = await depositAmount(ctx, prop.id, stay + extrasTotal, body.payment.deposit);
        const row = await tx.reservation.findFirstOrThrow({
          where: { id: reservationId },
          select: { id: true, number: true, propertyId: true },
        });
        const d = await writeDeclaration(
          ctx,
          tx,
          row,
          rows[0]?.currency ?? prop.currency,
          amount,
          body.payment.deposit,
          attachment,
        );
        declared = { id: d.id, amount, status: d.status };
      },
    },
  );
  const r = created.reservation;
  const quoted = created.quotes.reduce((s, q) => s + q.total, 0);
  const amounts = stayAmounts(
    await loadStayTaxes(services.db as never, prop.id),
    created.reservation.rooms.map((x) => ({
      dailyPrices: x.dailyPrices,
      adults: x.adults,
      children: x.children,
    })),
  );
  // One calculator: the total recomputed from the stored nights is the quoted one.
  if (amounts.total !== quoted)
    services.logger.warn('portal booking total differs from its quote', { quoted, stored: amounts.total });
  const total = amounts.total + extrasTotal;
  await services.db.$transaction(async (tx) => {
    await publishToReception(tx, PORTAL_EVENTS.bookingCreated, {
      propertyId: r.propertyId,
      reservationId: r.id,
      number: r.number,
      arrival: r.arrival,
      departure: r.departure,
      hasDeposit: declared !== null,
    });
  });
  if (attachment) await services.redis.del(attachmentKey(tenantId, attachment));
  await sendReceived(ctx, r, prop, total, body.locale, declared, expires, portalUrlOf(req));
  return {
    reservation: {
      id: r.id,
      number: r.number,
      status: r.status,
      arrival: r.arrival,
      departure: r.departure,
      total,
      subtotal: amounts.net,
      taxTotal: amounts.taxTotal,
      taxes: amounts.taxes,
      extras: priced.items,
      extrasTotal,
      currency: r.currency,
      expiresAt: expires.toISOString(),
    },
    deposit: declared,
    guestRef: 'id' in guestRef ? 'existing' : 'new',
  };
}

async function sendReceived(
  ctx: RCtx,
  r: { id: string; number: string; arrival: string; departure: string; booker: { id: string; firstName: string; lastName: string; email: string | null; phone: string | null } | null; rooms: { roomTypeId: string }[]; adults: number; children: number; currency: string },
  prop: { id: string; name: string; phone: string | null },
  total: number,
  locale: string,
  deposit: { amount: number } | null,
  expires: Date,
  portalUrl: string,
) {
  const b = r.booker;
  if (!b?.email) return;
  const roomType = await ctx.db.roomType.findUnique({
    where: { id: r.rooms[0]!.roomTypeId },
    select: { name: true },
  });
  try {
    await sendGuestNotice(ctx.services, {
      tenantId: ctx.tenantId,
      channels: await settingAt(ctx, reservationSettings.reminderChannels, prop.id),
      to: { email: b.email, ...(b.phone ? { phone: b.phone } : {}) },
      templateCode: 'portal_booking_received',
      locale,
      guestId: b.id,
      data: {
        guest: { firstName: b.firstName, lastName: b.lastName },
        hotel: { name: prop.name, phone: prop.phone ?? '' },
        reservation: {
          number: r.number,
          checkIn: r.arrival,
          checkOut: r.departure,
          nights: nightsOf(r.arrival, r.departure).length,
          guests: r.adults + r.children,
          roomType: roomType?.name ?? '',
          total: { amount: total, currency: r.currency },
          expiresAt: expires.toISOString(),
        },
        deposit: {
          declared: deposit !== null,
          amount: { amount: deposit?.amount ?? 0, currency: r.currency },
        },
        portal: { url: portalUrl },
      },
      idempotencyKey: `reservation:${r.id}:portal_received`,
    });
  } catch (err) {
    ctx.services.logger.warn('portal booking notice not sent', { err, reservationId: r.id });
  }
}

/** `POST /portal/deposits` on an own reservation: declares (or re-declares) a deposit. */
export async function declareDeposit(s: PortalSession, reservationId: string, input: DepositIn) {
  const { ctx } = s;
  const r = await ctx.db.reservation.findFirst({
    where: {
      id: reservationId,
      bookerGuestId: s.guestId,
      status: { in: ['PENDING', 'CONFIRMED'] },
    },
    include: { reservationRooms: { select: { dailyPrices: true, currency: true, status: true, adults: true, children: true } } },
  });
  if (!r) throw new AppError('NOT_FOUND', undefined, { detail: 'Reservation not found' });
  await assertDepositMethod(ctx, r.propertyId, input.method);
  const open = await ctx.db.depositDeclaration.findFirst({
    where: { reservationId: r.id, status: 'SUBMITTED' },
  });
  if (open)
    throw conflict('A deposit is already awaiting validation', {
      reason: 'DEPOSIT_PENDING',
      declarationId: open.id,
    });
  const live = r.reservationRooms.filter((x) => x.status !== 'CANCELLED' && x.status !== 'NO_SHOW');
  const total =
    stayAmounts(await loadStayTaxes(ctx.db as never, r.propertyId), live).total +
    storedExtrasTotal(r.customFields);
  const approved = await ctx.db.depositDeclaration.aggregate({
    where: { reservationId: r.id, status: 'APPROVED' },
    _sum: { amount: true },
  });
  const paid = Number(approved._sum.amount ?? 0);
  if (r.status === 'CONFIRMED') {
    const percent = await setting(ctx, portalSettings.depositPercent, r.propertyId);
    if (percentOf(total, percent) - paid <= 0)
      throw conflict('The deposit of this reservation is already complete', {
        reason: 'DEPOSIT_COMPLETE',
      });
  }
  const { amount } = await depositAmount(ctx, r.propertyId, total, input, paid);
  const attachment = await assertAttachment(ctx, input.attachmentFileId);
  const hold = await setting(ctx, portalSettings.holdHours, r.propertyId);
  const d = await ctx.db.$transaction(async (tx) => {
    // A declared deposit keeps the units while the reception checks it: the hold restarts.
    if (r.status === 'PENDING') {
      const until = new Date(now().getTime() + hold * 3_600_000);
      await tx.reservation.updateMany({
        where: { id: r.id, status: 'PENDING', pendingExpiresAt: { lt: until } },
        data: { pendingExpiresAt: until, optionExpiresAt: until },
      });
    }
    return writeDeclaration(
      ctx,
      tx,
      { id: r.id, number: r.number, propertyId: r.propertyId },
      live[0]?.currency ?? 'XOF',
      amount,
      input,
      attachment,
    );
  });
  await ctx.audit({
    action: 'portal.deposit.declare',
    entity: 'deposit_declaration',
    entityId: d.id,
    after: { reservationId: r.id, amount, method: input.method },
  });
  if (attachment) await ctx.services.redis.del(attachmentKey(ctx.tenantId, attachment));
  return toDeposit(d);
}

/** `POST /portal/deposits/attachment`: stages a deposit receipt (image / PDF, 5 MB, 24 h). */
export async function uploadAttachment(
  req: Request,
  file: { buffer: Buffer; mimetype: string; originalname: string; size: number } | undefined,
) {
  if (!file) throw invalid('file', 'A file is required');
  const tid = tenantIdOf(req);
  await rateLimit(req.services, [
    { key: `portal:attach:ip:${ipKey(req)}`, limit: 10, windowS: 600 },
  ]);
  const ext = file.mimetype === 'application/pdf' ? 'pdf' : file.mimetype === 'image/png' ? 'png' : 'jpg';
  const key = `portal/deposits/${sha256(`${Date.now()}:${file.originalname}:${file.size}`).slice(0, 32)}.${ext}`;
  const stored = await notificationDeps(req.services).storage.put({
    key,
    body: file.buffer,
    contentType: file.mimetype,
  });
  const row = await req.services.db.file.create({
    data: {
      tenantId: tid,
      key: stored.key,
      originalName: file.originalname.slice(0, 200),
      mime: file.mimetype,
      size: BigInt(stored.size),
      isSensitive: true,
      scanStatus: 'PENDING',
    },
  });
  await queueFileScan(req.services, row.id);
  await req.services.redis.set(attachmentKey(tid, row.id), '1', 'EX', ATTACHMENT_TTL_S);
  return { fileId: row.id };
}

/**
 * `POST /portal/booking-requests` (Standard plan storefront): a non-binding request, no unit, no
 * price, no deposit, notified to the reception. Idempotent through the Idempotency-Key header.
 */
export async function createBookingRequest(req: Request, body: z.infer<typeof requestBody>) {
  const session = await optionalSession(req);
  await antiAbuse(req, 'request', {
    website: body.website,
    captchaToken: body.captchaToken,
    email: body.email,
  });
  const prop = await storefrontProperty(req, body.propertyId);
  const ctx = portalCtx(req, session?.accountId);
  const today = localDay(now(), prop.timezone);
  if (body.arrival < today) throw invalid('arrival', 'The arrival date is in the past');
  const row = await req.services.db.$transaction(async (tx) => {
    const created = await tx.bookingRequest.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: prop.id,
        guestId: session?.guestId ?? null,
        firstName: body.firstName,
        lastName: body.lastName,
        email: body.email,
        phone: body.phone ?? null,
        arrival: new Date(`${body.arrival}T00:00:00.000Z`),
        departure: new Date(`${body.departure}T00:00:00.000Z`),
        adults: body.adults,
        children: body.children,
        message: body.message ?? null,
        locale: body.locale,
      },
    });
    await publishToReception(tx, PORTAL_EVENTS.requestCreated, {
      propertyId: prop.id,
      requestId: created.id,
      arrival: body.arrival,
      departure: body.departure,
    });
    return created;
  });
  try {
    await sendGuestNotice(req.services, {
      tenantId: ctx.tenantId,
      channels: ['email'],
      to: { email: body.email },
      templateCode: 'booking_request_received',
      locale: body.locale,
      ...(session ? { guestId: session.guestId } : {}),
      data: {
        guest: { firstName: body.firstName, lastName: body.lastName },
        hotel: { name: prop.name, phone: prop.phone ?? '' },
        reservation: {
          checkIn: body.arrival,
          checkOut: body.departure,
          nights: nightsOf(body.arrival, body.departure).length,
          guests: body.adults + body.children,
        },
      },
      idempotencyKey: `booking-request:${row.id}:received`,
    });
  } catch (err) {
    req.services.logger.warn('booking request notice not sent', { err, requestId: row.id });
  }
  return { id: row.id, status: row.status, arrival: body.arrival, departure: body.departure };
}

