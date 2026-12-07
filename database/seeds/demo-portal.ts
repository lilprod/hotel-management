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
import { ensurePasswordHash, seedId, SEED_CURRENCY, seedToday, type Logger } from './common.js';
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
  invoices: number;
  payments: number;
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
    // Optional services of the booking path, priced TTC (XOF): quoted by the server.
    'portal.booking_extras': [
      {
        code: 'BREAKFAST',
        label: { fr: 'Petit-déjeuner', en: 'Breakfast' },
        price: 4000,
        unit: 'PERSON_NIGHT',
        departmentCode: 'RES',
      },
      {
        code: 'AIRPORT_TRANSFER',
        label: { fr: 'Transfert aéroport', en: 'Airport transfer' },
        price: 15000,
        unit: 'STAY',
        departmentCode: 'EXTRA',
      },
      {
        code: 'SPA_WELCOME',
        label: { fr: 'Soin de bienvenue au spa', en: 'Spa welcome treatment' },
        price: 20000,
        unit: 'PERSON',
        departmentCode: 'SPA',
      },
    ],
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
  const referenceDate = options.referenceDate ?? utcDay(seedToday());
  const summary: DemoPortalSummary = {
    accounts: 0,
    deposits: 0,
    bookingRequests: 0,
    settings: 0,
    invoices: 0,
    payments: 0,
  };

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

  // « Invoices and payments » of the guest accounts: never empty.
  {
    const billing = await seedPortalBilling(admin, referenceDate);
    summary.invoices = billing.invoices;
    summary.payments = billing.payments;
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
    `portal: ${summary.accounts} accounts, ${summary.deposits} deposit, ${summary.bookingRequests} request, ${summary.invoices} invoices, ${summary.payments} payments`,
  );
  return summary;
}

/**
 * Folio, invoice and payments of each portal account's most relevant stay, so that the guest's
 * « Invoices and payments » page has content: the latest past (checked-out) stay with its FINAL
 * invoice settled by a deposit and a payment at check-out; otherwise the in-house stay with an
 * INTERIM invoice for the nights so far and its deposit. Dates are relative to the seed day;
 * amounts follow the property's lodging taxes (same rules as the stay quote, exclusive taxes);
 * numbers continue the gap-free sequences (folio, invoice, receipt) so that real documents never
 * collide with the seeded ones.
 */
async function seedPortalBilling(
  admin: AdminClient,
  referenceDate: string,
): Promise<{ invoices: number; payments: number }> {
  const year = Number(referenceDate.slice(0, 4));
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const pad = (v: number) => String(v).padStart(6, '0');
  let invoices = 0;
  let payments = 0;
  const counters = new Map<
    string,
    { tenantId: string; folio: number; invoice: number; receipt: number }
  >();

  for (const [slug, numbers] of Object.entries(ACCOUNTS)) {
    const tenantId = demoIds.tenant(slug);
    for (const n of numbers) {
      const gid = guestId(slug, n);
      const guest = await admin.guest.findUniqueOrThrow({ where: { id: gid } });
      const include = { reservationRooms: { orderBy: { createdAt: 'asc' as const } } };
      const past = await admin.reservation.findFirst({
        where: { bookerGuestId: gid, status: 'CHECKED_OUT' },
        orderBy: { departure: 'desc' },
        include,
      });
      const res =
        past ??
        (await admin.reservation.findFirst({
          where: { bookerGuestId: gid, status: 'CHECKED_IN' },
          orderBy: { arrival: 'desc' },
          include,
        }));
      const room = res?.reservationRooms[0];
      if (!res || !room) continue;
      const isPast = res.status === 'CHECKED_OUT';
      const nights = (room.dailyPrices as { date: string; total: number }[]).filter(
        (d) => isPast || d.date <= referenceDate,
      );
      if (!nights.length) continue;

      const taxes = await admin.tax.findMany({
        where: { propertyId: res.propertyId, deletedAt: null, appliesTo: { has: 'LODGING' } },
        orderBy: { code: 'asc' },
      });
      const persons = BigInt(room.adults + room.children);
      const c = counters.get(res.propertyId) ?? { tenantId, folio: 0, invoice: 0, receipt: 0 };
      counters.set(res.propertyId, c);
      c.folio += 1;
      c.invoice += 1;
      const folioId = seedId(`portal-folio:${res.id}`);
      const base = { tenantId, propertyId: res.propertyId };

      // Charges: one room line per night + one tax line per tax.
      const rows = new Map<
        string,
        {
          code: string;
          name: string;
          type: string;
          rate: string | null;
          base: number;
          amount: number;
        }
      >();
      let net = 0;
      let percentTax = 0;
      let fixedTax = 0;
      const lines: { id: string; data: Record<string, unknown> }[] = [];
      const invoiceLines: Record<string, string | number>[] = [];
      for (const d of nights) {
        const lineId = seedId(`portal-line:${folioId}:${d.date}:room`);
        const businessDate = new Date(`${d.date}T00:00:00Z`);
        let nightTax = 0n;
        const taxLines: typeof lines = [];
        for (const t of taxes) {
          const amount =
            t.type === 'PERCENT'
              ? (BigInt(d.total) * BigInt(Math.round(Number(t.value) * 100))) / 10_000n
              : BigInt(t.value.toString().split('.')[0]!) *
                (t.type === 'FIXED_PER_PERSON_NIGHT' ? persons : 1n);
          nightTax += amount;
          const row = rows.get(t.code) ?? {
            code: t.code,
            name: t.name,
            type: t.type,
            rate: t.type === 'PERCENT' ? String(Number(t.value)) : null,
            base: 0,
            amount: 0,
          };
          row.base += d.total;
          row.amount += Number(amount);
          rows.set(t.code, row);
          if (t.type === 'PERCENT') percentTax += Number(amount);
          else fixedTax += Number(amount);
          taxLines.push({
            id: seedId(`portal-line:${folioId}:${d.date}:${t.code}`),
            data: {
              type: 'TAX',
              departmentCode: t.code,
              label: t.name,
              qty: '1',
              unitAmount: amount,
              amount,
              sourceType: 'tax',
              sourceId: lineId,
              businessDate,
            },
          });
        }
        net += d.total;
        lines.push({
          id: lineId,
          data: {
            type: 'ROOM',
            departmentCode: 'ROOM',
            label: 'Nuitée',
            qty: '1',
            unitAmount: BigInt(d.total),
            amount: BigInt(d.total),
            taxAmount: nightTax,
            sourceType: 'room_night',
            sourceId: room.id,
            businessDate,
          },
        });
        lines.push(...taxLines);
        invoiceLines.push({
          lineId,
          description: 'Nuitée',
          nightDate: d.date,
          quantity: 1,
          unitAmount: d.total,
          net: d.total,
          taxRate: '0',
        });
      }
      const total = net + percentTax + fixedTax;
      const deposit = Math.floor((total * 30) / 100);
      const balance = isPast ? total - deposit : 0;

      const folioData = {
        ...base,
        kind: 'STAY' as const,
        reservationId: res.id,
        reservationRoomId: room.id,
        number: `FO-${year}-${pad(c.folio)}`,
        status: isPast ? ('CLOSED' as const) : ('OPEN' as const),
        currency: room.currency,
        balance: BigInt(total - deposit - balance),
        closedAt: isPast ? new Date(`${day(res.departure)}T11:00:00Z`) : null,
      };
      await admin.folio.upsert({
        where: { id: folioId },
        create: { id: folioId, ...folioData },
        update: folioData,
      });
      // Financial rows are append-only: written once, a re-run skips them.
      await admin.folioLine.createMany({
        data: lines.map(
          (l) =>
            ({
              id: l.id,
              ...base,
              folioId,
              currency: room.currency,
              taxAmount: 0n,
              ...l.data,
            }) as never,
        ),
        skipDuplicates: true,
      });

      // Payments: a deposit at arrival, the balance at check-out (past stay).
      const pays: {
        key: string;
        amount: number;
        method: 'MIXX' | 'CARD';
        at: string;
        deposit: boolean;
      }[] = [
        { key: 'deposit', amount: deposit, method: 'MIXX', at: day(res.arrival), deposit: true },
      ];
      if (balance > 0)
        pays.push({
          key: 'balance',
          amount: balance,
          method: 'CARD',
          at: day(res.departure),
          deposit: false,
        });
      const paymentRows: { method: string; label: string; amount: number }[] = [];
      for (const p of pays) {
        c.receipt += 1;
        const id = seedId(`portal-payment:${folioId}:${p.key}`);
        const data = {
          ...base,
          folioId,
          currency: room.currency,
          amount: BigInt(p.amount),
          method: p.method,
          reference: `${p.method === 'MIXX' ? 'MX' : 'CB'}-DEMO-${pad(c.receipt)}`,
          isDeposit: p.deposit,
          status: 'CONFIRMED' as const,
          paidAt: new Date(`${p.at}T10:00:00Z`),
          businessDate: new Date(`${p.at}T00:00:00Z`),
          receiptNumber: `REC-${year}-${pad(c.receipt)}`,
        };
        await admin.folioPayment.createMany({ data: [{ id, ...data }], skipDuplicates: true });
        paymentRows.push({
          method: p.method,
          label: p.method === 'MIXX' ? 'Mixx by Yas' : 'Carte bancaire',
          amount: p.amount,
        });
        payments += 1;
      }

      // Invoice: FINAL (paid) for a past stay, INTERIM for the nights so far of an in-house one.
      const invId = seedId(`portal-invoice:${folioId}`);
      const invData = {
        ...base,
        folioId,
        number: `FAC-${year}-${pad(c.invoice)}`,
        kind: isPast ? ('FINAL' as const) : ('INTERIM' as const),
        issueDate: new Date(`${isPast ? day(res.departure) : referenceDate}T00:00:00Z`),
        customerSnapshot: {
          type: 'guest',
          id: guest.id,
          name: `${guest.firstName} ${guest.lastName}`.trim(),
          email: guest.email,
          phone: guest.phone,
          address: null,
          taxId: null,
        },
        currency: room.currency,
        subtotal: BigInt(net),
        taxTotal: BigInt(percentTax + fixedTax),
        total: BigInt(total),
        totals: {
          lineIds: lines.map((l) => l.id),
          lines: invoiceLines,
          breakdown: { net, percentTax, fixedTax, total, rows: [...rows.values()], untaxedBase: 0 },
          payments: paymentRows,
          stay: {
            reservation: res.number,
            checkIn: day(res.arrival),
            checkOut: day(res.departure),
            nights: (room.dailyPrices as unknown[]).length,
            ...(isPast ? {} : { invoicedNights: nights.length }),
          },
          notes: [],
        },
        status: isPast ? ('PAID' as const) : ('PARTIALLY_PAID' as const),
      };
      await admin.invoice.createMany({ data: [{ id: invId, ...invData }], skipDuplicates: true });
      invoices += 1;
    }
  }

  // Sequences: the next real number is above every seeded one, never backwards.
  for (const [propertyId, c] of counters) {
    const scope = `${c.tenantId}:${propertyId}`;
    for (const [key, used] of [
      ['folio', c.folio],
      ['invoice', c.invoice],
      ['receipt', c.receipt],
    ] as const) {
      const nextValue = BigInt(used + 1);
      const existing = await admin.sequence.findFirst({ where: { scope, key, year } });
      if (!existing)
        await admin.sequence.create({
          data: {
            id: seedId(`sequence:${scope}:${key}:${year}`),
            tenantId: c.tenantId,
            scope,
            key,
            year,
            nextValue,
          },
        });
      else if (existing.nextValue < nextValue)
        await admin.sequence.update({ where: { id: existing.id }, data: { nextValue } });
    }
  }
  return { invoices, payments };
}
