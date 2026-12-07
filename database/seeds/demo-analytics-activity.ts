import type { AdminClient, Prisma } from '../src/index.js';
import { seedId, SEED_CURRENCY } from './common.js';
import { DAY, simulate, type Profile } from './demo-analytics-model.js';

/**
 * Operational activity of the last 30 days of the demo hotels (L16, FIX-7), so that the staff
 * performance and the department indicators have something to show on a rolling window:
 * clocked shifts (some late, a few missed), tasks done (mostly on time), settled restaurant orders
 * by waiter, performed spa treatments by practitioner, attended activities, cleaned rooms and
 * resolved maintenance requests. Everything is derived from the day (no random), relative to the
 * business date, written with deterministic ids and inserted only where missing.
 */

const WINDOW = 30;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const at = (date: string, hh: number, mm = 0) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + (hh * 60 + mm) * 60_000);
const hash = (key: string) => {
  let h = 7;
  for (const c of key) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0;
  return h;
};
const chunk = <T>(rows: T[], size = 500) =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.|\.$/g, '');

export interface ActivitySummary {
  users: number;
  shifts: number;
  entries: number;
  tasks: number;
  orders: number;
  appointments: number;
  activityBookings: number;
  hkTasks: number;
  maintenance: number;
}

export async function seedActivity(
  admin: AdminClient,
  profile: Profile,
  today: Date,
): Promise<ActivitySummary> {
  const slug = profile.slug;
  const tenantId = seedId(`tenant:${slug}`);
  const propertyId = seedId(`property:${slug}`);
  const out: ActivitySummary = {
    users: 0,
    shifts: 0,
    entries: 0,
    tasks: 0,
    orders: 0,
    appointments: 0,
    activityBookings: 0,
    hkTasks: 0,
    maintenance: 0,
  };
  const dates = Array.from({ length: WINDOW }, (_, i) => iso(new Date(today.getTime() - (WINDOW - i) * DAY)));

  // Staff accounts: the employees get a user (no password: they do not sign in) so that their
  // tasks, orders and cleaning rounds are attributed to a person.
  const departments = await admin.department.findMany({
    where: { tenantId, propertyId },
    select: { id: true, code: true },
  });
  const codeOf = new Map(departments.map((d) => [d.id, d.code]));
  const employees = await admin.employee.findMany({
    where: { tenantId, deletedAt: null },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  });
  const userOf = new Map<string, string>();
  for (const e of employees) {
    if (e.userId) {
      userOf.set(e.id, e.userId);
      continue;
    }
    const id = seedId(`user:${slug}:staff:${e.id}`);
    const email = `${fold(`${e.firstName}.${e.lastName}`)}@${slug}.example.invalid`;
    await admin.user.upsert({
      where: { id },
      create: { id, tenantId, email, name: `${e.firstName} ${e.lastName}`, status: 'ACTIVE' },
      update: {},
    });
    await admin.employee.update({ where: { id: e.id }, data: { userId: id } });
    userOf.set(e.id, id);
    out.users += 1;
  }
  const inDept = (code: string) =>
    employees.filter((e) => e.departmentId && codeOf.get(e.departmentId) === code);
  const usersOf = (code: string) => inDept(code).flatMap((e) => (userOf.get(e.id) ? [userOf.get(e.id)!] : []));

  // ── Shifts and clock entries ───────────────────────────────────────────────────────────────
  const first = new Date(`${dates[0]}T00:00:00Z`);
  const last = new Date(`${dates[dates.length - 1]}T00:00:00Z`);
  const existing = await admin.staffSchedule.findMany({
    where: { tenantId, date: { gte: first, lte: last } },
    include: { timeEntries: { select: { id: true } } },
  });
  const byKey = new Map(existing.map((s) => [`${s.employeeId}|${iso(s.date)}`, s]));
  // No shift on an approved leave.
  const leaves = await admin.leave.findMany({
    where: { tenantId, status: 'APPROVED', fromDate: { lte: last }, toDate: { gte: first } },
  });
  const onLeave = (employeeId: string, date: string) =>
    leaves.some((l) => l.employeeId === employeeId && iso(l.fromDate) <= date && iso(l.toDate) >= date);
  const schedules: Prisma.StaffScheduleCreateManyInput[] = [];
  const entries: Prisma.TimeEntryCreateManyInput[] = [];
  for (const [i, e] of employees.entries()) {
    const tpl = await admin.staffSchedule.findFirst({
      where: { employeeId: e.id },
      orderBy: { date: 'asc' },
    });
    if (!tpl) continue;
    const startMin = tpl.startAt.getUTCHours() * 60 + tpl.startAt.getUTCMinutes();
    const lengthMin = Math.round((tpl.endAt.getTime() - tpl.startAt.getTime()) / 60_000);
    const rest = i % 2 === 0 ? 0 : 3; // Sunday, or Wednesday for odd rows
    for (const date of dates) {
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      const found = byKey.get(`${e.id}|${date}`);
      if (onLeave(e.id, date)) continue;
      if (found ? found.status !== 'PUBLISHED' : weekday === rest) continue;
      let scheduleId = found?.id;
      const startAt = at(date, 0, startMin);
      const endAt = new Date(startAt.getTime() + lengthMin * 60_000);
      if (!found) {
        scheduleId = seedId(`staff-schedule:${slug}:perf:${e.id}:${date}`);
        schedules.push({
          id: scheduleId,
          tenantId,
          employeeId: e.id,
          departmentId: e.departmentId,
          shiftTemplateId: tpl.shiftTemplateId,
          date: new Date(`${date}T00:00:00Z`),
          startAt,
          endAt,
          breakMinutes: tpl.breakMinutes,
          status: 'PUBLISHED',
          publishedAt: startAt,
        });
      } else if (found.timeEntries.length) continue;
      const h = hash(`${e.id}|${date}`);
      if (h % 31 === 0) continue; // missed shift
      const late = h % 8 === 0 ? 6 + (h % 15) : 0;
      const extra = h % 9 === 1 ? 30 + (h % 4) * 15 : 0;
      const clockIn = new Date(startAt.getTime() + (late ? late : -2 - (h % 5)) * 60_000);
      const clockOut = new Date(endAt.getTime() + extra * 60_000);
      entries.push({
        id: seedId(`time-entry:${slug}:perf:${e.id}:${date}`),
        tenantId,
        employeeId: e.id,
        scheduleId: scheduleId!,
        clockInAt: clockIn,
        clockOutAt: clockOut,
        source: i % 2 === 0 ? 'KIOSK' : 'WEB',
        workDate: new Date(`${date}T00:00:00Z`),
        lateMinutes: late,
        earlyLeaveMinutes: 0,
        workedMinutes: Math.round((clockOut.getTime() - clockIn.getTime()) / 60_000) - tpl.breakMinutes,
        overtimeMinutes: extra,
        anomaly: late ? 'LATE' : extra ? 'OVERTIME' : null,
      });
    }
  }
  for (const c of chunk(schedules)) await admin.staffSchedule.createMany({ data: c, skipDuplicates: true });
  for (const c of chunk(entries)) await admin.timeEntry.createMany({ data: c, skipDuplicates: true });
  out.shifts = schedules.length;
  out.entries = entries.length;

  // ── Tasks of the employees ─────────────────────────────────────────────────────────────────
  const TITLES: Record<string, string[]> = {
    HEB: ['Vérifier les arrivées du lendemain', 'Mettre à jour la fiche d’accueil', 'Rapprocher la caisse du poste', 'Relancer les dossiers en attente'],
    HK: ['Inventaire du linge', 'Contrôle des chariots de ménage', 'Rangement de la lingerie', 'Retouche des chambres inspectées'],
    RES: ['Mise en place de la salle', 'Contrôle des stocks du bar', 'Briefing du service du soir', 'Nettoyage de la plonge'],
    SPA: ['Préparer les huiles et serviettes', 'Désinfecter les cabines', 'Inventaire des produits', 'Mettre à jour les fiches soin'],
    MAINT: ['Contrôle des extincteurs', 'Vérifier le groupe électrogène', 'Purger les climatiseurs', 'Remplacer les ampoules du couloir'],
  };
  const tasks: Prisma.TaskCreateManyInput[] = [];
  for (const e of employees) {
    const uid = userOf.get(e.id);
    const code = e.departmentId ? codeOf.get(e.departmentId) : undefined;
    if (!uid) continue;
    const titles = TITLES[code ?? 'HEB'] ?? TITLES['HEB']!;
    const count = 3 + (hash(e.id) % 4);
    for (let n = 0; n < count; n++) {
      const date = dates[2 + ((hash(`${e.id}|${n}`) + n * 5) % (WINDOW - 3))]!;
      const done = at(date, 9 + (hash(`${e.id}${n}`) % 8), 15);
      const late = hash(`${e.id}|late|${n}`) % 6 === 0;
      tasks.push({
        id: seedId(`task:${slug}:perf:${e.id}:${n}`),
        tenantId,
        propertyId,
        departmentId: e.departmentId,
        assignedToId: uid,
        title: titles[n % titles.length]!,
        priority: n % 5 === 0 ? 'HIGH' : 'NORMAL',
        status: 'DONE',
        createdAt: new Date(done.getTime() - (5 + (hash(`${e.id}c${n}`) % 30)) * 3_600_000),
        startedAt: new Date(done.getTime() - (1 + (n % 3)) * 3_600_000),
        completedAt: done,
        completedBy: uid,
        dueAt: new Date(done.getTime() + (late ? -90 : 240) * 60_000),
      });
    }
    // One task still open and past its due date for some (shown as overdue).
    if (hash(e.id) % 4 === 0)
      tasks.push({
        id: seedId(`task:${slug}:perf:${e.id}:open`),
        tenantId,
        propertyId,
        departmentId: e.departmentId,
        assignedToId: uid,
        title: titles[0]!,
        priority: 'NORMAL',
        status: 'TODO',
        createdAt: at(dates[WINDOW - 6]!, 8),
        dueAt: at(dates[WINDOW - 3]!, 17),
      });
  }
  for (const c of chunk(tasks)) await admin.task.createMany({ data: c, skipDuplicates: true });
  out.tasks = tasks.length;

  // ── Restaurant: orders settled by waiter ───────────────────────────────────────────────────
  const outlet = await admin.outlet.findFirst({
    where: { tenantId, propertyId, type: 'RESTAURANT', deletedAt: null },
    orderBy: { id: 'asc' },
  });
  const waiters = usersOf('RES');
  const menu = outlet
    ? await admin.menuItem.findMany({
        where: { tenantId, outletId: outlet.id, deletedAt: null, isAvailable: true },
        orderBy: { id: 'asc' },
      })
    : [];
  if (outlet && waiters.length && menu.length) {
    const resStats = await admin.dailyStatsDepartment.findMany({
      where: { tenantId, propertyId, departmentCode: 'RES', businessDate: { gte: first, lte: last } },
    });
    const statOf = new Map(resStats.map((r) => [iso(r.businessDate), r]));
    const orders: Prisma.OrderCreateManyInput[] = [];
    const items: Prisma.OrderItemCreateManyInput[] = [];
    for (const date of dates) {
      const stat = statOf.get(date);
      const covers = stat?.covers ?? 40;
      const revenue = Number(stat?.revenue ?? 360_000n);
      const count = Math.max(6, Math.round(covers / 2.6));
      for (let n = 0; n < count; n++) {
        const key = `${date}|${n}`;
        const target = (revenue / count) * (0.8 + (hash(key) % 40) / 100);
        const orderId = seedId(`order:${slug}:perf:${date}:${n}`);
        let total = 0;
        for (let j = 0; total < target && j < 8; j++) {
          const m = menu[(hash(`${key}|${j}`) + j) % menu.length]!;
          const qty = 1 + (hash(`${key}|q${j}`) % 2);
          const label = (m.nameI18n as { fr?: string; en?: string }).fr ?? (m.nameI18n as { en?: string }).en ?? 'Plat';
          total += Number(m.price) * qty;
          items.push({
            id: seedId(`order-item:${slug}:perf:${date}:${n}:${j}`),
            tenantId,
            orderId,
            menuItemId: m.id,
            label,
            qty,
            currency: SEED_CURRENCY,
            unitPrice: m.price,
            status: 'SERVED',
            taxId: m.taxId,
            departmentCode: 'RES',
          });
        }
        const subtotal = Math.round((total * 100) / 118);
        const hour = n % 2 === 0 ? 12 + (n % 3) : 19 + (n % 3);
        const closed = at(date, hour, 10 + ((n * 7) % 45));
        orders.push({
          id: orderId,
          tenantId,
          propertyId,
          outletId: outlet.id,
          waiterId: waiters[(hash(key) + n) % waiters.length]!,
          number: `ORD-${date.replace(/-/g, '')}-${String(n + 1).padStart(3, '0')}`,
          type: 'DINE_IN',
          // Settled once the lines are written (the lines of a closed order are frozen).
          status: 'SERVED',
          covers: Math.max(1, Math.round(covers / count) + ((n % 3) - 1)),
          currency: SEED_CURRENCY,
          subtotal: BigInt(subtotal),
          taxTotal: BigInt(total - subtotal),
          total: BigInt(total),
          businessDate: new Date(`${date}T00:00:00Z`),
          createdAt: new Date(closed.getTime() - 55 * 60_000),
          closedAt: closed,
        });
      }
    }
    // A re-run leaves the settled orders (and their frozen lines) alone.
    const known = new Set<string>();
    for (const c of chunk(orders.map((o) => o.id!)))
      for (const o of await admin.order.findMany({ where: { id: { in: c } }, select: { id: true } }))
        known.add(o.id);
    const fresh = orders.filter((o) => !known.has(o.id!));
    const freshItems = items.filter((i) => !known.has(i.orderId));
    for (const c of chunk(fresh)) await admin.order.createMany({ data: c });
    for (const c of chunk(freshItems, 1000)) await admin.orderItem.createMany({ data: c });
    for (const c of chunk(fresh.map((o) => o.id!)))
      await admin.order.updateMany({
        where: { id: { in: c }, status: 'SERVED' },
        data: { status: 'PAID' },
      });
    out.orders = orders.length;
  }

  // ── Spa: performed treatments by practitioner ──────────────────────────────────────────────
  const therapists = await admin.therapist.findMany({
    where: { tenantId, isActive: true },
    orderBy: { id: 'asc' },
  });
  const services = await admin.spaService.findMany({
    where: { tenantId, propertyId, deletedAt: null },
    orderBy: { id: 'asc' },
  });
  const cabins = await admin.treatmentRoom.findMany({
    where: { tenantId, propertyId, deletedAt: null },
    orderBy: { id: 'asc' },
  });
  if (therapists.length && services.length && cabins.length) {
    const rows: Prisma.AppointmentCreateManyInput[] = [];
    for (const [di, date] of dates.entries()) {
      const busy: { kind: string; id: string; from: number; to: number }[] = [];
      const free = (kind: string, id: string, from: number, to: number) =>
        !busy.some((b) => b.kind === kind && b.id === id && b.from < to && from < b.to);
      const count = 3 + (hash(date) % 4);
      for (let i = 0; i < count; i++) {
        const t = therapists[(i + di) % therapists.length]!;
        const s = services[(i * 3 + di) % services.length]!;
        for (let start = 9 * 60 + 30 + 20 * Math.floor(i / therapists.length) * 5; start <= 17 * 60; start += 15) {
          const from = start - s.prepMin;
          const to = start + s.durationMin + s.bufferMin;
          const cabin = cabins.find((c) => free('room', c.id, from, to));
          if (!cabin || !free('therapist', t.id, from, to)) continue;
          busy.push({ kind: 'room', id: cabin.id, from, to }, { kind: 'therapist', id: t.id, from, to });
          rows.push({
            id: seedId(`appointment:${slug}:perf:${date}:${i}`),
            tenantId,
            propertyId,
            guestId: seedId(`guest:${slug}:${((di + i) % 10) + 1}`),
            spaServiceId: s.id,
            therapistId: t.id,
            treatmentRoomId: cabin.id,
            startAt: at(date, 0, start),
            endAt: at(date, 0, start + s.durationMin),
            prepMin: s.prepMin,
            bufferMin: s.bufferMin,
            status: 'COMPLETED',
            currency: SEED_CURRENCY,
            price: s.price,
            settlement: (di + i) % 3 === 0 ? 'ROOM' : 'PAID',
            businessDate: new Date(`${date}T00:00:00Z`),
            startedAt: at(date, 0, start),
            completedAt: at(date, 0, start + s.durationMin),
          });
          break;
        }
      }
    }
    for (const c of chunk(rows)) await admin.appointment.createMany({ data: c, skipDuplicates: true });
    out.appointments = rows.length;
  }

  // ── Activities: attended and settled ───────────────────────────────────────────────────────
  const activities = await admin.activity.findMany({
    where: { tenantId, propertyId, deletedAt: null, isActive: true },
    orderBy: { id: 'asc' },
  });
  let bookings = 0;
  for (const [ai, a] of activities.entries()) {
    for (const [di, date] of dates.entries()) {
      if ((di + ai) % 3 !== 0) continue;
      const slotId = seedId(`activity-slot:${slug}:perf:${a.id}:${date}`);
      const start = at(date, ai % 2 === 0 ? 9 : 15);
      const people: number[] = [];
      for (const x of [2 + (di % 2), 2, 3, 2]) {
        if (people.reduce((t, v) => t + v, 0) + x <= a.capacity) people.push(x);
      }
      await admin.activitySlot.upsert({
        where: { id: slotId },
        create: {
          id: slotId,
          tenantId,
          activityId: a.id,
          startAt: start,
          endAt: new Date(start.getTime() + (a.durationMin ?? 120) * 60_000),
          capacity: a.capacity,
          booked: people.reduce((s, x) => s + x, 0),
        },
        update: {},
      });
      for (const [k, p] of people.entries()) {
        const id = seedId(`activity-booking:${slug}:perf:${a.id}:${date}:${k}`);
        const data = {
          slotId,
          guestId: seedId(`guest:${slug}:${((di + k) % 10) + 1}`),
          participants: p,
          status: 'ATTENDED' as const,
          currency: a.currency,
          unitPrice: a.pricePerPerson,
          amount: a.pricePerPerson * BigInt(p),
          settlement: k % 2 === 0 ? 'PAID' : 'ROOM',
          settledAt: new Date(`${date}T16:00:00Z`),
          businessDate: new Date(`${date}T00:00:00Z`),
        };
        await admin.activityBooking.upsert({
          where: { id },
          create: { id, tenantId, ...data },
          update: {},
        });
        bookings += 1;
      }
    }
  }
  out.activityBookings = bookings;

  // ── Housekeeping rounds ────────────────────────────────────────────────────────────────────
  const agents = usersOf('HK');
  const rooms = await admin.room.findMany({
    where: { tenantId, propertyId, deletedAt: null },
    orderBy: { number: 'asc' },
    select: { id: true, number: true },
  });
  if (agents.length && rooms.length) {
    const hk: Prisma.HkTaskCreateManyInput[] = [];
    for (const [di, date] of dates.entries()) {
      const sold = simulate(profile, new Date(`${date}T00:00:00Z`)).sold;
      const cleaned = Math.min(rooms.length, Math.round(sold * 0.9));
      for (let j = 0; j < cleaned; j++) {
        const room = rooms[(j + di * 7) % rooms.length]!;
        const minutes = 22 + (hash(`${room.id}|${date}`) % 22);
        const start = at(date, 9, (j % 6) * 12 + Math.floor(j / 6) * 25);
        hk.push({
          id: seedId(`hk-task:${slug}:perf:${room.number}:${date}`),
          tenantId,
          propertyId,
          roomId: room.id,
          assignedToId: agents[j % agents.length]!,
          date: new Date(`${date}T00:00:00Z`),
          type: j % 3 === 0 ? 'CHECKOUT' : 'STAYOVER',
          status: j % 5 === 0 ? 'INSPECTED' : 'DONE',
          sortOrder: j + 1,
          estimatedMinutes: 30,
          startedAt: start,
          completedAt: new Date(start.getTime() + minutes * 60_000),
        });
      }
    }
    for (const c of chunk(hk, 1000)) await admin.hkTask.createMany({ data: c, skipDuplicates: true });
    out.hkTasks = hk.length;
  }

  // ── Maintenance requests, mostly resolved ──────────────────────────────────────────────────
  const technicians = usersOf('MAINT');
  const issues = [
    ['Climatisation bruyante', 'NORMAL'],
    ['Fuite au lavabo', 'HIGH'],
    ['Ampoule grillée dans le couloir', 'LOW'],
    ['Serrure de porte bloquée', 'URGENT'],
    ['Télévision sans signal', 'NORMAL'],
    ['Joint de douche à refaire', 'LOW'],
    ['Panne de chauffe-eau', 'HIGH'],
  ] as const;
  if (technicians.length && rooms.length) {
    const rows: Prisma.MaintenanceRequestCreateManyInput[] = [];
    for (let i = 0; i < 12; i++) {
      const [title, priority] = issues[i % issues.length]!;
      const created = at(dates[1 + i * 2]!, 8 + (i % 6), 20);
      const hours = priority === 'URGENT' ? 2 : priority === 'HIGH' ? 8 : 20 + (i % 4) * 6;
      rows.push({
        id: seedId(`maintenance-request:${slug}:perf:${i}`),
        tenantId,
        propertyId,
        roomId: rooms[(i * 5) % rooms.length]!.id,
        assignedToId: technicians[i % technicians.length]!,
        source: i % 3 === 0 ? 'GUEST' : 'STAFF',
        title,
        priority,
        status: 'RESOLVED',
        createdAt: created,
        resolvedAt: new Date(created.getTime() + hours * 3_600_000),
      });
    }
    for (const c of chunk(rows)) await admin.maintenanceRequest.createMany({ data: c, skipDuplicates: true });
    out.maintenance = rows.length;
  }
  return out;
}
