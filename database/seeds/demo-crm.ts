/**
 * Demo CRM data (L9): preferences, journal entries, consents, two companies per tenant, a VIP, a
 * blacklisted guest (Lomé) and one detectable duplicate per tenant (same e-mail and phone as
 * guest 1, name spelled differently). Idempotent: deterministic ids, upserts, and
 * `skipDuplicates` for the immutable consent history.
 */
import type { AdminClient } from '../src/index.js';
import { seedId, silentLog, type Logger } from './common.js';
import { JESS_SLUG } from './demo-jess.js';
import { KPALIME_SLUG } from './demo-kpalime.js';
import { LOME_SLUG } from './demo-lome.js';

const guestId = (slug: string, n: number) => seedId(`guest:${slug}:${n}`);
export const duplicateGuestId = (slug: string) => seedId(`guest:${slug}:duplicate`);

interface CompanySpec {
  key: string;
  name: string;
  taxId: string;
  address: string;
  contact: { name: string; position: string; email: string; phone: string };
  creditLimit: bigint;
  conditions: string;
  paymentTermsDays: number;
}

/** Fictional companies (invented names, NIF-looking numbers, reserved e-mail domain). */
const COMPANIES: Record<string, CompanySpec[]> = {
  [LOME_SLUG]: [
    {
      key: 'togo-telecom-demo',
      name: 'Société Togolaise de Négoce (démo)',
      taxId: '1000000001',
      address: 'Boulevard du 13 Janvier, Lomé',
      contact: {
        name: 'M. Agbodjan',
        position: 'Responsable achats',
        email: 'achats@negoce.example.invalid',
        phone: '+22890000101',
      },
      creditLimit: 5_000_000n,
      conditions: 'Paiement à 30 jours fin de mois, petit-déjeuner inclus.',
      paymentTermsDays: 30,
    },
    {
      key: 'btp-lome-demo',
      name: 'Entreprise de BTP du Golfe (démo)',
      taxId: '1000000002',
      address: 'Zone portuaire, Lomé',
      contact: {
        name: 'Mme Kpogo',
        position: 'Assistante de direction',
        email: 'direction@btp.example.invalid',
        phone: '+22890000102',
      },
      creditLimit: 2_000_000n,
      conditions: 'Tarif négocié, paiement à 15 jours.',
      paymentTermsDays: 15,
    },
  ],
  [KPALIME_SLUG]: [
    {
      key: 'cacao-plateaux-demo',
      name: 'Coopérative Cacao des Plateaux (démo)',
      taxId: '1000000003',
      address: 'Route de Badou, Kpalimé',
      contact: {
        name: 'M. Amegah',
        position: 'Gérant',
        email: 'contact@cacao.example.invalid',
        phone: '+22891000103',
      },
      creditLimit: 1_000_000n,
      conditions: 'Séjours des acheteurs en saison de récolte, paiement à 30 jours.',
      paymentTermsDays: 30,
    },
    {
      key: 'ong-sante-demo',
      name: 'ONG Santé des Collines (démo)',
      taxId: '1000000004',
      address: 'Centre-ville, Kpalimé',
      contact: {
        name: 'Dr Mensah',
        position: 'Coordinateur',
        email: 'coordination@ong.example.invalid',
        phone: '+22891000104',
      },
      creditLimit: 800_000n,
      conditions: 'Facturation mensuelle groupée.',
      paymentTermsDays: 30,
    },
  ],
  [JESS_SLUG]: [
    {
      key: 'transport-nord-demo',
      name: 'Transports du Nord (démo)',
      taxId: '1000000005',
      address: 'Avenue de la Gare, Atakpamé',
      contact: {
        name: 'M. Tchalim',
        position: 'Directeur commercial',
        email: 'commercial@transport.example.invalid',
        phone: '+22892000105',
      },
      creditLimit: 3_000_000n,
      conditions: 'Chauffeurs en déplacement : chambre simple, repas du soir inclus.',
      paymentTermsDays: 45,
    },
    {
      key: 'agro-savanes-demo',
      name: 'Agro-Savanes SARL (démo)',
      taxId: '1000000006',
      address: 'Route de Sokodé, Atakpamé',
      contact: {
        name: 'Mme Bodjona',
        position: 'Comptable',
        email: 'compta@agro.example.invalid',
        phone: '+22892000106',
      },
      creditLimit: 1_500_000n,
      conditions: 'Paiement à réception de facture.',
      paymentTermsDays: 0,
    },
  ],
};

async function seedCrmTenant(admin: AdminClient, slug: string, log: Logger): Promise<void> {
  const tenant = await admin.tenant.findUnique({ where: { id: seedId(`tenant:${slug}`) } });
  if (!tenant) return;
  const tenantId = tenant.id;
  const at = (days: number) => new Date(Date.UTC(2026, 10, 12 - days, 9, 30));

  // Preferences (pillow, diet, allergies, floor, bed).
  const prefs: [number, string, unknown][] = [
    [1, 'pillow', 'ferme'],
    [1, 'floor', 'haut'],
    [2, 'diet', 'sans porc'],
    [3, 'allergies', ['arachides', 'fruits de mer']],
    [3, 'bed', 'lits jumeaux'],
    [4, 'pillow', 'mou'],
    [5, 'allergies', 'gluten'],
  ];
  for (const [n, key, value] of prefs) {
    const guest = guestId(slug, n);
    await admin.guestPreference.upsert({
      where: { guestId_key: { guestId: guest, key } },
      create: {
        id: seedId(`pref:${slug}:${n}:${key}`),
        tenantId,
        guestId: guest,
        key,
        value: value as never,
      },
      update: { value: value as never },
    });
  }

  // VIP and (Lomé only) a blacklisted guest, to exercise the filters and the alerts.
  await admin.guest.update({
    where: { id: guestId(slug, 2) },
    data: { vip: true, tags: ['demo', 'vip'] },
  });
  if (slug === LOME_SLUG)
    await admin.guest.update({
      where: { id: guestId(slug, 10) },
      data: {
        isBlacklisted: true,
        blacklistReason: 'Départ sans régler la note (cas de démonstration)',
        blacklistedAt: at(30),
        tags: ['demo', 'liste-noire'],
      },
    });

  // Communication journal.
  const comms = [
    {
      n: 1,
      key: 'note',
      kind: 'NOTE',
      channel: 'NOTE',
      direction: 'OUTBOUND',
      subject: 'Préférences',
      body: 'Souhaite une chambre calme, étage élevé.',
      days: 20,
    },
    {
      n: 1,
      key: 'call',
      kind: 'CALL',
      channel: 'PHONE',
      direction: 'INBOUND',
      subject: 'Modification de dates',
      body: 'A appelé pour décaler son arrivée d’une nuit.',
      days: 8,
    },
    {
      n: 3,
      key: 'request',
      kind: 'SPECIAL_REQUEST',
      channel: 'NOTE',
      direction: 'INBOUND',
      subject: 'Allergies',
      body: 'Allergie aux arachides : prévenir le restaurant.',
      days: 5,
    },
    {
      n: 2,
      key: 'mail',
      kind: 'MESSAGE',
      channel: 'EMAIL',
      direction: 'OUTBOUND',
      subject: 'Confirmation de votre réservation',
      body: 'Bonjour, votre réservation est confirmée.',
      days: 3,
    },
  ] as const;
  for (const c of comms) {
    const id = seedId(`communication:${slug}:${c.n}:${c.key}`);
    const data = {
      kind: c.kind,
      channel: c.channel,
      direction: c.direction,
      subject: c.subject,
      body: c.body,
      sentAt: at(c.days),
      ...(c.kind === 'MESSAGE' ? { templateCode: 'booking_confirmation' } : {}),
    };
    await admin.communication.upsert({
      where: { id },
      create: { id, tenantId, guestId: guestId(slug, c.n), ...data },
      update: data,
    });
  }

  // Consent history (append-only: skipDuplicates never updates a row).
  await admin.consent.createMany({
    skipDuplicates: true,
    data: [
      {
        n: 1,
        key: 'marketing-in',
        purpose: 'MARKETING',
        granted: true,
        source: 'front_desk',
        days: 40,
      },
      {
        n: 2,
        key: 'marketing-in',
        purpose: 'MARKETING',
        granted: true,
        source: 'portal',
        days: 25,
      },
      {
        n: 2,
        key: 'marketing-out',
        purpose: 'MARKETING',
        granted: false,
        source: 'portal',
        days: 6,
      },
      {
        n: 3,
        key: 'profiling-in',
        purpose: 'PROFILING',
        granted: true,
        source: 'paper_form',
        days: 15,
      },
    ].map((c) => ({
      id: seedId(`consent:${slug}:${c.n}:${c.key}`),
      tenantId,
      guestId: guestId(slug, c.n),
      purpose: c.purpose as 'MARKETING' | 'PROFILING',
      granted: c.granted,
      source: c.source,
      at: at(c.days),
    })),
  });

  // A detectable duplicate: same e-mail and phone as guest 1, name misspelled.
  const original = await admin.guest.findUniqueOrThrow({ where: { id: guestId(slug, 1) } });
  const dupId = duplicateGuestId(slug);
  const dupData = {
    firstName: original.firstName,
    lastName: `${original.lastName}e`,
    phone: original.phone,
    email: original.email,
    nationality: 'TG',
    tags: ['demo', 'doublon'],
  };
  await admin.guest.upsert({
    where: { id: dupId },
    create: { id: dupId, tenantId, ...dupData },
    update: dupData,
  });

  // Companies with their conditions (linked to the BAR plan; the negotiated plan is a setting of the company).
  const barPlan = await admin.ratePlan.findUnique({
    where: { id: seedId(`rate-plan:${slug}:BAR`) },
  });
  for (const [i, c] of (COMPANIES[slug] ?? []).entries()) {
    const id = seedId(`company:${slug}:${c.key}`);
    const data = {
      name: c.name,
      taxId: c.taxId,
      address: c.address,
      contact: c.contact,
      creditLimit: c.creditLimit,
      conditions: c.conditions,
      paymentTermsDays: c.paymentTermsDays,
      ratePlanId: i === 0 && barPlan ? barPlan.id : null,
    };
    await admin.company.upsert({ where: { id }, create: { id, tenantId, ...data }, update: data });
  }
  log(
    `${slug}: CRM demo data (7 preferences, 4 journal entries, 4 consents, 1 duplicate, 2 companies)`,
  );
}

export async function seedDemoCrm(admin: AdminClient, options: { log?: Logger } = {}) {
  const log = options.log ?? silentLog;
  for (const slug of [LOME_SLUG, KPALIME_SLUG, JESS_SLUG]) await seedCrmTenant(admin, slug, log);
}
