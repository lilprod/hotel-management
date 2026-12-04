/**
 * Demo staff & HR data (L10): for every demo tenant whose plan includes `hr.shifts` (MEDIUM and
 * PREMIUM; not STANDARD), Togolese employees in the departments reception (HEB), housekeeping
 * (HK), restaurant (RES), maintenance (MAINT) and spa (SPA, where the three therapists of the spa
 * seed get their staff number), shift templates, a published week (the one of the reference date,
 * Mon 9 to Sun 15 Nov 2026) and a draft week for reception, a few clock entries of the days before
 * the reference date, leave types, three leaves, balances, tasks, and kiosk PINs.
 *
 * The kiosk PIN of every demo employee is `DEMO_PIN`: fictional, never reuse it.
 * Every name and number is fictional. Idempotent: deterministic ids, upserts and `skipDuplicates`.
 * Must run after the spa seed (it links the existing therapist employees).
 */
import type { AdminClient, Prisma } from '../src/index.js';
import { hash } from '@node-rs/argon2';
import { SEED_REFERENCE_DATE, seedId, silentLog, type Logger } from './common.js';
import { demoIds } from './demo-common.js';
import { JESS_SLUG } from './demo-jess.js';
import { LOME_SLUG } from './demo-lome.js';

export const DEMO_PIN = '4827';

interface TemplateSpec {
  key: string;
  dept: string;
  name: string;
  start: string;
  end: string;
  breakMinutes: number;
  color: string;
}

const TEMPLATES: TemplateSpec[] = [
  {
    key: 'heb-matin',
    dept: 'HEB',
    name: 'Matin',
    start: '06:00',
    end: '14:00',
    breakMinutes: 30,
    color: '#0f766e',
  },
  {
    key: 'heb-soir',
    dept: 'HEB',
    name: 'Soir',
    start: '14:00',
    end: '22:00',
    breakMinutes: 30,
    color: '#c2410c',
  },
  {
    key: 'heb-nuit',
    dept: 'HEB',
    name: 'Nuit',
    start: '22:00',
    end: '06:00',
    breakMinutes: 0,
    color: '#4338ca',
  },
  {
    key: 'hk-jour',
    dept: 'HK',
    name: 'Journée',
    start: '07:00',
    end: '15:00',
    breakMinutes: 45,
    color: '#0f766e',
  },
  {
    key: 'res-midi',
    dept: 'RES',
    name: 'Service midi',
    start: '10:00',
    end: '18:00',
    breakMinutes: 45,
    color: '#c2410c',
  },
  {
    key: 'res-soir',
    dept: 'RES',
    name: 'Service soir',
    start: '15:00',
    end: '23:00',
    breakMinutes: 45,
    color: '#4338ca',
  },
  {
    key: 'maint-jour',
    dept: 'MAINT',
    name: 'Journée',
    start: '08:00',
    end: '17:00',
    breakMinutes: 60,
    color: '#0f766e',
  },
  {
    key: 'spa-jour',
    dept: 'SPA',
    name: 'Journée spa',
    start: '09:00',
    end: '18:00',
    breakMinutes: 60,
    color: '#c2410c',
  },
];

interface EmployeeSpec {
  key: string;
  dept: string;
  firstName: string;
  lastName: string;
  position: string;
  template: string;
  phone: string;
  hired: string;
  skills?: string[];
  /** Existing employee of the spa seed. */
  spaKey?: string;
}

const EMPLOYEES: EmployeeSpec[] = [
  {
    key: 'heb1',
    dept: 'HEB',
    firstName: 'Kossi',
    lastName: 'Agbodjan',
    position: 'Chef de réception',
    template: 'heb-matin',
    phone: '+22890110001',
    hired: '2021-03-01',
    skills: ['fr', 'en', 'pms'],
  },
  {
    key: 'heb2',
    dept: 'HEB',
    firstName: 'Afi',
    lastName: 'Kpodar',
    position: 'Réceptionniste',
    template: 'heb-soir',
    phone: '+22890110002',
    hired: '2022-06-15',
    skills: ['fr', 'en'],
  },
  {
    key: 'heb3',
    dept: 'HEB',
    firstName: 'Yao',
    lastName: 'Lawson',
    position: 'Veilleur de nuit',
    template: 'heb-nuit',
    phone: '+22890110003',
    hired: '2020-09-01',
  },
  {
    key: 'hk1',
    dept: 'HK',
    firstName: 'Adjoa',
    lastName: 'Amegavi',
    position: 'Gouvernante',
    template: 'hk-jour',
    phone: '+22890110004',
    hired: '2019-11-04',
    skills: ['housekeeping', 'lingerie'],
  },
  {
    key: 'hk2',
    dept: 'HK',
    firstName: 'Essi',
    lastName: 'Tchalla',
    position: 'Femme de chambre',
    template: 'hk-jour',
    phone: '+22890110005',
    hired: '2023-02-13',
    skills: ['housekeeping'],
  },
  {
    key: 'hk3',
    dept: 'HK',
    firstName: 'Komla',
    lastName: 'Sewa',
    position: 'Valet de chambre',
    template: 'hk-jour',
    phone: '+22890110006',
    hired: '2023-08-21',
    skills: ['housekeeping'],
  },
  {
    key: 'res1',
    dept: 'RES',
    firstName: 'Koffi',
    lastName: 'Amouzou',
    position: 'Serveur',
    template: 'res-midi',
    phone: '+22890110007',
    hired: '2022-01-10',
    skills: ['service', 'fr', 'en'],
  },
  {
    key: 'res2',
    dept: 'RES',
    firstName: 'Abla',
    lastName: 'Johnson',
    position: 'Serveuse',
    template: 'res-soir',
    phone: '+22890110008',
    hired: '2022-10-03',
    skills: ['service', 'fr'],
  },
  {
    key: 'res3',
    dept: 'RES',
    firstName: 'Sena',
    lastName: 'Koudjo',
    position: 'Barman',
    template: 'res-soir',
    phone: '+22890110009',
    hired: '2021-05-17',
    skills: ['bar'],
  },
  {
    key: 'maint1',
    dept: 'MAINT',
    firstName: 'Edem',
    lastName: 'Gbadamassi',
    position: 'Technicien polyvalent',
    template: 'maint-jour',
    phone: '+22890110010',
    hired: '2018-04-02',
    skills: ['plomberie', 'electricite'],
  },
  {
    key: 'maint2',
    dept: 'MAINT',
    firstName: 'Selom',
    lastName: 'Atayi',
    position: 'Technicien froid et climatisation',
    template: 'maint-jour',
    phone: '+22890110011',
    hired: '2024-01-08',
    skills: ['climatisation'],
  },
  {
    key: 'spa1',
    dept: 'SPA',
    firstName: 'Akossiwa',
    lastName: 'Ahadji',
    position: 'Praticien(ne) spa',
    template: 'spa-jour',
    phone: '+22890110012',
    hired: '2022-03-07',
    spaKey: 't1',
  },
  {
    key: 'spa2',
    dept: 'SPA',
    firstName: 'Kafui',
    lastName: 'Mensah',
    position: 'Praticien(ne) spa',
    template: 'spa-jour',
    phone: '+22890110013',
    hired: '2022-09-12',
    spaKey: 't2',
  },
  {
    key: 'spa3',
    dept: 'SPA',
    firstName: 'Elom',
    lastName: 'Adjévi',
    position: 'Praticien(ne) spa',
    template: 'spa-jour',
    phone: '+22890110014',
    hired: '2023-04-24',
    spaKey: 't3',
  },
];

const LEAVE_TYPES = [
  {
    code: 'ANNUAL',
    fr: 'Congé annuel',
    en: 'Annual leave',
    paid: true,
    annualDays: 30,
    color: '#0f766e',
  },
  { code: 'SICK', fr: 'Maladie', en: 'Sick leave', paid: true, annualDays: null, color: '#dc2626' },
  {
    code: 'SPECIAL',
    fr: 'Événement familial',
    en: 'Family event',
    paid: true,
    annualDays: 10,
    color: '#4338ca',
  },
  {
    code: 'MATERNITY',
    fr: 'Maternité',
    en: 'Maternity leave',
    paid: true,
    annualDays: null,
    color: '#c2410c',
  },
  {
    code: 'UNPAID',
    fr: 'Sans solde',
    en: 'Unpaid leave',
    paid: false,
    annualDays: null,
    color: '#64748b',
  },
] as const;

const DAY = 86_400_000;
const ref = SEED_REFERENCE_DATE.getTime();
/** Monday of the week of the reference date (Thursday 2026-11-12). */
const WEEK = ref - 3 * DAY;
const dayOf = (offset: number) => new Date(WEEK + offset * DAY);
const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Local time = UTC (Africa/Lome). */
const instant = (day: Date, hhmm: string, plusDays = 0) =>
  new Date(`${iso(new Date(day.getTime() + plusDays * DAY))}T${hhmm}:00Z`);

const ids = {
  template: (slug: string, k: string) => seedId(`shift-template:${slug}:${k}`),
  employee: (slug: string, k: string) => seedId(`employee:${slug}:hr:${k}`),
  schedule: (slug: string, k: string, off: number) => seedId(`staff-schedule:${slug}:${k}:${off}`),
  entry: (slug: string, k: string, off: number) => seedId(`time-entry:${slug}:${k}:${off}`),
  leaveType: (slug: string, c: string) => seedId(`leave-type:${slug}:${c}`),
  leave: (slug: string, n: number) => seedId(`leave:${slug}:${n}`),
  balance: (slug: string, k: string, c: string) => seedId(`leave-balance:${slug}:${k}:${c}`),
  task: (slug: string, n: number) => seedId(`task:${slug}:${n}`),
};

async function features(admin: AdminClient, tenantId: string): Promise<Set<string>> {
  const sub = await admin.subscription.findFirst({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    select: { plan: { select: { planFeatures: { select: { featureKey: true } } } } },
  });
  return new Set(sub?.plan.planFeatures.map((f) => f.featureKey) ?? []);
}

async function seedHrTenant(admin: AdminClient, slug: string, pinHash: string) {
  const tenantId = demoIds.tenant(slug);
  const propertyId = demoIds.property(slug);
  const depts = new Map<string, string>();
  for (const d of await admin.department.findMany({ where: { tenantId, propertyId } }))
    depts.set(d.code, d.id);
  const prefix = slug === LOME_SLUG ? 'L' : slug === JESS_SLUG ? 'J' : 'D';

  // Leave types.
  for (const [i, t] of LEAVE_TYPES.entries()) {
    const id = ids.leaveType(slug, t.code);
    await admin.leaveType.upsert({
      where: { id },
      create: {
        id,
        tenantId,
        code: t.code,
        nameI18n: { fr: t.fr, en: t.en },
        paid: t.paid,
        annualDays: t.annualDays,
        color: t.color,
        sort: i,
      },
      update: { nameI18n: { fr: t.fr, en: t.en }, annualDays: t.annualDays, color: t.color },
    });
  }

  // Shift templates.
  for (const t of TEMPLATES) {
    const departmentId = depts.get(t.dept);
    if (!departmentId) continue;
    const id = ids.template(slug, t.key);
    const data = {
      departmentId,
      name: t.name,
      startTime: t.start,
      endTime: t.end,
      breakMinutes: t.breakMinutes,
      color: t.color,
    };
    await admin.shiftTemplate.upsert({
      where: { id },
      create: { id, tenantId, ...data },
      update: data,
    });
  }

  // Employees (the spa ones already exist: they only gain their HR identity).
  const owner = await admin.user.findFirst({
    where: { tenantId, email: `owner@${slug}.example.invalid` },
    select: { id: true },
  });
  const employeeIds = new Map<string, string>();
  for (const [i, e] of EMPLOYEES.entries()) {
    const departmentId = depts.get(e.dept);
    if (!departmentId) continue;
    const id = e.spaKey ? seedId(`employee:${slug}:spa:${e.spaKey}`) : ids.employee(slug, e.key);
    employeeIds.set(e.key, id);
    const data = {
      departmentId,
      firstName: e.firstName,
      lastName: e.lastName,
      position: e.position,
      hireDate: new Date(e.hired),
      contractType: 'CDI',
      phone: e.phone,
      skills: e.skills ?? [],
      matricule: `${prefix}-${String(i + 1).padStart(3, '0')}`,
      email: `${e.firstName}.${e.lastName}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .concat(`@${slug}.example.invalid`),
      emergencyContact: { name: 'Contact fictif', phone: '+22890000000', relation: 'Famille' },
    };
    // The PIN is only set on creation (a new hash would differ at every run).
    await admin.employee.upsert({
      where: { id },
      create: { id, tenantId, ...data, pinHash, pinSetAt: SEED_REFERENCE_DATE },
      update: data,
    });
    await admin.employee.updateMany({
      where: { id, pinHash: null },
      data: { pinHash, pinSetAt: SEED_REFERENCE_DATE },
    });
  }
  // The head of reception also is the demo owner's staff file when the owner user exists.
  if (owner) {
    const head = employeeIds.get('heb1');
    const linked = await admin.employee.findFirst({ where: { userId: owner.id } });
    if (head && !linked)
      await admin.employee.update({ where: { id: head }, data: { userId: owner.id } });
  }

  // Schedules: Monday to Saturday of the reference week (one rest day varying by employee).
  // Published; the week after is a draft for reception.
  const rows: Prisma.StaffScheduleCreateManyInput[] = [];
  for (const [i, e] of EMPLOYEES.entries()) {
    const employeeId = employeeIds.get(e.key);
    const tpl = TEMPLATES.find((t) => t.key === e.template)!;
    const departmentId = depts.get(e.dept);
    if (!employeeId || !departmentId) continue;
    const weeks = e.dept === 'HEB' ? [0, 7] : [0];
    for (const base of weeks) {
      for (let d = 0; d < 7; d++) {
        const rest = i % 2 === 0 ? 6 : 2; // Sunday, or Wednesday for odd rows
        if (d === rest) continue;
        const off = base + d;
        // Sick leave of the reception 2nd employee on Tue-Wed.
        if (e.key === 'heb2' && (off === 1 || off === 2)) continue;
        const day = dayOf(off);
        const overnight = tpl.end < tpl.start;
        rows.push({
          id: ids.schedule(slug, e.key, off),
          tenantId,
          employeeId,
          departmentId,
          shiftTemplateId: ids.template(slug, tpl.key),
          date: day,
          startAt: instant(day, tpl.start),
          endAt: instant(day, tpl.end, overnight ? 1 : 0),
          breakMinutes: tpl.breakMinutes,
          status: base === 0 ? 'PUBLISHED' : 'DRAFT',
          ...(base === 0 ? { publishedAt: SEED_REFERENCE_DATE } : {}),
        });
      }
    }
  }
  await admin.staffSchedule.createMany({ data: rows, skipDuplicates: true });

  // Clock entries of Mon-Wed (before the reference date): on time, late, overtime.
  const entries: Array<{
    id: string;
    tenantId: string;
    employeeId: string;
    scheduleId: string;
    clockInAt: Date;
    clockOutAt: Date;
    source: 'KIOSK' | 'WEB';
    workDate: Date;
    lateMinutes: number;
    earlyLeaveMinutes: number;
    workedMinutes: number;
    overtimeMinutes: number;
    anomaly: string | null;
  }> = [];
  for (const [i, e] of EMPLOYEES.entries()) {
    const employeeId = employeeIds.get(e.key);
    const tpl = TEMPLATES.find((t) => t.key === e.template)!;
    if (!employeeId || !depts.get(e.dept) || tpl.end < tpl.start) continue;
    for (let off = 0; off < 3; off++) {
      const rest = i % 2 === 0 ? 6 : 2;
      if (off === rest || (e.key === 'heb2' && (off === 1 || off === 2))) continue;
      const day = dayOf(off);
      const late = (i + off) % 5 === 0 ? 12 : 0;
      const extra = (i + off) % 4 === 0 ? 45 : 0;
      const start = new Date(instant(day, tpl.start).getTime() + (late ? late : -3) * 60_000);
      const end = new Date(instant(day, tpl.end).getTime() + extra * 60_000);
      const worked = Math.round((end.getTime() - start.getTime()) / 60_000) - tpl.breakMinutes;
      entries.push({
        id: ids.entry(slug, e.key, off),
        tenantId,
        employeeId,
        scheduleId: ids.schedule(slug, e.key, off),
        clockInAt: start,
        clockOutAt: end,
        source: i % 2 === 0 ? 'KIOSK' : 'WEB',
        workDate: day,
        lateMinutes: late,
        earlyLeaveMinutes: 0,
        workedMinutes: worked,
        overtimeMinutes: extra,
        anomaly: late ? 'LATE' : extra ? 'OVERTIME' : null,
      });
    }
  }
  await admin.timeEntry.createMany({ data: entries, skipDuplicates: true });

  // Leaves: sick (past, approved), annual (next week, approved), requested (restaurant).
  const emp = (k: string) => employeeIds.get(k);
  const leaves = [
    {
      n: 1,
      k: 'heb2',
      type: 'SICK',
      from: dayOf(1),
      to: dayOf(2),
      days: 2,
      status: 'APPROVED' as const,
      reason: 'Paludisme',
      note: 'Certificat médical reçu',
    },
    {
      n: 2,
      k: 'hk2',
      type: 'ANNUAL',
      from: dayOf(7),
      to: dayOf(11),
      days: 5,
      status: 'APPROVED' as const,
      reason: 'Voyage à Kara',
      note: null,
    },
    {
      n: 3,
      k: 'res3',
      type: 'ANNUAL',
      from: dayOf(14),
      to: dayOf(16),
      days: 3,
      status: 'REQUESTED' as const,
      reason: 'Mariage d’un cousin',
      note: null,
    },
  ];
  await admin.leave.createMany({
    data: leaves
      .filter((l) => emp(l.k))
      .map((l) => ({
        id: ids.leave(slug, l.n),
        tenantId,
        employeeId: emp(l.k)!,
        type: l.type,
        fromDate: l.from,
        toDate: l.to,
        days: l.days,
        status: l.status,
        reason: l.reason,
        ...(l.status === 'APPROVED'
          ? {
              decidedAt: SEED_REFERENCE_DATE,
              decisionNote: l.note,
              ...(owner ? { approvedBy: owner.id } : {}),
            }
          : {}),
      })),
    skipDuplicates: true,
  });
  await admin.leaveBalance.createMany({
    data: EMPLOYEES.filter((e) => emp(e.key)).map((e) => ({
      id: ids.balance(slug, e.key, 'ANNUAL'),
      tenantId,
      employeeId: emp(e.key)!,
      typeCode: 'ANNUAL',
      year: 2026,
      allowanceDays: 30,
    })),
    skipDuplicates: true,
  });

  // Tasks.
  const tasks = [
    {
      n: 1,
      title: 'Contrôler les extincteurs des étages',
      dept: 'MAINT',
      priority: 'HIGH' as const,
      status: 'TODO' as const,
      due: 2,
      assign: false,
    },
    {
      n: 2,
      title: 'Réparer la climatisation de la chambre 203',
      dept: 'MAINT',
      priority: 'URGENT' as const,
      status: 'IN_PROGRESS' as const,
      due: 0,
      assign: false,
    },
    {
      n: 3,
      title: 'Inventaire du linge de lit',
      dept: 'HK',
      priority: 'NORMAL' as const,
      status: 'TODO' as const,
      due: 3,
      assign: false,
    },
    {
      n: 4,
      title: 'Préparer la salle pour le séminaire de vendredi',
      dept: 'RES',
      priority: 'HIGH' as const,
      status: 'TODO' as const,
      due: 1,
      assign: false,
    },
    {
      n: 5,
      title: 'Valider le planning de la semaine prochaine',
      dept: 'HEB',
      priority: 'NORMAL' as const,
      status: 'TODO' as const,
      due: 2,
      assign: true,
    },
    {
      n: 6,
      title: 'Mettre à jour la fiche d’accueil FR/EN',
      dept: 'HEB',
      priority: 'LOW' as const,
      status: 'DONE' as const,
      due: -2,
      assign: true,
    },
  ];
  await admin.task.createMany({
    data: tasks
      .filter((t) => depts.get(t.dept) && (!t.assign || owner))
      .map((t) => ({
        id: ids.task(slug, t.n),
        tenantId,
        propertyId,
        departmentId: depts.get(t.dept)!,
        assignedToId: t.assign ? owner!.id : null,
        title: t.title,
        dueAt: instant(dayOf(3), '17:00', t.due),
        priority: t.priority,
        status: t.status,
        ...(t.status === 'DONE'
          ? {
              startedAt: dayOf(1),
              completedAt: dayOf(2),
              ...(owner ? { completedBy: owner.id } : {}),
            }
          : {}),
        ...(t.status === 'IN_PROGRESS' ? { startedAt: SEED_REFERENCE_DATE } : {}),
        ...(owner ? { createdBy: owner.id } : {}),
      })),
    skipDuplicates: true,
  });
}

/** Seeds the staff module on the demo tenants whose plan includes `hr.shifts`. */
export async function seedDemoHr(admin: AdminClient, options: { log?: Logger } = {}) {
  const log = options.log ?? silentLog;
  const pinHash = await hash(DEMO_PIN, { memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  const seeded: string[] = [];
  for (const slug of [LOME_SLUG, JESS_SLUG]) {
    const tenantId = demoIds.tenant(slug);
    if (!(await features(admin, tenantId)).has('hr.shifts')) continue;
    await seedHrTenant(admin, slug, pinHash);
    seeded.push(slug);
    log(`staff & HR demo data ready for ${slug}`);
  }
  return { tenants: seeded };
}
