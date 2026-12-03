/**
 * Packages (OP-63), kept simple: a package = one room type for N nights (a single ROOM_NIGHT
 * component) + spa treatments / activities / meals, sold at one global price. The price is split
 * between the components by their revenue share (largest remainder, integers), which gives each
 * department its revenue (VAT, reports, loyalty):
 *
 * - booking a package creates the reservation (rate plan of the package) whose nightly prices are
 *   replaced by the room share spread over the nights — the night audit posts them as usual;
 * - the other components are posted at once on the stay folio as PACKAGE lines (department SPA,
 *   ACTIVITY, RESTAURANT, taxes of the service), and become rights: each spa / activity right is
 *   consumed by an appointment / a booking scheduled later (price 0, settled PACKAGE);
 * - cancelling the package cancels the reservation, reverses the PACKAGE lines and the scheduled
 *   appointments that used its rights.
 */
import type { Prisma } from '@hm/database';
import {
  PACKAGE_COMPONENT_DEPARTMENT,
  SHARE_SCALE,
  shareToUnits,
  splitByWeights,
} from '@hm/shared';
import type { z } from 'zod';
import { lockFolio } from '../folio/repository.js';
import { ensureRoomFolio, finishPosting, insertCharge } from '../folio/service.js';
import { addDays, nightsOf } from '../availability/dates.js';
import { parseNightPrices } from '../availability/pricing.js';
import {
  assertPropertyAccess,
  conflict,
  formatDay,
  invalid,
  must,
  parseDay,
} from '../property/common.js';
import { cancelReservation, createReservation } from '../reservations/service.js';
import { now } from './clock.js';
import {
  departmentTaxes,
  i18nName,
  iso,
  loadProperty,
  num,
  SRC,
  TX_OPTS,
  type Ctx,
  type Tx,
} from './common.js';
import { publishSpaEvent, SPA_EVENTS } from './events.js';
import type {
  packageBody,
  packageBookBody,
  packageBookingsQuery,
  packageCancelBody,
  packageUpdate,
} from './schemas.js';
import { reversePostings } from './settle.js';

type Body<T extends z.ZodType> = z.infer<T>;

const packageInclude = {
  packageComponents: { orderBy: { createdAt: 'asc' } },
  roomType: { select: { id: true, name: true, code: true } },
  ratePlan: { select: { id: true, name: true } },
} as const satisfies Prisma.PackageInclude;
type PackageRow = Prisma.PackageGetPayload<{ include: typeof packageInclude }>;

export const toPackage = (p: PackageRow) => ({
  id: p.id,
  propertyId: p.propertyId,
  code: p.code,
  name: p.nameI18n as Record<string, string>,
  label: i18nName(p.nameI18n),
  description: (p.descriptionI18n as Record<string, string> | null) ?? null,
  currency: p.currency,
  price: num(p.price),
  roomTypeId: p.roomTypeId,
  roomTypeName: p.roomType?.name ?? null,
  ratePlanId: p.ratePlanId,
  validFrom: p.validFrom ? formatDay(p.validFrom) : null,
  validTo: p.validTo ? formatDay(p.validTo) : null,
  isActive: p.isActive,
  nights: p.packageComponents.filter((c) => c.type === 'ROOM_NIGHT').reduce((s, c) => s + c.qty, 0),
  components: p.packageComponents.map((c) => ({
    id: c.id,
    type: c.type,
    refId: c.refId,
    qty: c.qty,
    revenueShare: Number(c.revenueShare.toString()),
    label: c.label,
    department: PACKAGE_COMPONENT_DEPARTMENT[c.type],
  })),
  breakdown: breakdownOf(
    num(p.price),
    p.packageComponents.map((c) => ({ type: c.type, share: c.revenueShare.toString() })),
  ),
});

/** Revenue split of a package price between its components (and departments). */
export function breakdownOf(
  price: number,
  comps: readonly { type: keyof typeof PACKAGE_COMPONENT_DEPARTMENT; share: string }[],
) {
  const amounts = splitByWeights(
    price,
    comps.map((c) => shareToUnits(c.share)),
  );
  return comps.map((c, i) => ({
    type: c.type,
    department: PACKAGE_COMPONENT_DEPARTMENT[c.type],
    amount: amounts[i]!,
  }));
}

async function validate(ctx: Ctx, propertyId: string, input: Partial<Body<typeof packageBody>>) {
  if (input.components) {
    const units = input.components.reduce(
      (s, c) => s + Math.round(c.revenueShare * SHARE_SCALE),
      0,
    );
    if (units !== SHARE_SCALE)
      throw invalid('components', 'The revenue shares must add up to 100 %', 'SHARES_NOT_100');
    const nights = input.components.filter((c) => c.type === 'ROOM_NIGHT');
    if (nights.length !== 1)
      throw invalid('components', 'A package has exactly one nights component', 'NIGHTS_REQUIRED');
    for (const c of input.components) {
      if (c.type === 'SPA' && c.refId)
        must(
          await ctx.db.spaService.findFirst({
            where: { id: c.refId, propertyId, deletedAt: null },
          }),
          'Spa service',
        );
      if (c.type === 'ACTIVITY' && c.refId)
        must(
          await ctx.db.activity.findFirst({ where: { id: c.refId, propertyId, deletedAt: null } }),
          'Activity',
        );
    }
  }
  if (input.roomTypeId)
    must(
      await ctx.db.roomType.findFirst({ where: { id: input.roomTypeId, propertyId } }),
      'Room type',
    );
  if (input.ratePlanId)
    must(
      await ctx.db.ratePlan.findFirst({ where: { id: input.ratePlanId, propertyId } }),
      'Rate plan',
    );
  if (input.validFrom && input.validTo && input.validTo < input.validFrom)
    throw invalid('validTo', 'validTo must not precede validFrom');
}

const componentRows = (
  ctx: Ctx,
  packageId: string,
  comps: Body<typeof packageBody>['components'],
) =>
  comps.map((c) => ({
    tenantId: ctx.tenantId,
    packageId,
    type: c.type,
    refId: c.refId ?? null,
    qty: c.qty,
    revenueShare: (Math.round(c.revenueShare * SHARE_SCALE) / SHARE_SCALE).toFixed(4),
    label: c.label ?? null,
  }));

async function loadPackage(ctx: Ctx, id: string) {
  const p = must(
    await ctx.db.package.findFirst({ where: { id, deletedAt: null }, include: packageInclude }),
    'Package',
  );
  assertPropertyAccess(ctx, p.propertyId);
  return p;
}

export async function listPackages(ctx: Ctx, propertyId?: string) {
  if (propertyId) assertPropertyAccess(ctx, propertyId);
  const rows = await ctx.db.package.findMany({
    where: { deletedAt: null, ...(propertyId ? { propertyId } : {}) },
    include: packageInclude,
    orderBy: { createdAt: 'asc' },
  });
  return { items: rows.map(toPackage) };
}

export async function createPackage(ctx: Ctx, input: Body<typeof packageBody>) {
  await loadProperty(ctx, input.propertyId);
  await validate(ctx, input.propertyId, input);
  const p = await ctx.db.$transaction(async (tx) => {
    const row = await tx.package.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: input.propertyId,
        code: input.code ?? null,
        nameI18n: input.name,
        descriptionI18n: input.description ?? undefined,
        price: BigInt(input.price),
        roomTypeId: input.roomTypeId,
        ratePlanId: input.ratePlanId,
        validFrom: input.validFrom ? parseDay(input.validFrom) : null,
        validTo: input.validTo ? parseDay(input.validTo) : null,
        isActive: input.isActive,
      },
    });
    await tx.packageComponent.createMany({ data: componentRows(ctx, row.id, input.components) });
    return tx.package.findFirstOrThrow({ where: { id: row.id }, include: packageInclude });
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.package.create',
    entity: 'package',
    entityId: p.id,
    after: toPackage(p),
  });
  return toPackage(p);
}

export async function updatePackage(ctx: Ctx, id: string, input: Body<typeof packageUpdate>) {
  const before = await loadPackage(ctx, id);
  await validate(ctx, before.propertyId, input);
  const p = await ctx.db.$transaction(async (tx) => {
    await tx.package.update({
      where: { id },
      data: {
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.name ? { nameI18n: input.name } : {}),
        ...(input.description !== undefined ? { descriptionI18n: input.description } : {}),
        ...(input.price !== undefined ? { price: BigInt(input.price) } : {}),
        ...(input.roomTypeId ? { roomTypeId: input.roomTypeId } : {}),
        ...(input.ratePlanId ? { ratePlanId: input.ratePlanId } : {}),
        ...(input.validFrom !== undefined
          ? { validFrom: input.validFrom ? parseDay(input.validFrom) : null }
          : {}),
        ...(input.validTo !== undefined
          ? { validTo: input.validTo ? parseDay(input.validTo) : null }
          : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
    });
    if (input.components) {
      // Components already sold keep their rows (rights point at them): only unused ones go.
      const used = await tx.packageEntitlement.findMany({
        where: { component: { packageId: id } },
        select: { componentId: true },
      });
      const keep = new Set(used.map((u) => u.componentId));
      if (keep.size)
        throw conflict('The package was already sold: create a new one', {
          reason: 'PACKAGE_SOLD',
        });
      await tx.packageComponent.deleteMany({ where: { packageId: id } });
      await tx.packageComponent.createMany({ data: componentRows(ctx, id, input.components) });
    }
    return tx.package.findFirstOrThrow({ where: { id }, include: packageInclude });
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.package.update',
    entity: 'package',
    entityId: id,
    before: toPackage(before),
    after: toPackage(p),
  });
  return toPackage(p);
}

// ───────────────────────────── bookings ─────────────────────────────

const bookingInclude = {
  package: { select: { id: true, nameI18n: true } },
  guest: { select: { id: true, firstName: true, lastName: true } },
  reservation: { select: { id: true, number: true, status: true } },
  entitlements: { orderBy: { createdAt: 'asc' } },
} as const satisfies Prisma.PackageBookingInclude;
type BookingRow = Prisma.PackageBookingGetPayload<{ include: typeof bookingInclude }>;

const toBooking = (b: BookingRow) => ({
  id: b.id,
  propertyId: b.propertyId,
  packageId: b.packageId,
  packageName: i18nName(b.package.nameI18n),
  guestId: b.guestId,
  guestName: `${b.guest.firstName} ${b.guest.lastName}`.trim(),
  reservationId: b.reservationId,
  reservationNumber: b.reservation?.number ?? null,
  folioId: b.folioId,
  status: b.status,
  arrival: formatDay(b.arrival),
  departure: formatDay(b.departure),
  currency: b.currency,
  price: num(b.price),
  breakdown: b.breakdown,
  cancelledAt: iso(b.cancelledAt),
  cancelReason: b.cancelReason,
  entitlements: b.entitlements.map((e) => ({
    id: e.id,
    type: e.type,
    refId: e.refId,
    qty: e.qty,
    used: e.used,
    remaining: e.qty - e.used,
    amount: num(e.amount),
  })),
});

export async function listPackageBookings(ctx: Ctx, q: Body<typeof packageBookingsQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.packageBooking.findMany({
    where: {
      propertyId: q.propertyId,
      ...(q.guestId ? { guestId: q.guestId } : {}),
      ...(q.status ? { status: q.status } : {}),
    },
    include: bookingInclude,
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  return { items: rows.map(toBooking) };
}

export async function getPackageBooking(ctx: Ctx, id: string) {
  const b = must(
    await ctx.db.packageBooking.findFirst({ where: { id }, include: bookingInclude }),
    'Package booking',
  );
  assertPropertyAccess(ctx, b.propertyId);
  return toBooking(b);
}

/** Books a package: the reservation at the package price, the rights and the department lines. */
export async function bookPackage(ctx: Ctx, id: string, input: Body<typeof packageBookBody>) {
  const pkg = await loadPackage(ctx, id);
  if (!pkg.isActive) throw conflict('The package is not on sale', { reason: 'PACKAGE_INACTIVE' });
  if (!pkg.roomTypeId || !pkg.ratePlanId)
    throw conflict('The package has no room type / rate plan', { reason: 'PACKAGE_INCOMPLETE' });
  const nightsComp = pkg.packageComponents.find((c) => c.type === 'ROOM_NIGHT');
  if (!nightsComp) throw conflict('The package has no nights', { reason: 'PACKAGE_INCOMPLETE' });
  const departure = addDays(input.arrival, nightsComp.qty);
  if (
    (pkg.validFrom && input.arrival < formatDay(pkg.validFrom)) ||
    (pkg.validTo && input.arrival > formatDay(pkg.validTo))
  )
    throw conflict('The package is not valid on these dates', { reason: 'PACKAGE_NOT_VALID' });
  must(await ctx.db.guest.findFirst({ where: { id: input.guestId, deletedAt: null } }), 'Guest');
  const comps = pkg.packageComponents;
  const amounts = splitByWeights(
    num(pkg.price),
    comps.map((c) => shareToUnits(c.revenueShare.toString())),
  );
  const breakdown = comps.map((c, i) => ({
    componentId: c.id,
    type: c.type,
    refId: c.refId,
    qty: c.qty,
    department: PACKAGE_COMPONENT_DEPARTMENT[c.type],
    amount: amounts[i]!,
  }));
  const roomAmount = breakdown
    .filter((b) => b.type === 'ROOM_NIGHT')
    .reduce((s, b) => s + b.amount, 0);
  const nights = nightsOf(input.arrival, departure);
  const perNight = splitByWeights(
    roomAmount,
    nights.map(() => 1),
  );
  const labels = new Map<string, string>();
  for (const c of comps)
    if (c.refId) {
      const svc =
        c.type === 'SPA'
          ? await ctx.db.spaService.findFirst({
              where: { id: c.refId },
              select: { nameI18n: true, taxId: true },
            })
          : c.type === 'ACTIVITY'
            ? await ctx.db.activity.findFirst({
                where: { id: c.refId },
                select: { nameI18n: true, taxId: true },
              })
            : null;
      if (svc) labels.set(c.id, i18nName(svc.nameI18n));
    }
  let bookingId = '';
  const created = await createReservation(
    ctx,
    {
      propertyId: pkg.propertyId,
      arrival: input.arrival,
      departure,
      guest: { id: input.guestId },
      rooms: [
        {
          roomTypeId: pkg.roomTypeId,
          ratePlanId: pkg.ratePlanId,
          adults: input.adults,
          children: input.children,
        },
      ],
      status: 'CONFIRMED',
      channel: 'FRONT_DESK',
      notes: [`Forfait ${i18nName(pkg.nameI18n)}`, input.notes].filter(Boolean).join(' — '),
      notifyGuest: input.notifyGuest,
      joinWaitlistIfUnavailable: false,
    },
    {
      afterWrite: async (tx: Tx, reservationId: string) => {
        const rr = await tx.reservationRoom.findFirstOrThrow({ where: { reservationId } });
        // Nightly prices = the room share of the package (the night audit posts them).
        const old = parseNightPrices(rr.dailyPrices);
        const daily = nights.map((date, i) => {
          const o = old.find((n) => n.date === date);
          return {
            date,
            rateId: o?.rateId ?? null,
            seasonId: o?.seasonId ?? null,
            base: perNight[i]!,
            extraAdultAmount: 0,
            extraChildAmount: 0,
            total: perNight[i]!,
          };
        });
        await tx.reservationRoom.update({
          where: { id: rr.id },
          data: { dailyPrices: daily as unknown as Prisma.InputJsonValue },
        });
        const folio0 = await ensureRoomFolio(ctx, tx, rr.id);
        const folio = await lockFolio(tx, folio0.id);
        const prop = await tx.property.findFirstOrThrow({
          where: { id: pkg.propertyId },
          select: { businessDate: true },
        });
        const pb = await tx.packageBooking.create({
          data: {
            tenantId: ctx.tenantId,
            propertyId: pkg.propertyId,
            packageId: pkg.id,
            reservationId,
            guestId: input.guestId,
            folioId: folio.id,
            arrival: parseDay(input.arrival),
            departure: parseDay(departure),
            currency: pkg.currency,
            price: pkg.price,
            breakdown: breakdown as unknown as Prisma.InputJsonValue,
            createdBy: ctx.actorId,
          },
        });
        bookingId = pb.id;
        for (const b of breakdown) {
          const ent = await tx.packageEntitlement.create({
            data: {
              tenantId: ctx.tenantId,
              packageBookingId: pb.id,
              componentId: b.componentId,
              type: b.type,
              refId: b.refId,
              qty: b.qty,
              used: b.type === 'ROOM_NIGHT' || b.type === 'MEAL' ? b.qty : 0,
              currency: pkg.currency,
              amount: BigInt(b.amount),
            },
          });
          if (b.type === 'ROOM_NIGHT' || b.amount <= 0) continue;
          const comp = comps.find((c) => c.id === b.componentId)!;
          const taxId =
            b.type === 'SPA' && b.refId
              ? ((
                  await tx.spaService.findFirst({ where: { id: b.refId }, select: { taxId: true } })
                )?.taxId ?? null)
              : b.type === 'ACTIVITY' && b.refId
                ? ((
                    await tx.activity.findFirst({ where: { id: b.refId }, select: { taxId: true } })
                  )?.taxId ?? null)
                : null;
          const appliesTo =
            b.type === 'SPA' ? 'SPA' : b.type === 'ACTIVITY' ? 'ACTIVITY' : 'RESTAURANT';
          await insertCharge(ctx, tx, folio, {
            type: 'PACKAGE',
            label:
              `Forfait ${i18nName(pkg.nameI18n)} — ${comp.label ?? labels.get(comp.id) ?? b.type}`.slice(
                0,
                250,
              ),
            departmentCode: b.department,
            qtyMilli: BigInt(b.qty) * 1000n,
            gross: BigInt(b.amount),
            taxes: await departmentTaxes(tx, pkg.propertyId, taxId, appliesTo),
            sourceType: SRC.packageComponent,
            sourceId: ent.id,
            businessDate: formatDay(prop.businessDate),
          });
        }
        await finishPosting(ctx, tx, folio, 'line_posted', { packageBookingId: pb.id });
        await publishSpaEvent(tx, SPA_EVENTS.appointmentChanged, pkg.propertyId, {
          packageBookingId: pb.id,
          action: 'package_booked',
        });
      },
    },
  );
  await ctx.audit({
    action: 'spa.package.book',
    entity: 'package_booking',
    entityId: bookingId,
    after: {
      packageId: pkg.id,
      reservationId: created.reservation.id,
      price: num(pkg.price),
      breakdown,
    },
  });
  return {
    booking: await getPackageBooking(ctx, bookingId),
    reservation: created.reservation,
    warnings: created.warnings,
  };
}

/** Cancels a package booking: reservation cancelled, PACKAGE lines reversed, rights withdrawn. */
export async function cancelPackageBooking(
  ctx: Ctx,
  id: string,
  input: Body<typeof packageCancelBody>,
) {
  const b = await getPackageBooking(ctx, id);
  if (b.status === 'CANCELLED') return b;
  if (b.entitlements.some((e) => (e.type === 'SPA' || e.type === 'ACTIVITY') && e.used > 0)) {
    // Scheduled (not performed) appointments give their right back; performed ones block.
    const done = await ctx.db.appointment.count({
      where: {
        packageEntitlementId: { in: b.entitlements.map((e) => e.id) },
        status: { in: ['IN_PROGRESS', 'COMPLETED'] },
      },
    });
    if (done)
      throw conflict('A treatment of the package was already given', { reason: 'PACKAGE_IN_USE' });
    await ctx.db.appointment.updateMany({
      where: {
        packageEntitlementId: { in: b.entitlements.map((e) => e.id) },
        status: { in: ['BOOKED', 'CONFIRMED'] },
      },
      data: {
        status: 'CANCELLED',
        cancelledAt: now(),
        cancelledBy: ctx.actorId,
        cancelReason: input.reason,
        feeAmount: 0n,
        settlement: 'NONE',
        settledAt: now(),
      },
    });
  }
  if (b.folioId)
    for (const e of b.entitlements)
      if (e.type !== 'ROOM_NIGHT' && e.amount > 0)
        await reversePostings(ctx, b.folioId, e.id, [SRC.packageComponent], input.reason);
  if (b.reservationId) {
    const r = await ctx.db.reservation.findFirst({
      where: { id: b.reservationId },
      select: { status: true },
    });
    if (r && (r.status === 'PENDING' || r.status === 'CONFIRMED'))
      await cancelReservation(ctx, b.reservationId, {
        reasonCode: input.reasonCode,
        note: input.reason,
        waivePenalty: true,
        notifyGuest: false,
      });
  }
  await ctx.db.$transaction(async (tx) => {
    await tx.packageBooking.update({
      where: { id },
      data: { status: 'CANCELLED', cancelledAt: now(), cancelReason: input.reason },
    });
    await tx.packageEntitlement.updateMany({ where: { packageBookingId: id }, data: { used: 0 } });
    await publishSpaEvent(tx, SPA_EVENTS.appointmentChanged, b.propertyId, {
      packageBookingId: id,
      action: 'package_cancelled',
    });
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.package.cancel',
    entity: 'package_booking',
    entityId: id,
    after: { reason: input.reason },
  });
  return getPackageBooking(ctx, id);
}
