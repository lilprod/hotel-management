import type { AdminClient } from '../src/index.js';
import { ensurePasswordHash, seedId, seedToday, silentLog, type Logger } from './common.js';
import { JESS_SLUG } from './demo-jess.js';
import { KPALIME_SLUG } from './demo-kpalime.js';
import { LOME_SLUG } from './demo-lome.js';

const DAY = 86_400_000;
const MIN = 60_000;

/**
 * « Live » demo data, relative to the day the seed is executed (see `seedToday`): table bookings
 * of today and tomorrow, activity bookings on the upcoming slots, today's housekeeping tasks
 * assigned to a housekeeping agent and recent minibar counts on rooms in house. Everything is
 * keyed by deterministic ids and upserted, so a re-run on the same day changes nothing and a
 * re-run on a later day moves the rows along.
 */
export async function seedDemoToday(
  admin: AdminClient,
  options: { log?: Logger; demoPassword?: string | undefined } = {},
): Promise<{ tableReservations: number; activityBookings: number; hkTasks: number; minibarCounts: number }> {
  const log = options.log ?? silentLog;
  const out = { tableReservations: 0, activityBookings: 0, hkTasks: 0, minibarCounts: 0 };
  for (const slug of [LOME_SLUG, JESS_SLUG, KPALIME_SLUG]) {
    const tenantId = seedId(`tenant:${slug}`);
    const propertyId = seedId(`property:${slug}`);
    const property = await admin.property.findUnique({ where: { id: propertyId } });
    if (!property) continue;
    out.tableReservations += await tableReservations(admin, slug, tenantId);
    out.activityBookings += await activityBookings(admin, slug, tenantId, propertyId);
    out.hkTasks += await housekeeping(admin, slug, tenantId, propertyId, options.demoPassword);
    out.minibarCounts += await minibar(admin, slug, tenantId, propertyId);
  }
  log(
    `today: ${out.tableReservations} table bookings, ${out.activityBookings} activity bookings, ${out.hkTasks} housekeeping tasks, ${out.minibarCounts} minibar counts`,
  );
  return out;
}

async function tableReservations(admin: AdminClient, slug: string, tenantId: string) {
  const outletId = seedId(`outlet:${slug}:restaurant`);
  const outlet = await admin.outlet.findFirst({ where: { id: outletId, tenantId } });
  if (!outlet) return 0;
  const tables = await admin.diningTable.findMany({
    where: { tenantId, outletId },
    orderBy: { number: 'asc' },
  });
  if (!tables.length) return 0;
  const today = seedToday().getTime();
  const plan = [
    { n: 1, day: 0, h: 12, m: 30, size: 2, name: 'Mme Ayivi', guest: 1, status: 'BOOKED' as const },
    { n: 2, day: 0, h: 19, m: 30, size: 4, name: 'M. Kossi Agbodjan', guest: 2, status: 'BOOKED' as const },
    { n: 3, day: 0, h: 20, m: 0, size: 2, name: 'M. et Mme Mensah', guest: 3, status: 'BOOKED' as const },
    { n: 4, day: 1, h: 13, m: 0, size: 6, name: 'Famille Dossou', guest: 4, status: 'BOOKED' as const },
    { n: 5, day: 1, h: 20, m: 15, size: 3, name: 'Mlle Kpodar', guest: 5, status: 'BOOKED' as const },
  ];
  let count = 0;
  const used = new Set<string>();
  for (const p of plan) {
    // One distinct table per booking (no overlap on the same table), the smallest that fits.
    const fits = [...tables]
      .filter((t) => t.capacity >= p.size)
      .sort((a, b) => a.capacity - b.capacity || a.number.localeCompare(b.number));
    const table = fits.find((t) => !used.has(t.id)) ?? fits[0] ?? tables[0]!;
    used.add(table.id);
    const startAt = new Date(today + p.day * DAY + (p.h * 60 + p.m) * MIN);
    const data = {
      outletId,
      tableId: table.id,
      guestId: seedId(`guest:${slug}:${p.guest}`),
      guestName: p.name,
      phone: `+2289000${String(p.n).padStart(4, '0')}`,
      partySize: Math.min(p.size, table.capacity),
      startAt,
      endAt: new Date(startAt.getTime() + 90 * MIN),
      isResident: p.n % 2 === 0,
      status: p.status,
    };
    const id = seedId(`table-reservation:${slug}:${p.n}`);
    await admin.tableReservation.upsert({
      where: { id },
      create: { id, tenantId, ...data },
      update: data,
    });
    count += 1;
  }
  return count;
}

async function activityBookings(
  admin: AdminClient,
  slug: string,
  tenantId: string,
  propertyId: string,
) {
  const slots = await admin.activitySlot.findMany({
    // Upcoming slots only: the past ones belong to the analytics history.
    where: { tenantId, activity: { propertyId }, startAt: { gte: seedToday() } },
    include: { activity: true },
    orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
  });
  if (!slots.length) return 0;
  const today = seedToday().getTime();
  // First slot of each of the first three activities (today) and the second one (in two days).
  const byActivity = new Map<string, typeof slots>();
  for (const s of slots) byActivity.set(s.activityId, [...(byActivity.get(s.activityId) ?? []), s]);
  const picks: { slot: (typeof slots)[number]; guest: number; people: number }[] = [];
  let g = 1;
  for (const list of [...byActivity.values()].slice(0, 3)) {
    if (list[0]) picks.push({ slot: list[0], guest: g++, people: 2 });
    if (list[1]) picks.push({ slot: list[1], guest: g++, people: 3 });
  }
  const booked = new Map<string, number>();
  let n = 0;
  for (const p of picks) {
    n += 1;
    const unit = p.slot.activity.pricePerPerson;
    const data = {
      slotId: p.slot.id,
      guestId: seedId(`guest:${slug}:${p.guest}`),
      participants: p.people,
      status: 'BOOKED' as const,
      currency: p.slot.activity.currency,
      unitPrice: unit,
      amount: unit * BigInt(p.people),
    };
    const id = seedId(`activity-booking:${slug}:${n}`);
    await admin.activityBooking.upsert({
      where: { id },
      create: { id, tenantId, ...data },
      update: data,
    });
    booked.set(p.slot.id, (booked.get(p.slot.id) ?? 0) + p.people);
  }
  for (const [slotId, total] of booked)
    await admin.activitySlot.update({ where: { id: slotId }, data: { booked: total } });
  void today;
  return picks.length;
}

async function housekeeping(
  admin: AdminClient,
  slug: string,
  tenantId: string,
  propertyId: string,
  demoPassword: string | undefined,
) {
  if (!demoPassword) return 0;
  const property = await admin.property.findUniqueOrThrow({ where: { id: propertyId } });
  const date = property.businessDate;
  const email = `menage@${slug}.example.invalid`;
  const existing = await admin.user.findUnique({ where: { tenantId_email: { tenantId, email } } });
  const passwordHash = await ensurePasswordHash(existing?.passwordHash, demoPassword);
  const user = await admin.user.upsert({
    where: { tenantId_email: { tenantId, email } },
    create: {
      id: seedId(`user:${slug}:housekeeping`),
      tenantId,
      email,
      name: 'Agent ménage démo',
      passwordHash,
      status: 'ACTIVE',
    },
    update: { passwordHash, status: 'ACTIVE' },
  });
  const roleId = seedId(`role:${slug}:HOUSEKEEPING`);
  await admin.userRole.upsert({
    where: { userId_roleId: { userId: user.id, roleId } },
    create: { id: seedId(`user-role:${slug}:housekeeping`), tenantId, userId: user.id, roleId },
    update: {},
  });
  await admin.userProperty.upsert({
    where: { userId_propertyId: { userId: user.id, propertyId } },
    create: { id: seedId(`user-property:${slug}:housekeeping`), tenantId, userId: user.id, propertyId },
    update: {},
  });
  const dirty = await admin.room.findMany({
    where: { tenantId, propertyId, deletedAt: null, hkStatus: 'DIRTY' },
    orderBy: { number: 'asc' },
    take: 6,
    select: { id: true, number: true },
  });
  let order = 0;
  for (const room of dirty) {
    order += 1;
    const id = seedId(`hk-task:${slug}:${room.number}`);
    const data = {
      propertyId,
      roomId: room.id,
      assignedToId: user.id,
      date,
      type: 'CHECKOUT',
      status: 'TODO' as const,
      sortOrder: order,
      estimatedMinutes: 30,
    };
    await admin.hkTask.upsert({
      where: { roomId_date_type: { roomId: room.id, date, type: 'CHECKOUT' } },
      create: { id, tenantId, ...data },
      update: { assignedToId: user.id, sortOrder: order },
    });
  }
  return dirty.length;
}

async function minibar(admin: AdminClient, slug: string, tenantId: string, propertyId: string) {
  const templates = await admin.minibarTemplate.findMany({ where: { tenantId, propertyId } });
  if (!templates.length) return 0;
  const stays = await admin.stay.findMany({
    where: { tenantId, propertyId, checkedOutAt: null, reservationRoom: { status: 'CHECKED_IN' } },
    include: { reservationRoom: { include: { room: true } } },
    orderBy: { id: 'asc' },
    take: 40,
  });
  const chosen = stays
    .filter((s) => s.reservationRoom.room && templates.some((t) => t.roomTypeId === s.reservationRoom.room!.roomTypeId))
    .sort((a, b) => a.reservationRoom.room!.number.localeCompare(b.reservationRoom.room!.number))
    .slice(0, 4);
  if (!chosen.length) return 0;
  const itemIds = [...new Set(templates.flatMap((t) => (t.items as { itemId: string }[]).map((i) => i.itemId)))];
  const items = await admin.inventoryItem.findMany({
    where: { id: { in: itemIds } },
    select: { id: true, name: true, salePrice: true },
  });
  const byId = new Map(items.map((i) => [i.id, i]));
  const warehouse = await admin.warehouse.findFirst({ where: { tenantId, propertyId, kind: 'MINIBAR' } });
  const today = seedToday().getTime();
  let n = 0;
  for (const stay of chosen) {
    const room = stay.reservationRoom.room!;
    const template = templates.find((t) => t.roomTypeId === room.roomTypeId)!;
    const lines = (template.items as { itemId: string; qty: number; taxId?: string }[]).map((l, i) => {
      const item = byId.get(l.itemId);
      // Every other room has one consumed item (to be billed), the others are untouched.
      const consumed = n % 2 === 1 && i === 0 ? 1 : 0;
      const unitPrice = Number(item?.salePrice ?? 0n);
      return {
        itemId: l.itemId,
        name: item?.name ?? '',
        standard: l.qty,
        remaining: l.qty - consumed,
        consumed,
        unitPrice,
        taxId: l.taxId ?? null,
        amount: consumed * unitPrice,
      };
    });
    const total = lines.reduce((s, l) => s + l.amount, 0);
    const data = {
      roomId: room.id,
      stayId: stay.id,
      templateId: template.id,
      warehouseId: warehouse?.id ?? null,
      totalAmount: BigInt(total),
      countedAt: new Date(today + (6 * 60 + 30 + n * 20) * MIN),
      lines,
    };
    const id = seedId(`minibar-count:${slug}:${room.number}`);
    await admin.minibarCount.upsert({
      where: { id },
      create: { id, tenantId, ...data },
      update: data,
    });
    n += 1;
  }
  return chosen.length;
}
