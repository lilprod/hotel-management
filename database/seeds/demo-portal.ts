/**
 * Demo customer portal data (L15).
 *
 * - Guest accounts (e-mail + password, verified) on Hôtel 2 Février (Premium) and Jess Hôtel
 *   (Medium), on guests that already have past, upcoming and in-house stays (see
 *   `demo-reservations.ts`). Accounts need the demo password, like the owners.
 * - Hôtel 2 Février: the pending PORTAL reservation `opt-2` carries a declared mobile-money
 *   deposit (SUBMITTED) waiting for the reception to validate it; deposit settings and payment
 *   instructions of the two tenants with online booking.
 * - Kpalimé (Standard, storefront only): one non-binding booking request.
 *
 * Idempotent: deterministic ids and upserts. Fictional Togolese names and +228 numbers.
 */
import type { AdminClient } from '../src/index.js';
import { ensurePasswordHash, seedId, SEED_CURRENCY, type Logger } from './common.js';
import { demoIds } from './demo-common.js';
import { JESS_SLUG } from './demo-jess.js';
import { KPALIME_SLUG } from './demo-kpalime.js';
import { LOME_SLUG } from './demo-lome.js';
import { addDays, utcDay } from './demo-reservations.js';

export interface DemoPortalOptions {
  demoPassword?: string;
  /** Reference date `YYYY-MM-DD` (UTC), the one given to the reservations seed. */
  referenceDate?: string;
  log: Logger;
}

export interface DemoPortalSummary {
  accounts: number;
  deposits: number;
  bookingRequests: number;
  settings: number;
}

/** Guests (index in the tenant's ten demo guests) that get a portal account. */
const ACCOUNTS: Record<string, readonly number[]> = {
  // 1 Afi Ayivi: in house + upcoming option; 3 Akossiwa Lawson: the pending portal booking;
  // 5 Essi Togbé: past stay + upcoming confirmed stay.
  [LOME_SLUG]: [1, 3, 5],
  // 1: past + upcoming, 7: in house.
  [JESS_SLUG]: [1, 7],
};

const guestId = (slug: string, n: number) => seedId(`guest:${slug}:${n}`);

/** Tenants with online booking get a deposit policy and the places to send the money. */
const PORTAL_SETTINGS: Record<string, Record<string, unknown>> = {
  [LOME_SLUG]: {
    'portal.deposit_required': true,
    'portal.deposit_percent': 30,
    'portal.deposit_instructions': {
      MIXX: 'Marchand Mixx by Yas : +228 90 00 01 01 (démo)',
      MOOV_MONEY: 'Moov Money : +228 99 00 01 01 (démo)',
      BANK_TRANSFER: 'Virement : TG00 0000 0000 0000 0000 0000 (démo)',
    },
    'portal.hold_hours': 48,
    'portal.site_intro': {
      fr: 'Au cœur de Lomé, à deux pas de la plage, l’Hôtel 2 Février vous accueille depuis plus de trente ans.',
      en: 'In the heart of Lomé, a short walk from the beach, Hôtel 2 Février has welcomed guests for over thirty years.',
    },
  },
  [JESS_SLUG]: {
    'portal.deposit_required': false,
    'portal.deposit_percent': 20,
    'portal.deposit_instructions': {
      MIXX: 'Marchand Mixx by Yas : +228 90 00 02 02 (démo)',
    },
    'portal.deposit_methods': ['MIXX', 'BANK_TRANSFER'],
  },
  [KPALIME_SLUG]: {
    'portal.site_intro': {
      fr: 'Entre forêt et collines, une étape paisible à Kpalimé. Écrivez-nous, nous vous répondons dans la journée.',
      en: 'Between forest and hills, a quiet stop in Kpalimé. Write to us, we answer the same day.',
    },
  },
};

export async function seedDemoPortal(
  admin: AdminClient,
  options: DemoPortalOptions,
): Promise<DemoPortalSummary> {
  const referenceDate = options.referenceDate ?? utcDay();
  const summary: DemoPortalSummary = { accounts: 0, deposits: 0, bookingRequests: 0, settings: 0 };

  // Settings (tenant scope).
  for (const [slug, values] of Object.entries(PORTAL_SETTINGS)) {
    const tenantId = demoIds.tenant(slug);
    for (const [key, value] of Object.entries(values)) {
      await admin.setting.upsert({
        where: { scope_scopeId_key: { scope: 'TENANT', scopeId: tenantId, key } },
        create: { tenantId, scope: 'TENANT', scopeId: tenantId, key, value: value as never },
        update: { value: value as never },
      });
      summary.settings += 1;
    }
  }

  // Guest accounts.
  if (options.demoPassword) {
    for (const [slug, numbers] of Object.entries(ACCOUNTS)) {
      const tenantId = demoIds.tenant(slug);
      for (const n of numbers) {
        const guest = await admin.guest.findUniqueOrThrow({ where: { id: guestId(slug, n) } });
        const email = guest.email ?? `client${n}@${slug}.example.invalid`;
        const existing = await admin.guestAccount.findUnique({ where: { guestId: guest.id } });
        const passwordHash = await ensurePasswordHash(existing?.passwordHash, options.demoPassword);
        await admin.guestAccount.upsert({
          where: { guestId: guest.id },
          create: {
            id: seedId(`guest-account:${slug}:${n}`),
            tenantId,
            guestId: guest.id,
            email,
            passwordHash,
            emailVerifiedAt: new Date(`${referenceDate}T08:00:00Z`),
            locale: 'fr',
          },
          update: { email, passwordHash, isActive: true },
        });
        summary.accounts += 1;
      }
    }
  }

  // Lomé: the pending portal reservation `opt-2` has a declared Mixx deposit to validate.
  {
    const slug = LOME_SLUG;
    const tenantId = demoIds.tenant(slug);
    const reservationId = seedId(`reservation:${slug}:opt-2`);
    const rooms = await admin.reservationRoom.findMany({
      where: { reservationId },
      select: { dailyPrices: true },
    });
    const total = rooms.reduce(
      (sum, rr) =>
        sum +
        (rr.dailyPrices as { total?: number }[]).reduce((t, n) => t + Number(n.total ?? 0), 0),
      0,
    );
    if (total > 0) {
      const data = {
        tenantId,
        reservationId,
        currency: SEED_CURRENCY,
        amount: BigInt(Math.floor((total * 30) / 100)),
        method: 'MIXX' as const,
        reference: 'MX-DEMO-260042',
        status: 'SUBMITTED' as const,
      };
      await admin.depositDeclaration.upsert({
        where: { id: seedId(`deposit:${slug}:opt-2`) },
        create: { id: seedId(`deposit:${slug}:opt-2`), ...data },
        update: data,
      });
      summary.deposits += 1;
    }
  }

  // Kpalimé (Standard plan): one booking request from the storefront.
  {
    const slug = KPALIME_SLUG;
    const id = seedId(`booking-request:${slug}:1`);
    const data = {
      tenantId: demoIds.tenant(slug),
      propertyId: demoIds.property(slug),
      firstName: 'Mawuena',
      lastName: 'Adjovi',
      email: 'mawuena.adjovi@client.example.invalid',
      phone: '+22891000042',
      arrival: new Date(`${addDays(referenceDate, 21)}T00:00:00Z`),
      departure: new Date(`${addDays(referenceDate, 23)}T00:00:00Z`),
      adults: 2,
      children: 1,
      message: 'Bonjour, nous cherchons une chambre familiale calme pour un week-end. Merci.',
      locale: 'fr',
      status: 'PENDING' as const,
    };
    await admin.bookingRequest.upsert({ where: { id }, create: { id, ...data }, update: data });
    summary.bookingRequests += 1;
  }

  options.log(
    `portal: ${summary.accounts} accounts, ${summary.deposits} deposit, ${summary.bookingRequests} request`,
  );
  return summary;
}
