import type { Request, Response } from 'express';
import { notFound } from '../../lib/errors.js';
import { searchAvailability } from '../availability/service.js';
import { invalid, num } from '../property/common.js';
import { notificationDeps } from '../notifications/deps.js';
import { assertFeature, hasFeature, portalCtx, setting, tenantIdOf } from './context.js';
import { isOffered, priceExtras } from './extras.js';
import { portalSettings } from './settings.js';
import { assertServable } from '../security/file-scan.js';

/** Integer share of `total` (percent is an integer): no float, rounded down. */
export function percentOf(total: number, percent: number): number {
  return Number((BigInt(total) * BigInt(percent)) / 100n);
}

export type Locale = 'fr' | 'en';
export const localeOf = (v: unknown): Locale => (v === 'en' ? 'en' : 'fr');

/** Label of an i18n JSON in the visitor language, falling back to French then to any value. */
export function pick(value: unknown, locale: Locale, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    const v = o[locale] ?? o.fr ?? Object.values(o).find((x) => typeof x === 'string');
    if (typeof v === 'string') return v;
  }
  return fallback;
}

/** The property served by the storefront: the requested one, else the first active one. */
export async function storefrontProperty(req: Request, propertyId?: string) {
  const prop = await req.services.db.property.findFirst({
    where: { deletedAt: null, ...(propertyId ? { id: propertyId } : {}) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (!prop) throw notFound('Property not found');
  return prop;
}

const photoUrl = (id: string) => `/api/v1/portal/site/photos/${id}`;

/**
 * `GET /portal/site` (PC-01): hotel presentation, unit types (photos, amenities, "from" price)
 * and the spa / restaurant / activities sections. A section is returned only when its feature
 * is in the tenant plan; `features.booking` tells the portal which booking path to show.
 */
export async function siteContent(req: Request, locale: Locale, propertyId?: string) {
  const tenantId = tenantIdOf(req);
  const { services } = req;
  const ctx = portalCtx(req);
  const prop = await storefrontProperty(req, propertyId);
  const [booking, spa, restaurant, activities, loyalty] = await Promise.all(
    ['portal.booking', 'spa', 'restaurant', 'activities', 'loyalty'].map((k) =>
      hasFeature(services, tenantId, k),
    ),
  );

  const roomTypes = await services.db.roomType.findMany({
    where: { propertyId: prop.id, deletedAt: null, isActive: true },
    orderBy: [{ sort: 'asc' }, { code: 'asc' }],
  });
  const rates = roomTypes.length
    ? await services.db.rate.findMany({
        where: {
          roomTypeId: { in: roomTypes.map((r) => r.id) },
          ratePlan: { propertyId: prop.id, isPublic: true, isActive: true, deletedAt: null },
        },
        select: { roomTypeId: true, price: true, currency: true },
      })
    : [];
  const from = new Map<string, { amount: number; currency: string }>();
  for (const r of rates) {
    const cur = from.get(r.roomTypeId);
    const amount = num(r.price);
    if (!cur || amount < cur.amount) from.set(r.roomTypeId, { amount, currency: r.currency });
  }

  const text = async (def: (typeof portalSettings)[keyof typeof portalSettings]) =>
    pick(await setting(ctx, def as never, prop.id), locale) || null;

  const out = {
    hotel: {
      propertyId: prop.id,
      name: prop.name,
      city: prop.city,
      address: prop.address,
      phone: prop.phone,
      email: prop.email,
      currency: prop.currency,
      checkinTime: prop.checkinTime,
      checkoutTime: prop.checkoutTime,
      intro: await text(portalSettings.siteIntro),
    },
    features: { booking, spa, restaurant, activities, loyalty },
    unitTypes: roomTypes.map((r) => ({
      id: r.id,
      code: r.code,
      name: pick(r.nameI18n, locale, r.name),
      description: pick(r.descriptionI18n, locale, r.description ?? '') || null,
      beds: r.beds,
      sizeM2: r.sizeM2,
      maxAdults: r.maxAdults,
      maxChildren: r.maxChildren,
      amenities: r.amenities,
      photos: r.photos.map(photoUrl),
      fromPrice: from.get(r.id) ?? null,
    })),
    spa: null as null | {
      text: string | null;
      services: { id: string; name: string; durationMin: number; price: number; currency: string }[];
    },
    restaurant: null as null | {
      text: string | null;
      outlets: { id: string; name: string; type: string; openingHours: unknown }[];
    },
    activities: null as null | {
      text: string | null;
      items: {
        id: string;
        name: string;
        description: string | null;
        category: string | null;
        durationMin: number | null;
        pricePerPerson: number;
        currency: string;
      }[];
    },
  };

  if (spa) {
    const services_ = await services.db.spaService.findMany({
      where: { propertyId: prop.id, isActive: true, deletedAt: null },
      orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }],
      take: 50,
    });
    out.spa = {
      text: await text(portalSettings.siteSpa),
      services: services_.map((s) => ({
        id: s.id,
        name: pick(s.nameI18n, locale),
        durationMin: s.durationMin,
        price: num(s.price),
        currency: s.currency,
      })),
    };
  }
  if (restaurant) {
    const outlets = await services.db.outlet.findMany({
      where: { propertyId: prop.id, isActive: true, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    out.restaurant = {
      text: await text(portalSettings.siteRestaurant),
      outlets: outlets.map((o) => ({
        id: o.id,
        name: o.name,
        type: o.type,
        openingHours: o.openingHours,
      })),
    };
  }
  if (activities) {
    const items = await services.db.activity.findMany({
      where: { propertyId: prop.id, isActive: true, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
    out.activities = {
      text: await text(portalSettings.siteActivities),
      items: items.map((a) => ({
        id: a.id,
        name: pick(a.nameI18n, locale),
        description: pick(a.descriptionI18n, locale) || null,
        category: a.category,
        durationMin: a.durationMin,
        pricePerPerson: num(a.pricePerPerson),
        currency: a.currency,
      })),
    };
  }
  return out;
}

/** `GET /portal/site/photos/:id`: signed redirect, only for photos of an active unit type. */
export async function sitePhoto(req: Request, res: Response, id: string) {
  const owner = await req.services.db.roomType.findFirst({
    where: { photos: { has: id }, deletedAt: null, isActive: true },
    select: { id: true },
  });
  const file = owner
    ? await req.services.db.file.findFirst({
        where: { id },
        select: { key: true, scanStatus: true },
      })
    : null;
  if (!file) throw notFound('Photo not found');
  await assertServable(req.services, file);
  const url = await notificationDeps(req.services).storage.signedUrl(file.key);
  res.set('Cache-Control', 'public, max-age=120');
  res.redirect(302, url);
}

/** Booking options shown in the path: deposit policy, accepted methods, optional services. */
export async function bookingOptions(req: Request, locale: Locale, propertyId: string) {
  const ctx = portalCtx(req);
  const [required, percent, methods, instructions, extras, hold] = await Promise.all([
    setting(ctx, portalSettings.depositRequired, propertyId),
    setting(ctx, portalSettings.depositPercent, propertyId),
    setting(ctx, portalSettings.depositMethods, propertyId),
    setting(ctx, portalSettings.depositInstructions, propertyId),
    setting(ctx, portalSettings.bookingExtras, propertyId),
    setting(ctx, portalSettings.holdHours, propertyId),
  ]);
  return {
    deposit: {
      required,
      percent,
      methods,
      instructions,
    },
    holdHours: hold,
    // Only the services with a catalogue price are offered (priced by the server in the quote).
    extras: extras.filter(isOffered).map((e) => ({
      code: e.code,
      label: pick(e.label, locale, e.code),
      unit: e.unit ?? 'STAY',
      unitPrice: e.price,
    })),
  };
}

/**
 * `GET /portal/site/availability` (PC-02, feature `portal.booking`): sellable unit types for a
 * stay with the cheapest public rate plan. Free-unit counts are never exposed.
 */
export async function siteAvailability(
  req: Request,
  q: {
    propertyId?: string | undefined;
    arrival: string;
    departure: string;
    adults: number;
    children: number;
    locale: Locale;
  },
) {
  await assertFeature(req.services, tenantIdOf(req), 'portal.booking');
  const prop = await storefrontProperty(req, q.propertyId);
  const ctx = portalCtx(req);
  const options = await bookingOptions(req, q.locale, prop.id);
  const depositPercent = options.deposit.percent;
  const res = await searchAvailability(ctx, {
    propertyId: prop.id,
    arrival: q.arrival,
    departure: q.departure,
    adults: q.adults,
    children: q.children,
    rooms: 1,
  });
  const types = await req.services.db.roomType.findMany({
    where: { id: { in: res.roomTypes.map((r) => r.roomTypeId) } },
  });
  const byId = new Map(types.map((t) => [t.id, t]));
  const items = res.roomTypes.flatMap((rt) => {
    const t = byId.get(rt.roomTypeId);
    if (!t || !rt.sellable) return [];
    const plans = rt.ratePlans
      .filter((p) => p.isPublic && p.available && p.quote)
      .map((p) => {
        const quote = p.quote as unknown as {
          total: number;
          currency: string;
          netSubtotal: number;
          taxes: { code: string; name: string; inclusive: boolean; amount: number }[];
        };
        const total = Number(quote.total);
        return {
          ratePlanId: p.ratePlanId,
          name: p.name,
          mealPlan: p.mealPlan,
          /** TTC: what the guest pays, the base of the deposit and of the stored reservation. */
          total,
          subtotal: Number(quote.netSubtotal),
          taxTotal: quote.taxes.reduce((a, x) => a + x.amount, 0),
          taxes: quote.taxes.map((x) => ({
            code: x.code,
            name: x.name,
            inclusive: x.inclusive,
            amount: x.amount,
          })),
          depositAmount: percentOf(total, depositPercent),
          currency: String(quote.currency),
        };
      })
      .sort((a, b) => a.total - b.total);
    if (!plans.length) return [];
    return [
      {
        roomTypeId: rt.roomTypeId,
        name: pick(t.nameI18n, q.locale, t.name),
        description: pick(t.descriptionI18n, q.locale, t.description ?? '') || null,
        beds: t.beds,
        sizeM2: t.sizeM2,
        maxAdults: t.maxAdults,
        maxChildren: t.maxChildren,
        amenities: t.amenities,
        photos: t.photos.map(photoUrl),
        ratePlans: plans,
      },
    ];
  });
  return {
    propertyId: prop.id,
    arrival: q.arrival,
    departure: q.departure,
    nights: res.nights,
    options,
    items,
  };
}


/**
 * `GET /portal/site/booking-quote` (PC-02): the total of a stay with its optional services, priced
 * by the server: rate plan total (TTC) + services, and the deposit on that total. It is the same
 * calculation as the booking (`createBooking`), so the amount shown is the amount stored.
 */
export async function bookingQuote(
  req: Request,
  q: {
    propertyId?: string | undefined;
    arrival: string;
    departure: string;
    adults: number;
    children: number;
    roomTypeId: string;
    ratePlanId?: string | undefined;
    extras: string[];
    locale: Locale;
  },
) {
  await assertFeature(req.services, tenantIdOf(req), 'portal.booking');
  const prop = await storefrontProperty(req, q.propertyId);
  const ctx = portalCtx(req);
  const [defs, percent] = await Promise.all([
    setting(ctx, portalSettings.bookingExtras, prop.id),
    setting(ctx, portalSettings.depositPercent, prop.id),
  ]);
  const res = await searchAvailability(ctx, {
    propertyId: prop.id,
    arrival: q.arrival,
    departure: q.departure,
    adults: q.adults,
    children: q.children,
    roomTypeId: q.roomTypeId,
    rooms: 1,
  });
  const rt = res.roomTypes[0];
  const plans = (rt?.ratePlans ?? [])
    .filter((p) => p.isPublic && p.available && p.quote)
    .sort((a, b) => Number((a.quote as { total: number }).total) - Number((b.quote as { total: number }).total));
  const plan = q.ratePlanId ? plans.find((p) => p.ratePlanId === q.ratePlanId) : plans[0];
  if (!rt || !rt.sellable || !plan) throw notFound('This rate is not available');
  const stay = plan.quote as unknown as { total: number; currency: string };
  const priced = priceExtras(defs, q.extras, { nights: res.nights, persons: q.adults + q.children }, q.locale);
  if ('unknown' in priced) throw invalid('extras', `Unknown service ${priced.unknown}`);
  const total = Number(stay.total) + priced.total;
  return {
    currency: String(stay.currency),
    stayTotal: Number(stay.total),
    extras: priced.items,
    extrasTotal: priced.total,
    total,
    depositAmount: percentOf(total, percent),
  };
}
