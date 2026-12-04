/**
 * Demo spa & activities data (L13): for every demo tenant whose plan includes `spa` (MEDIUM and
 * PREMIUM; not STANDARD), three Togolese treatments (shea-butter massage, hammam, facial), three
 * therapists with weekly hours, two treatment rooms (the Lomé ones already exist), a few
 * appointments around the reference date and the « Escapade bien-être » package (2 nights + 1
 * massage). Where the plan includes `activities`: hike to the Womé waterfall (Kpalimé region),
 * visit of the Akodésséwa market and a pirogue trip on lac Togo, each with three slots.
 *
 * Every name and number is fictional. Idempotent: deterministic ids, upserts on the catalogue,
 * `skipDuplicates` for the hours and the appointments (immutable once finished).
 */
import type { AdminClient } from '../src/index.js';
import { SEED_CURRENCY, seedId, seedToday, silentLog, type Logger } from './common.js';
import { demoIds } from './demo-common.js';
import { JESS_SLUG } from './demo-jess.js';
import { KPALIME_SLUG } from './demo-kpalime.js';
import { LOME_SLUG } from './demo-lome.js';

const SERVICES = [
  {
    key: 'karite',
    fr: 'Massage au beurre de karité 60 min',
    en: 'Shea butter massage 60 min',
    category: 'MASSAGE',
    durationMin: 60,
    prepMin: 10,
    bufferMin: 15,
    price: 25_000,
    allergens: ['karite'],
    contraindications: ['Grossesse (1er trimestre)'],
    gender: 'F',
    room: 'MASSAGE',
  },
  {
    key: 'hammam',
    fr: 'Hammam et gommage au savon noir 45 min',
    en: 'Hammam and black soap scrub 45 min',
    category: 'RITUAL',
    durationMin: 45,
    prepMin: 15,
    bufferMin: 15,
    price: 18_000,
    allergens: [],
    contraindications: ['Hypertension', 'Problèmes cardiaques'],
    gender: null,
    room: 'HAMMAM',
  },
  {
    key: 'visage',
    fr: 'Soin visage à l’argile et au moringa 45 min',
    en: 'Clay and moringa facial 45 min',
    category: 'FACIAL',
    durationMin: 45,
    prepMin: 5,
    bufferMin: 10,
    price: 20_000,
    allergens: [],
    contraindications: [],
    gender: null,
    room: 'FACIAL',
  },
] as const;

const THERAPISTS = [
  {
    key: 't1',
    firstName: 'Akossiwa',
    lastName: 'Ahadji',
    gender: 'F',
    color: '#c2410c',
    skills: ['MASSAGE', 'FACIAL'],
  },
  {
    key: 't2',
    firstName: 'Kafui',
    lastName: 'Mensah',
    gender: 'F',
    color: '#0f766e',
    skills: ['MASSAGE', 'RITUAL'],
  },
  {
    key: 't3',
    firstName: 'Elom',
    lastName: 'Adjévi',
    gender: 'M',
    color: '#4338ca',
    skills: ['MASSAGE', 'RITUAL'],
  },
] as const;

/** Rooms of the tenants without any (Lomé already has Baobab and Lagune). */
const ROOMS = [
  { key: 'baobab', name: 'Cabine Baobab (fictive)', capabilities: ['MASSAGE', 'FACIAL'] },
  { key: 'lagune', name: 'Cabine Lagune (fictive)', capabilities: ['MASSAGE', 'FACIAL', 'HAMMAM'] },
];

const ACTIVITIES = [
  {
    key: 'wome',
    fr: 'Randonnée à la cascade de Womé (région de Kpalimé)',
    en: 'Hike to the Womé waterfall (Kpalimé area)',
    category: 'EXCURSION',
    pricePerPerson: 20_000,
    capacity: 12,
    durationMin: 480,
    meetingPoint: 'Réception, départ en minibus',
    minAge: 10,
    hour: 7,
  },
  {
    key: 'akodessewa',
    fr: 'Visite du marché d’Akodésséwa',
    en: 'Visit of the Akodésséwa market',
    category: 'CULTURE',
    pricePerPerson: 8_000,
    capacity: 10,
    durationMin: 150,
    meetingPoint: 'Réception',
    minAge: null,
    hour: 9,
  },
  {
    key: 'lac-togo',
    fr: 'Balade en pirogue sur le lac Togo (Togoville)',
    en: 'Pirogue trip on lac Togo (Togoville)',
    category: 'EXCURSION',
    pricePerPerson: 15_000,
    capacity: 8,
    durationMin: 240,
    meetingPoint: 'Embarcadère d’Agbodrafo',
    minAge: 6,
    hour: 14,
  },
] as const;

const ids = {
  service: (slug: string, k: string) => seedId(`spa-service:${slug}:${k}`),
  employee: (slug: string, k: string) => seedId(`employee:${slug}:spa:${k}`),
  therapist: (slug: string, k: string) => seedId(`therapist:${slug}:${k}`),
  hour: (slug: string, k: string, wd: number) => seedId(`therapist-hour:${slug}:${k}:${wd}`),
  room: (slug: string, k: string) => seedId(`treatment-room:${slug}:${k}`),
  appointment: (slug: string, n: number) => seedId(`appointment:${slug}:${n}`),
  pkg: (slug: string) => seedId(`package:${slug}:escapade`),
  component: (slug: string, k: string) => seedId(`package-component:${slug}:escapade:${k}`),
  activity: (slug: string, k: string) => seedId(`activity:${slug}:${k}`),
  slot: (slug: string, k: string, n: number) => seedId(`activity-slot:${slug}:${k}:${n}`),
};

async function features(admin: AdminClient, tenantId: string): Promise<Set<string>> {
  const sub = await admin.subscription.findFirst({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    select: { plan: { select: { planFeatures: { select: { featureKey: true } } } } },
  });
  return new Set(sub?.plan.planFeatures.map((f) => f.featureKey) ?? []);
}

const DAY = 86_400_000;
/** Instant `days` after today (seed execution day) at `hh:mm` UTC (Africa/Lome is UTC+0). */
const at = (days: number, hh: number, mm = 0) =>
  new Date(seedToday().getTime() + days * DAY + (hh * 60 + mm) * 60_000);

async function seedSpaTenant(admin: AdminClient, slug: string) {
  const tenantId = demoIds.tenant(slug);
  const propertyId = demoIds.property(slug);
  const taxId = demoIds.tax(slug, 'TVA18');
  const deptId = demoIds.department(slug, 'SPA');
  await admin.department.upsert({
    where: { tenantId_propertyId_code: { tenantId, propertyId, code: 'SPA' } },
    create: { id: deptId, tenantId, propertyId, code: 'SPA', name: 'Spa' },
    update: {},
  });
  const dept = await admin.department.findFirstOrThrow({
    where: { tenantId, propertyId, code: 'SPA' },
  });

  for (const [i, s] of SERVICES.entries()) {
    const id = ids.service(slug, s.key);
    const data = {
      taxId,
      nameI18n: { fr: s.fr, en: s.en },
      category: s.category,
      durationMin: s.durationMin,
      prepMin: s.prepMin,
      bufferMin: s.bufferMin,
      currency: SEED_CURRENCY,
      price: BigInt(s.price),
      roomTypeRequired: s.room,
      preferredTherapistGender: s.gender,
      allergens: [...s.allergens],
      contraindications: [...s.contraindications],
      departmentCode: 'SPA',
      sort: i,
      isActive: true,
    };
    await admin.spaService.upsert({
      where: { id },
      create: { id, tenantId, propertyId, ...data },
      update: data,
    });
  }

  if (slug !== LOME_SLUG)
    for (const [i, r] of ROOMS.entries()) {
      const id = ids.room(slug, r.key);
      await admin.treatmentRoom.upsert({
        where: { id },
        create: { id, tenantId, propertyId, name: r.name, capabilities: r.capabilities, sort: i },
        update: { name: r.name, capabilities: r.capabilities, sort: i },
      });
    }

  for (const t of THERAPISTS) {
    const employeeId = ids.employee(slug, t.key);
    await admin.employee.upsert({
      where: { id: employeeId },
      create: {
        id: employeeId,
        tenantId,
        departmentId: dept.id,
        firstName: t.firstName,
        lastName: t.lastName,
        position: 'Praticien(ne) spa',
        skills: [...t.skills],
      },
      update: { firstName: t.firstName, lastName: t.lastName, skills: [...t.skills] },
    });
    const id = ids.therapist(slug, t.key);
    await admin.therapist.upsert({
      where: { id },
      create: {
        id,
        tenantId,
        employeeId,
        propertyId,
        gender: t.gender,
        color: t.color,
        skills: [...t.skills],
      },
      update: { gender: t.gender, color: t.color, skills: [...t.skills] },
    });
    // Monday to Saturday 09:00-19:00 (the third therapist rests on Wednesday).
    await admin.therapistHour.createMany({
      data: [1, 2, 3, 4, 5, 6]
        .filter((wd) => !(t.key === 't3' && wd === 3))
        .map((weekday) => ({
          id: ids.hour(slug, t.key, weekday),
          tenantId,
          therapistId: id,
          weekday,
          startMin: 9 * 60,
          endMin: 19 * 60,
        })),
      skipDuplicates: true,
    });
  }

  // A few appointments relative to today: one done yesterday, two today, one tomorrow.
  const room1 =
    slug === LOME_SLUG ? seedId(`treatment-room:${slug}:baobab`) : ids.room(slug, 'baobab');
  const room2 =
    slug === LOME_SLUG ? seedId(`treatment-room:${slug}:lagune`) : ids.room(slug, 'lagune');
  const service = (k: (typeof SERVICES)[number]['key']) => SERVICES.find((s) => s.key === k)!;
  const plan = [
    { n: 1, svc: 'karite', t: 't1', room: room1, start: at(-1, 10), status: 'COMPLETED', guest: 1 },
    { n: 2, svc: 'hammam', t: 't2', room: room2, start: at(0, 11), status: 'CONFIRMED', guest: 2 },
    { n: 3, svc: 'visage', t: 't1', room: room1, start: at(0, 15), status: 'BOOKED', guest: 3 },
    { n: 4, svc: 'karite', t: 't3', room: room1, start: at(1, 11), status: 'BOOKED', guest: 4 },
  ] as const;
  await admin.appointment.createMany({
    data: plan.map((p) => {
      const s = service(p.svc);
      return {
        id: ids.appointment(slug, p.n),
        tenantId,
        propertyId,
        guestId: seedId(`guest:${slug}:${p.guest}`),
        spaServiceId: ids.service(slug, p.svc),
        therapistId: ids.therapist(slug, p.t),
        treatmentRoomId: p.room,
        startAt: p.start,
        endAt: new Date(p.start.getTime() + s.durationMin * 60_000),
        prepMin: s.prepMin,
        bufferMin: s.bufferMin,
        status: p.status,
        currency: SEED_CURRENCY,
        price: BigInt(s.price),
        preferences: p.svc === 'karite' ? { gender: 'F', pressure: 'MEDIUM' } : {},
        ...(p.status === 'COMPLETED'
          ? {
              startedAt: p.start,
              completedAt: new Date(p.start.getTime() + s.durationMin * 60_000),
              businessDate: new Date(seedToday().getTime() - DAY),
            }
          : {}),
      };
    }),
    skipDuplicates: true,
  });
  // Re-seeding on a later day moves the appointments still to come (a finished one is immutable).
  for (const p of plan.filter((x) => x.status !== 'COMPLETED')) {
    const s = service(p.svc);
    await admin.appointment.updateMany({
      where: { id: ids.appointment(slug, p.n), status: { in: ['BOOKED', 'CONFIRMED'] } },
      data: { startAt: p.start, endAt: new Date(p.start.getTime() + s.durationMin * 60_000) },
    });
  }

  // Package « Escapade bien-être »: 2 nights (STD) + 1 shea-butter massage.
  const pkgId = ids.pkg(slug);
  const pkgData = {
    roomTypeId: demoIds.roomType(slug, 'STD'),
    ratePlanId: demoIds.ratePlan(slug),
    code: 'ESCAPADE',
    nameI18n: { fr: 'Escapade bien-être', en: 'Wellness getaway' },
    descriptionI18n: {
      fr: 'Deux nuits en chambre standard et un massage au beurre de karité de 60 minutes.',
      en: 'Two nights in a standard room and a 60-minute shea butter massage.',
    },
    currency: SEED_CURRENCY,
    price: 95_000n,
    isActive: true,
  };
  await admin.package.upsert({
    where: { id: pkgId },
    create: { id: pkgId, tenantId, propertyId, ...pkgData },
    update: pkgData,
  });
  const components = [
    {
      key: 'nights',
      type: 'ROOM_NIGHT' as const,
      refId: demoIds.roomType(slug, 'STD'),
      qty: 2,
      share: '0.7500',
      label: '2 nuits',
    },
    {
      key: 'massage',
      type: 'SPA' as const,
      refId: ids.service(slug, 'karite'),
      qty: 1,
      share: '0.2500',
      label: 'Massage au karité',
    },
  ];
  for (const c of components) {
    const id = ids.component(slug, c.key);
    const data = {
      type: c.type,
      refId: c.refId,
      qty: c.qty,
      revenueShare: c.share,
      label: c.label,
    };
    await admin.packageComponent.upsert({
      where: { id },
      create: { id, tenantId, packageId: pkgId, ...data },
      update: data,
    });
  }
  return { services: SERVICES.length, therapists: THERAPISTS.length, appointments: plan.length };
}

async function seedActivitiesTenant(admin: AdminClient, slug: string) {
  const tenantId = demoIds.tenant(slug);
  const propertyId = demoIds.property(slug);
  let slots = 0;
  for (const a of ACTIVITIES) {
    const id = ids.activity(slug, a.key);
    const data = {
      nameI18n: { fr: a.fr, en: a.en },
      category: a.category,
      currency: SEED_CURRENCY,
      pricePerPerson: BigInt(a.pricePerPerson),
      capacity: a.capacity,
      durationMin: a.durationMin,
      taxId: demoIds.tax(slug, 'TVA18'),
      meetingPoint: a.meetingPoint,
      minAge: a.minAge,
      isActive: true,
    };
    await admin.activity.upsert({
      where: { id },
      create: { id, tenantId, propertyId, ...data },
      update: data,
    });
    for (const n of [1, 2, 3]) {
      const startAt = at(n * 2 - 2, a.hour); // today, +2, +4 days
      const endAt = new Date(startAt.getTime() + a.durationMin * 60_000);
      const sid = ids.slot(slug, a.key, n);
      await admin.activitySlot.upsert({
        where: { id: sid },
        create: {
          id: sid,
          tenantId,
          activityId: id,
          startAt,
          endAt,
          capacity: a.capacity,
          booked: 0,
        },
        update: { startAt, endAt, capacity: a.capacity },
      });
      slots += 1;
    }
  }
  return { activities: ACTIVITIES.length, slots };
}

export async function seedDemoSpa(
  admin: AdminClient,
  options: { log?: Logger } = {},
): Promise<{
  tenants: string[];
  services: number;
  therapists: number;
  appointments: number;
  activities: number;
  slots: number;
}> {
  const log = options.log ?? silentLog;
  const out = {
    tenants: [] as string[],
    services: 0,
    therapists: 0,
    appointments: 0,
    activities: 0,
    slots: 0,
  };
  for (const slug of [LOME_SLUG, JESS_SLUG, KPALIME_SLUG]) {
    const f = await features(admin, demoIds.tenant(slug));
    if (!f.has('spa') && !f.has('activities')) continue;
    out.tenants.push(slug);
    if (f.has('spa')) {
      const r = await seedSpaTenant(admin, slug);
      out.services += r.services;
      out.therapists += r.therapists;
      out.appointments += r.appointments;
    }
    if (f.has('activities')) {
      const r = await seedActivitiesTenant(admin, slug);
      out.activities += r.activities;
      out.slots += r.slots;
    }
  }
  log(
    `spa: ${out.tenants.join(', ') || 'none'}: ${out.services} treatments, ${out.therapists} therapists, ${out.appointments} appointments, 1 package each, ${out.activities} activities with ${out.slots} slots`,
  );
  return out;
}
