import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DEFAULT_PLAN_CODES } from '@hm/shared';
import { accounting, createAdminClient, createAppClient, runWithTenant } from '../src/index.js';
import type { AdminClient, AppClient } from '../src/index.js';
import { runSeeds } from '../seeds/index.js';
import { seedId, seedToday, SEED_BASE_DOMAIN } from '../seeds/common.js';
import { LOME_SLUG } from '../seeds/demo-lome.js';
import { KPALIME_SLUG } from '../seeds/demo-kpalime.js';
import { JESS_SLUG } from '../seeds/demo-jess.js';
import { utcDay } from '../seeds/demo-reservations.js';

const { adminUrl, appUrl } = inject('pg');

const LOME_ID = seedId(`tenant:${LOME_SLUG}`);
const KPALIME_ID = seedId(`tenant:${KPALIME_SLUG}`);
const JESS_ID = seedId(`tenant:${JESS_SLUG}`);
const SEEDED_TENANTS = [LOME_ID, KPALIME_ID, JESS_ID];
/** Showcase reservations (numbers below 001000); the generated order book is numbered from 001000. */
const HANDWRITTEN = { number: { lt: `RES-${utcDay().slice(0, 4)}-001000` } };
const SEED_OPTIONS = {
  superAdminEmail: 'superadmin@seed.example.invalid',
  superAdminPassword: 'seed-superadmin-pass-1',
  demoPassword: 'seed-demo-pass-1',
};

let admin: AdminClient;
let app: AppClient;

/**
 * Row counts restricted to the seeded rows, so that rows created by other test files sharing the
 * same database do not affect the comparison.
 */
async function snapshot(db: AdminClient) {
  const inTenants = { tenantId: { in: SEEDED_TENANTS } };
  const reservationsByStatus = await db.reservation.groupBy({
    by: ['tenantId', 'status'],
    where: inTenants,
    _count: { _all: true },
  });
  const plans = await db.plan.findMany({ where: { code: { in: [...DEFAULT_PLAN_CODES] } } });
  const planIds = plans.map((p) => p.id);
  return {
    plans: plans.length,
    planPrices: await db.planPrice.count({ where: { planId: { in: planIds } } }),
    planFeatures: await db.planFeature.count({ where: { planId: { in: planIds } } }),
    planQuotas: await db.planQuota.count({ where: { planId: { in: planIds } } }),
    platformSettings: await db.platformSetting.count({
      where: { key: { startsWith: 'billing.' } },
    }),
    platformUsers: await db.platformUser.count({
      where: { email: SEED_OPTIONS.superAdminEmail },
    }),
    taxRules: await db.taxRule.count({ where: { country: 'TG' } }),
    tenants: await db.tenant.count({ where: { id: { in: SEEDED_TENANTS } } }),
    tenantDomains: await db.tenantDomain.count({ where: inTenants }),
    subscriptions: await db.subscription.count({ where: inTenants }),
    branding: await db.branding.count({ where: inTenants }),
    securityPolicies: await db.securityPolicy.count({ where: inTenants }),
    roles: await db.role.count({ where: inTenants }),
    rolePermissions: await db.rolePermission.count({ where: inTenants }),
    users: await db.user.count({ where: inTenants }),
    userRoles: await db.userRole.count({ where: inTenants }),
    properties: await db.property.count({ where: inTenants }),
    departments: await db.department.count({ where: inTenants }),
    taxes: await db.tax.count({ where: inTenants }),
    ledgerAccounts: await db.ledgerAccount.count({ where: inTenants }),
    accountMappings: await db.accountMapping.count({ where: inTenants }),
    periodClosings: await db.periodClosing.count({ where: inTenants }),
    accountingExports: await db.accountingExport.count({ where: inTenants }),
    importJobs: await db.importJob.count({ where: inTenants }),
    importRows: await db.importRow.count({ where: inTenants }),
    importRuns: await db.importRun.count({ where: inTenants }),
    roomTypes: await db.roomType.count({ where: inTenants }),
    rooms: await db.room.count({ where: inTenants }),
    ratePlans: await db.ratePlan.count({ where: inTenants }),
    seasons: await db.season.count({ where: inTenants }),
    rates: await db.rate.count({ where: inTenants }),
    lookupValues: await db.lookupValue.count({ where: inTenants }),
    guests: await db.guest.count({ where: inTenants }),
    guestPreferences: await db.guestPreference.count({ where: inTenants }),
    communications: await db.communication.count({ where: inTenants }),
    consents: await db.consent.count({ where: inTenants }),
    loyaltyPrograms: await db.loyaltyProgram.count({ where: inTenants }),
    loyaltyTiers: await db.loyaltyTier.count({ where: inTenants }),
    loyaltyAccounts: await db.loyaltyAccount.count({ where: inTenants }),
    loyaltyTransactions: await db.loyaltyTransaction.count({ where: inTenants }),
    warehouses: await db.warehouse.count({ where: inTenants }),
    inventoryItems: await db.inventoryItem.count({ where: inTenants }),
    stockLevels: await db.stockLevel.count({ where: inTenants }),
    stockMovements: await db.stockMovement.count({ where: inTenants }),
    suppliers: await db.supplier.count({ where: inTenants }),
    recipes: await db.recipe.count({ where: inTenants }),
    purchaseOrders: await db.purchaseOrder.count({ where: inTenants }),
    minibarTemplates: await db.minibarTemplate.count({ where: inTenants }),
    companies: await db.company.count({ where: inTenants }),
    products: await db.product.count({ where: inTenants }),
    outlets: await db.outlet.count({ where: inTenants }),
    menuCategories: await db.menuCategory.count({ where: inTenants }),
    menuItems: await db.menuItem.count({ where: inTenants }),
    diningTables: await db.diningTable.count({ where: inTenants }),
    dailySpecials: await db.dailySpecial.count({ where: inTenants }),
    spaServices: await db.spaService.count({ where: inTenants }),
    treatmentRooms: await db.treatmentRoom.count({ where: inTenants }),
    activities: await db.activity.count({ where: inTenants }),
    activitySlots: await db.activitySlot.count({ where: inTenants }),
    therapists: await db.therapist.count({ where: inTenants }),
    therapistHours: await db.therapistHour.count({ where: inTenants }),
    appointments: await db.appointment.count({ where: inTenants }),
    packages: await db.package.count({ where: inTenants }),
    packageComponents: await db.packageComponent.count({ where: inTenants }),
    employees: await db.employee.count({ where: inTenants }),
    conversations: await db.conversation.count({ where: inTenants }),
    conversationMembers: await db.conversationMember.count({ where: inTenants }),
    messages: await db.message.count({ where: inTenants }),
    notifications: await db.notification.count({ where: inTenants }),
    shiftTemplates: await db.shiftTemplate.count({ where: inTenants }),
    staffSchedules: await db.staffSchedule.count({ where: inTenants }),
    timeEntries: await db.timeEntry.count({ where: inTenants }),
    leaveTypes: await db.leaveType.count({ where: inTenants }),
    leaves: await db.leave.count({ where: inTenants }),
    leaveBalances: await db.leaveBalance.count({ where: inTenants }),
    tasks: await db.task.count({ where: inTenants }),
    assets: await db.asset.count({ where: inTenants }),
    maintenanceRequests: await db.maintenanceRequest.count({ where: inTenants }),
    workOrders: await db.workOrder.count({ where: inTenants }),
    preventivePlans: await db.preventivePlan.count({ where: inTenants }),
    lostFoundItems: await db.lostFoundItem.count({ where: inTenants }),
    lostFoundEvents: await db.lostFoundEvent.count({ where: inTenants }),
    reservations: await db.reservation.count({ where: inTenants }),
    guestAccounts: await db.guestAccount.count({ where: inTenants }),
    depositDeclarations: await db.depositDeclaration.count({ where: inTenants }),
    bookingRequests: await db.bookingRequest.count({ where: inTenants }),
    contactMessages: await db.contactMessage.count({ where: inTenants }),
    reservationsByStatus: reservationsByStatus
      .map((r) => `${r.tenantId}:${r.status}=${r._count._all}`)
      .sort(),
    reservationRooms: await db.reservationRoom.count({ where: inTenants }),
    reservationGuests: await db.reservationGuest.count({ where: inTenants }),
    unitNights: await db.unitNight.count({ where: inTenants }),
    groups: await db.group.count({ where: inTenants }),
    waitlistEntries: await db.waitlistEntry.count({ where: inTenants }),
    sequences: await db.sequence.count({ where: inTenants }),
    stays: await db.stay.count({ where: inTenants }),
    policeRecords: await db.policeRecord.count({ where: inTenants }),
    roomBlocks: await db.roomBlock.count({ where: inTenants }),
    hkStatuses: (
      await db.room.groupBy({
        by: ['tenantId', 'hkStatus'],
        where: inTenants,
        _count: { _all: true },
      })
    )
      .map((r) => `${r.tenantId}:${r.hkStatus}=${r._count._all}`)
      .sort(),
  };
}

beforeAll(async () => {
  admin = createAdminClient({ url: adminUrl });
  app = createAppClient({ url: appUrl });
});

afterAll(async () => {
  await app?.$disconnect();
  await admin?.$disconnect();
});

describe('seeds', () => {
  let first: Awaited<ReturnType<typeof snapshot>>;
  let second: Awaited<ReturnType<typeof snapshot>>;

  beforeAll(async () => {
    await runSeeds(admin, SEED_OPTIONS);
    first = await snapshot(admin);
    await runSeeds(admin, SEED_OPTIONS);
    second = await snapshot(admin);
  });

  it('is idempotent: a second run leaves every seeded count unchanged', () => {
    expect(second).toEqual(first);
  });

  it('seeds the three default plans with prices, features and quotas', () => {
    expect(first.plans).toBe(3);
    expect(first.planPrices).toBe(9); // 3 plans x MONTHLY/QUARTERLY/YEARLY
    expect(first.planQuotas).toBe(15); // 3 plans x 5 quota keys
    expect(first.planFeatures).toBeGreaterThan(0);
  });

  it('seeds platform settings, the Togo tax rules and the Super Admin', () => {
    expect(first.platformSettings).toBeGreaterThanOrEqual(5);
    expect(first.taxRules).toBe(2);
    expect(first.platformUsers).toBe(1);
  });

  it('seeds the three demo tenants with their expected sizes', async () => {
    expect(first.tenants).toBe(3);
    expect(first.roles).toBe(30); // 10 system roles x 3 tenants
    // One owner + one housekeeping agent (demo-today) per tenant, and an account for each employee
    // without one (analytics activity: tasks, orders and rounds are attributed to a person).
    expect(first.users).toBe(6 + first.employees - 2);
    expect(first.rooms).toBe(110); // 60 (2 Février) + 20 (Kpalimé) + 30 (Jess)
    expect(first.guests).toBe(33); // 10 demo guests + 1 detectable duplicate per tenant

    const lome = await admin.tenant.findUniqueOrThrow({ where: { id: LOME_ID } });
    const kpalime = await admin.tenant.findUniqueOrThrow({ where: { id: KPALIME_ID } });
    expect(lome.slug).toBe(LOME_SLUG);
    expect(kpalime.slug).toBe(KPALIME_SLUG);

    const domains = await admin.tenantDomain.findMany({
      where: { tenantId: { in: SEEDED_TENANTS } },
    });
    expect(domains.map((d) => d.hostname).sort()).toEqual(
      [
        `${KPALIME_SLUG}.${SEED_BASE_DOMAIN}`,
        `${LOME_SLUG}.${SEED_BASE_DOMAIN}`,
        `${JESS_SLUG}.${SEED_BASE_DOMAIN}`,
      ].sort(),
    );
  });

  it('seeds maintenance, preventive plans and found items for each tenant (L14)', async () => {
    expect(first.assets).toBe(9); // 3 per tenant
    // 3 showcase requests per tenant; the resolved ones of the last 30 days are analytics activity.
    const recent = [LOME_SLUG, JESS_SLUG].flatMap((slug) =>
      Array.from({ length: 12 }, (_, i) => seedId(`maintenance-request:${slug}:perf:${i}`)),
    );
    expect(
      await admin.maintenanceRequest.count({
        where: { tenantId: { in: SEEDED_TENANTS }, id: { notIn: recent } },
      }),
    ).toBe(9);
    expect(first.workOrders).toBe(6); // in progress + done per tenant
    expect(first.preventivePlans).toBe(9); // 3 per tenant
    expect(first.lostFoundItems).toBe(6); // 2 per tenant
    expect(first.lostFoundEvents).toBe(6); // one DECLARED entry per item
    const parts = await admin.workOrder.findMany({
      where: { tenantId: { in: SEEDED_TENANTS }, status: 'DONE' },
    });
    expect(parts).toHaveLength(3);
    for (const w of parts) expect(w.partsCost).toBe(18_500n); // whole XOF
    const plans = await admin.preventivePlan.findMany({
      where: { tenantId: { in: SEEDED_TENANTS } },
    });
    expect(new Set(plans.map((p) => p.frequencyType))).toEqual(
      new Set(['MONTHS', 'DAYS', 'WEEKS']),
    );
  });

  it('gives each tenant the right plan, in trial, with the expected rooms', async () => {
    const lomeSub = await admin.subscription.findFirstOrThrow({ where: { tenantId: LOME_ID } });
    const kpalimeSub = await admin.subscription.findFirstOrThrow({
      where: { tenantId: KPALIME_ID },
    });
    const lomePlan = await admin.plan.findUniqueOrThrow({ where: { id: lomeSub.planId } });
    const kpalimePlan = await admin.plan.findUniqueOrThrow({ where: { id: kpalimeSub.planId } });
    expect(lomeSub.status).toBe('TRIALING');
    expect(kpalimeSub.status).toBe('TRIALING');
    expect(lomePlan.code).toBe('PREMIUM');
    expect(kpalimePlan.code).toBe('STANDARD');
    const jessSub = await admin.subscription.findFirstOrThrow({ where: { tenantId: JESS_ID } });
    const jessPlan = await admin.plan.findUniqueOrThrow({ where: { id: jessSub.planId } });
    expect(jessPlan.code).toBe('MEDIUM');
    expect(await admin.room.count({ where: { tenantId: JESS_ID } })).toBe(30);
    expect(await admin.outlet.count({ where: { tenantId: KPALIME_ID } })).toBe(0);
    expect(await admin.room.count({ where: { tenantId: LOME_ID } })).toBe(60);
    expect(await admin.room.count({ where: { tenantId: KPALIME_ID } })).toBe(20);
  });

  it('seeds the restaurant of Lomé and Jess completely, without duplicates, and none for Kpalimé', async () => {
    const outlets = async (tenantId: string) =>
      (await admin.outlet.findMany({ where: { tenantId } })).map((o) => o.type).sort();
    expect(await outlets(LOME_ID)).toEqual(['BAR', 'RESTAURANT', 'ROOM_SERVICE']);
    // Jess keeps its single restaurant (its 4 original dishes are completed, not duplicated).
    expect(await outlets(JESS_ID)).toEqual(['RESTAURANT']);
    expect(await outlets(KPALIME_ID)).toEqual([]);
    for (const tenantId of [LOME_ID, JESS_ID]) {
      const items = await admin.menuItem.findMany({ where: { tenantId } });
      const names = items.map((i) => (i.nameI18n as { fr: string }).fr);
      expect(new Set(names).size).toBe(names.length);
      expect(items.every((i) => i.price > 0n && i.currency === 'XOF')).toBe(true);
      expect(items.some((i) => i.allergens.length > 0)).toBe(true);
      expect(items.every((i) => i.station)).toBe(true);
      expect(await admin.diningTable.count({ where: { tenantId } })).toBeGreaterThanOrEqual(5);
      const restaurant = await admin.outlet.findFirstOrThrow({
        where: { tenantId, type: 'RESTAURANT' },
      });
      expect(restaurant.kitchenConfig).toMatchObject({ screen: true });
      expect(restaurant.reservationConfig).toMatchObject({ slotMinutes: 90 });
    }
    expect(
      await admin.menuItem.count({
        where: { tenantId: JESS_ID, id: seedId(`menu-item:${JESS_SLUG}:akoume`) },
      }),
    ).toBe(1);
    expect(await admin.dailySpecial.count({ where: { tenantId: LOME_ID } })).toBe(1);
    expect(await admin.menuItem.count({ where: { tenantId: KPALIME_ID } })).toBe(0);
  });

  it('seeds demo reservations with the expected counts per tenant and status', async () => {
    const countsOf = async (tenantId: string) => {
      const rows = await admin.reservation.groupBy({
        by: ['status'],
        where: { tenantId, ...HANDWRITTEN },
        _count: { _all: true },
      });
      return Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
    };
    expect(await countsOf(LOME_ID)).toEqual({
      CONFIRMED: 11,
      PENDING: 3,
      CHECKED_IN: 4,
      CHECKED_OUT: 3,
      CANCELLED: 2,
      NO_SHOW: 1,
    });
    expect(await countsOf(JESS_ID)).toEqual({
      CONFIRMED: 4,
      PENDING: 2,
      CHECKED_IN: 2,
      CHECKED_OUT: 1,
    });
    expect(await countsOf(KPALIME_ID)).toEqual({ CONFIRMED: 3, PENDING: 1, CHECKED_IN: 1 });
    expect(await admin.waitlistEntry.count({ where: { tenantId: LOME_ID } })).toBe(1);
    const group = await admin.reservation.findMany({
      where: { tenantId: LOME_ID, groupId: { not: null } },
      include: { reservationRooms: true },
    });
    expect(group).toHaveLength(1);
    expect(group[0]?.reservationRooms).toHaveLength(3);
  });

  it('never books a unit twice and writes unit nights only for active lines', async () => {
    const overlaps = await admin.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*) AS n FROM (
        SELECT unit_id, night FROM unit_nights GROUP BY unit_id, night HAVING COUNT(*) > 1
      ) d`;
    expect(Number(overlaps[0]?.n)).toBe(0);

    const inactive = await admin.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*) AS n FROM unit_nights un
      JOIN reservation_rooms rr ON rr.id = un.reservation_room_id
      WHERE rr.status IN ('CHECKED_OUT', 'CANCELLED', 'NO_SHOW')`;
    expect(Number(inactive[0]?.n)).toBe(0);

    const today = utcDay();
    const inHouse = await admin.reservation.findMany({
      where: { tenantId: LOME_ID, status: 'CHECKED_IN', ...HANDWRITTEN },
    });
    expect(inHouse).toHaveLength(4);
    for (const r of inHouse) {
      expect(r.arrival.toISOString().slice(0, 10) <= today).toBe(true);
      expect(today < r.departure.toISOString().slice(0, 10)).toBe(true);
    }
  });

  it('dates the properties at the reference date and gives in-house stays their stay and police rows', async () => {
    const today = utcDay();
    for (const tenantId of SEEDED_TENANTS) {
      const prop = await admin.property.findFirstOrThrow({ where: { tenantId } });
      expect(prop.businessDate.toISOString().slice(0, 10)).toBe(today);
      const lines = await admin.reservationRoom.findMany({
        where: { tenantId, status: 'CHECKED_IN', reservation: HANDWRITTEN },
        include: { stay: { include: { policeRecords: true } } },
      });
      expect(lines.length).toBeGreaterThan(0);
      for (const l of lines) {
        // In house on the business date: never "late" (arrival <= date < departure).
        expect(l.arrival.toISOString().slice(0, 10) <= today).toBe(true);
        expect(l.departure.toISOString().slice(0, 10) > today).toBe(true);
        expect(l.stay).not.toBeNull();
        expect(l.stay!.policeRecords).toHaveLength(1);
      }
    }
  });

  it('seeds a realistic housekeeping state, rooms of in-house stays included, with blocks for out-of-order rooms', async () => {
    for (const tenantId of SEEDED_TENANTS) {
      const rooms = await admin.room.findMany({ where: { tenantId } });
      const count = (st: string) => rooms.filter((r) => r.hkStatus === st).length;
      // Not all dirty: most rooms are ready or occupied-and-clean.
      expect(count('DIRTY')).toBeLessThan(rooms.length / 3);
      expect(count('CLEAN') + count('INSPECTED')).toBeGreaterThan(rooms.length / 2);
      const ooo = rooms.filter((r) => r.hkStatus === 'OUT_OF_ORDER');
      expect(ooo.length).toBeGreaterThanOrEqual(1);
      const blocks = await admin.roomBlock.findMany({ where: { tenantId } });
      expect(blocks.map((b) => b.roomId).sort()).toEqual(ooo.map((r) => r.id).sort());
      // An out-of-order room carries no stay.
      const booked = await admin.reservationRoom.count({
        where: {
          roomId: { in: ooo.map((r) => r.id) },
          status: { in: ['CHECKED_IN', 'CONFIRMED'] },
        },
      });
      expect(booked).toBe(0);
    }
    // Rooms about to receive a guest are ready.
    const ready = await admin.reservationRoom.findMany({
      where: { tenantId: { in: SEEDED_TENANTS }, status: 'CONFIRMED', roomId: { not: null } },
      include: { room: true },
    });
    const today = utcDay();
    const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    for (const l of ready.filter((x) => x.arrival.toISOString().slice(0, 10) <= tomorrow))
      expect(['CLEAN', 'INSPECTED']).toContain(l.room!.hkStatus);
  });

  it('advances the reservation sequence above the seeded numbers', async () => {
    const year = Number(utcDay().slice(0, 4));
    for (const [tenantId, slug] of [
      [LOME_ID, LOME_SLUG],
      [JESS_ID, JESS_SLUG],
      [KPALIME_ID, KPALIME_SLUG],
    ] as const) {
      const propertyId = seedId(`property:${slug}`);
      const reservations = await admin.reservation.findMany({
        where: { tenantId },
        select: { number: true },
      });
      const numbers = reservations.map((r) => r.number);
      expect(new Set(numbers).size).toBe(numbers.length);
      const max = Math.max(...numbers.map((n) => Number(n.slice(-6))));
      const seq = await admin.sequence.findFirstOrThrow({
        where: { scope: `${tenantId}:${propertyId}`, key: 'reservation', year },
      });
      expect(seq.nextValue > BigInt(max)).toBe(true);
    }
  });

  it('seeds the customer portal demo: accounts, a deposit to validate, a Standard booking request', async () => {
    expect(first.guestAccounts).toBe(5);
    expect(first.depositDeclarations).toBe(1);
    expect(first.bookingRequests).toBe(1);
    expect(await admin.guestAccount.count({ where: { tenantId: LOME_ID } })).toBe(3);
    expect(await admin.guestAccount.count({ where: { tenantId: JESS_ID } })).toBe(2);
    expect(await admin.guestAccount.count({ where: { tenantId: KPALIME_ID } })).toBe(0);
    const acct = await admin.guestAccount.findFirstOrThrow({
      where: { tenantId: LOME_ID, guestId: seedId(`guest:${LOME_SLUG}:1`) },
    });
    expect(acct.emailVerifiedAt).not.toBeNull();
    expect(acct.passwordHash).toMatch(/^\$argon2id\$/);
    // The pending PORTAL reservation carries the SUBMITTED deposit (30 % of the stay).
    const res = await admin.reservation.findFirstOrThrow({
      where: { id: seedId(`reservation:${LOME_SLUG}:opt-2`) },
      include: { depositDeclarations: true, reservationRooms: true },
    });
    expect([res.status, res.channel]).toEqual(['PENDING', 'PORTAL']);
    expect(res.depositDeclarations).toHaveLength(1);
    const dep = res.depositDeclarations[0]!;
    expect([dep.status, dep.method]).toEqual(['SUBMITTED', 'MIXX']);
    const total = res.reservationRooms.reduce(
      (sum, rr) =>
        sum +
        (rr.dailyPrices as { total?: number }[]).reduce((t, n) => t + Number(n.total ?? 0), 0),
      0,
    );
    expect(dep.amount).toBe(BigInt(Math.floor((total * 30) / 100)));
    // Past, upcoming and in-house stays for the demo accounts of both tenants.
    for (const [slug, n] of [
      [LOME_SLUG, 5],
      [JESS_SLUG, 1],
    ] as const) {
      const statuses = (
        await admin.reservation.findMany({ where: { bookerGuestId: seedId(`guest:${slug}:${n}`) } })
      ).map((r) => r.status);
      expect(statuses).toContain('CHECKED_OUT');
      expect(statuses).toContain('CONFIRMED');
    }
    // « Invoices and payments »: every portal account has an invoice and payments on its stay.
    for (const [slug, numbers] of [
      [LOME_SLUG, [1, 3, 5]],
      [JESS_SLUG, [1, 7]],
    ] as const) {
      for (const n of numbers) {
        const reservations = await admin.reservation.findMany({
          where: { bookerGuestId: seedId(`guest:${slug}:${n}`) },
          select: { id: true },
        });
        const folios = await admin.folio.findMany({
          where: { reservationId: { in: reservations.map((r) => r.id) } },
          select: { id: true, balance: true, invoices: true, folioPayments: true },
        });
        const invoices = folios.flatMap((f) => f.invoices);
        const payments = folios.flatMap((f) => f.folioPayments);
        expect(invoices.length, `${slug} guest ${n} invoices`).toBeGreaterThan(0);
        expect(payments.length, `${slug} guest ${n} payments`).toBeGreaterThan(0);
        // Invoice = what was charged (net + taxes), payments never exceed it.
        for (const inv of invoices) expect(inv.total).toBe(inv.subtotal + inv.taxTotal);
        for (const f of folios) {
          const paid = f.folioPayments.reduce((a, p) => a + p.amount, 0n);
          const charged = f.invoices.reduce((a, i) => a + i.total, 0n);
          expect(f.balance).toBe(charged - paid);
        }
      }
    }
    // The past stay of Essi (Lomé) is invoiced FINAL and fully paid.
    const finalInvoice = await admin.invoice.findFirstOrThrow({
      where: {
        tenantId: LOME_ID,
        kind: 'FINAL',
        folio: { reservation: { bookerGuestId: seedId(`guest:${LOME_SLUG}:5`) } },
      },
    });
    expect(finalInvoice.status).toBe('PAID');
    const req = await admin.bookingRequest.findMany({ where: { tenantId: KPALIME_ID } });
    expect(req).toHaveLength(1);
    expect(req[0]!.phone).toMatch(/^\+228/);
    expect(
      await admin.setting.count({ where: { tenantId: LOME_ID, key: 'portal.deposit_percent' } }),
    ).toBe(1);
  });

  it('stores money as integer XOF amounts', async () => {
    const prices = await admin.planPrice.findMany({ where: { currency: 'XOF' } });
    expect(prices.length).toBeGreaterThanOrEqual(9);
    for (const price of prices) expect(typeof price.amount).toBe('bigint');
    const premiumYearly = await admin.planPrice.findFirstOrThrow({
      where: { planId: seedId('plan:PREMIUM'), billingCycle: 'YEARLY' },
    });
    expect(premiumYearly.amount).toBe((100_000n * 12n * 85n) / 100n);
  });

  it('seeds the CRM demo data: preferences, journal, consents, two companies and one duplicate per tenant', async () => {
    expect(first.guestPreferences).toBe(21); // 7 per tenant
    expect(first.communications).toBe(12); // 4 per tenant
    expect(first.consents).toBe(12); // 4 per tenant
    expect(first.companies).toBe(6);
    for (const tenantId of SEEDED_TENANTS) {
      expect(await admin.company.count({ where: { tenantId } })).toBe(2);
      const companies = await admin.company.findMany({ where: { tenantId } });
      for (const c of companies) {
        expect(typeof c.creditLimit).toBe('bigint');
        expect(c.taxId).toBeTruthy();
        expect(c.conditions).toBeTruthy();
      }
      // The duplicate shares the e-mail and the phone of guest 1 (detectable by the merge screen).
      const dup = await admin.guest.findMany({
        where: { tenantId, tags: { has: 'doublon' } },
      });
      expect(dup).toHaveLength(1);
      const [d] = dup;
      const twins = await admin.guest.findMany({
        where: { tenantId, email: d!.email, id: { not: d!.id } },
      });
      expect(twins).toHaveLength(1);
      expect(twins[0]!.phone).toBe(d!.phone);
      expect(await admin.guest.count({ where: { tenantId, vip: true } })).toBe(1);
    }
    const blacklisted = await admin.guest.findMany({
      where: { tenantId: { in: SEEDED_TENANTS }, isBlacklisted: true },
    });
    expect(blacklisted).toHaveLength(1);
    expect(blacklisted[0]!.blacklistReason).toBeTruthy();
    // Consent history of guest 2 ends with a withdrawal (marketing): latest line wins.
    const latest = await admin.consent.findFirstOrThrow({
      where: { tenantId: LOME_ID, guestId: seedId(`guest:${LOME_SLUG}:2`), purpose: 'MARKETING' },
      orderBy: { at: 'desc' },
    });
    expect(latest.granted).toBe(false);
  });

  it('seeds stock only where the plan includes it: stores, items, recipes, suppliers, one purchase order, minibar', async () => {
    // PREMIUM (Lomé) and MEDIUM (Jess), not STANDARD (Kpalimé)
    expect(first.warehouses).toBe(12);
    expect(first.suppliers).toBe(4);
    expect(first.purchaseOrders).toBe(8); // 1 sent + 3 received per tenant (accounting demo)
    expect(first.inventoryItems).toBe(42); // 21 items x 2 tenants
    expect(first.recipes).toBeGreaterThanOrEqual(8);
    expect(first.minibarTemplates).toBeGreaterThanOrEqual(2);
    expect(await admin.warehouse.count({ where: { tenantId: KPALIME_ID } })).toBe(0);
    expect(await admin.inventoryItem.count({ where: { tenantId: KPALIME_ID } })).toBe(0);
    for (const tenantId of [LOME_ID, JESS_ID]) {
      const kinds = await admin.warehouse.findMany({ where: { tenantId }, select: { kind: true } });
      expect(kinds.map((k) => k.kind).sort()).toEqual([
        'BAR',
        'HOUSEKEEPING',
        'KITCHEN',
        'MAINTENANCE',
        'MINIBAR',
        'STORE',
      ]);
      // Every level equals the sum of its movements, and every cost is an integer (bigint).
      const levels = await admin.stockLevel.findMany({ where: { tenantId } });
      for (const l of levels) {
        const moves = await admin.stockMovement.findMany({
          where: { tenantId, itemId: l.itemId, warehouseId: l.warehouseId },
        });
        const sum = moves.reduce((s, m) => s + Math.round(Number(m.qty) * 1000), 0);
        expect(sum).toBe(Math.round(Number(l.qty) * 1000));
      }
      const items = await admin.inventoryItem.findMany({ where: { tenantId } });
      for (const i of items) expect(typeof i.avgCost).toBe('bigint');
      // A recipe feeds a menu item, in consumption units.
      const recipe = await admin.recipe.findFirstOrThrow({
        where: { tenantId },
        include: { recipeLines: true, menuItems: true },
      });
      expect(recipe.recipeLines.length).toBeGreaterThan(0);
      expect(recipe.menuItems.length).toBe(1);
      const po = await admin.purchaseOrder.findFirstOrThrow({
        where: { tenantId, number: { endsWith: '-00001' } },
        include: { purchaseOrderLines: true },
      });
      expect(po.number).toMatch(/^BC-\d{4}-00001$/);
      expect(po.total).toBe(po.purchaseOrderLines.reduce((s, l) => s + l.amount, 0n));
      // The gap-free sequence continues after the seeded order.
      const seq = await admin.sequence.findFirstOrThrow({
        where: { tenantId, key: 'purchase_order' },
      });
      expect(seq.nextValue).toBeGreaterThanOrEqual(2n);
    }
  });

  it('seeds loyalty only where the plan includes it: program, three tiers, members with a consistent ledger', async () => {
    expect(first.loyaltyPrograms).toBe(2); // PREMIUM (Lomé) and MEDIUM (Jess), not STANDARD
    expect(first.loyaltyTiers).toBe(6);
    expect(first.loyaltyAccounts).toBe(8);
    expect(await admin.loyaltyProgram.count({ where: { tenantId: KPALIME_ID } })).toBe(0);
    for (const tenantId of [LOME_ID, JESS_ID]) {
      const program = await admin.loyaltyProgram.findFirstOrThrow({
        where: { tenantId, isActive: true },
        include: { loyaltyTiers: { orderBy: { minPoints: 'asc' } } },
      });
      expect(program.loyaltyTiers.map((t) => t.code)).toEqual(['SILVER', 'GOLD', 'PLATINUM']);
      expect(program.loyaltyTiers.filter((t) => t.vip).map((t) => t.code)).toEqual(['PLATINUM']);
      const accounts = await admin.loyaltyAccount.findMany({
        where: { programId: program.id },
        include: { loyaltyTransactions: true, tier: true, guest: true },
      });
      for (const a of accounts) {
        expect(a.balance).toBe(a.loyaltyTransactions.reduce((s, t) => s + t.points, 0));
        expect(a.balance).toBeGreaterThanOrEqual(0);
        if (a.tier?.vip) expect(a.guest.vip).toBe(true);
      }
      expect(accounts.map((a) => a.tier?.code ?? null).sort()).toEqual(
        ['GOLD', 'PLATINUM', 'SILVER', null].sort(),
      );
    }
  });

  it('seeds staff and HR only where the plan includes hr.shifts: employees, planning, clock entries, leaves, tasks', async () => {
    // PREMIUM (Lomé) and MEDIUM (Jess), not STANDARD (Kpalimé)
    expect(await admin.shiftTemplate.count({ where: { tenantId: KPALIME_ID } })).toBe(0);
    expect(await admin.staffSchedule.count({ where: { tenantId: KPALIME_ID } })).toBe(0);
    expect(await admin.leave.count({ where: { tenantId: KPALIME_ID } })).toBe(0);
    for (const tenantId of [LOME_ID, JESS_ID]) {
      const employees = await admin.employee.findMany({
        where: { tenantId },
        include: { department: true, therapist: true },
      });
      const codes = new Set(employees.map((e) => e.department?.code));
      for (const code of ['HEB', 'HK', 'RES', 'MAINT', 'SPA']) expect(codes.has(code)).toBe(true);
      // Staff numbers are unique and the spa therapists became HR employees.
      const matricules = employees.map((e) => e.matricule).filter(Boolean);
      expect(new Set(matricules).size).toBe(matricules.length);
      expect(employees.filter((e) => e.therapist)).toHaveLength(3);
      for (const e of employees.filter((x) => x.pinHash)) expect(e.pinHash).toMatch(/^\$argon2/);
      // A published week and a draft week, no schedule outside the department of the employee.
      const published = await admin.staffSchedule.count({
        where: { tenantId, status: 'PUBLISHED' },
      });
      const drafts = await admin.staffSchedule.count({ where: { tenantId, status: 'DRAFT' } });
      expect(published).toBeGreaterThan(40);
      expect(drafts).toBeGreaterThan(10);
      const schedules = await admin.staffSchedule.findMany({
        where: { tenantId },
        include: { employee: true },
      });
      for (const s of schedules) {
        expect(s.endAt.getTime()).toBeGreaterThan(s.startAt.getTime());
        expect(s.departmentId).toBe(s.employee.departmentId);
      }
      // Clock entries: closed, computed, linked to a published shift.
      const entries = await admin.timeEntry.findMany({ where: { tenantId } });
      expect(entries.length).toBeGreaterThan(20);
      for (const e of entries) {
        expect(e.clockOutAt).not.toBeNull();
        expect(e.workedMinutes).toBeGreaterThan(0);
        expect(e.scheduleId).not.toBeNull();
      }
      expect(entries.some((e) => e.lateMinutes > 0)).toBe(true);
      expect(entries.some((e) => e.overtimeMinutes > 0)).toBe(true);
      // Leaves: types configured, one pending request, approved ones carry a decision.
      expect(await admin.leaveType.count({ where: { tenantId } })).toBe(5);
      const leaves = await admin.leave.findMany({ where: { tenantId } });
      expect(leaves.map((l) => l.status).sort()).toEqual(['APPROVED', 'APPROVED', 'REQUESTED']);
      for (const l of leaves)
        expect(l.toDate.getTime()).toBeGreaterThanOrEqual(l.fromDate.getTime());
      // No approved leave overlaps a shift of the same employee.
      for (const l of leaves.filter((x) => x.status === 'APPROVED')) {
        const clash = await admin.staffSchedule.count({
          where: { employeeId: l.employeeId, date: { gte: l.fromDate, lte: l.toDate } },
        });
        expect(clash).toBe(0);
      }
      expect(await admin.task.count({ where: { tenantId } })).toBeGreaterThanOrEqual(4);
    }
  });

  it('seeds spa and activities only where the plan includes them: treatments, therapists, appointments, package', async () => {
    // PREMIUM (Lomé) and MEDIUM (Jess), not STANDARD (Kpalimé)
    expect(first.therapists).toBe(6);
    expect(first.packages).toBe(2);
    expect(first.packageComponents).toBe(4);
    expect(
      await admin.appointment.count({
        where: {
          tenantId: { in: SEEDED_TENANTS },
          id: {
            in: [LOME_SLUG, JESS_SLUG].flatMap((slug) =>
              [1, 2, 3, 4].map((n) => seedId(`appointment:${slug}:${n}`)),
            ),
          },
        },
      }),
    ).toBe(8);
    for (const tenantId of [KPALIME_ID])
      for (const n of [
        await admin.therapist.count({ where: { tenantId } }),
        await admin.appointment.count({ where: { tenantId } }),
        await admin.package.count({ where: { tenantId } }),
        await admin.spaService.count({ where: { tenantId } }),
      ])
        expect(n).toBe(0);
    for (const tenantId of [LOME_ID, JESS_ID]) {
      const services = await admin.spaService.findMany({
        where: { tenantId },
        select: { nameI18n: true, price: true },
      });
      const names = services.map((s) => (s.nameI18n as { fr: string }).fr).join(' | ');
      expect(names).toContain('karité');
      expect(names).toContain('Hammam');
      for (const s of services) expect(typeof s.price).toBe('bigint');
      expect(await admin.treatmentRoom.count({ where: { tenantId } })).toBeGreaterThanOrEqual(2);
      const hammamRooms = await admin.treatmentRoom.count({
        where: { tenantId, capabilities: { has: 'HAMMAM' } },
      });
      expect(hammamRooms).toBeGreaterThan(0);
      const therapists = await admin.therapist.findMany({
        where: { tenantId },
        include: { hours: true },
      });
      expect(therapists).toHaveLength(3);
      for (const t of therapists) expect(t.hours.length).toBeGreaterThanOrEqual(5);
      // The busy range of each appointment includes preparation and cleaning (DB trigger).
      const appts = await admin.appointment.findMany({ where: { tenantId } });
      for (const a of appts) {
        expect(a.blockStartAt!.getTime()).toBe(a.startAt.getTime() - a.prepMin * 60_000);
        expect(a.blockEndAt!.getTime()).toBe(a.endAt.getTime() + a.bufferMin * 60_000);
      }
      const pkg = await admin.package.findFirstOrThrow({
        where: { tenantId, code: 'ESCAPADE' },
        include: { packageComponents: true },
      });
      expect((pkg.nameI18n as { fr: string }).fr).toBe('Escapade bien-être');
      expect(pkg.packageComponents.reduce((s, c) => s + Number(c.revenueShare), 0)).toBeCloseTo(1);
      expect(pkg.packageComponents.find((c) => c.type === 'ROOM_NIGHT')?.qty).toBe(2);
      const acts = await admin.activity.findMany({
        where: { tenantId },
        include: { activitySlots: true },
      });
      const actNames = acts.map((a) => (a.nameI18n as { fr: string }).fr).join(' | ');
      for (const word of ['Womé', 'Akodésséwa', 'lac Togo']) expect(actNames).toContain(word);
      for (const a of acts) expect(a.activitySlots.length).toBeGreaterThan(0);
    }
  });

  it('lets the tenant client see only its own guests (RLS)', async () => {
    const lomeGuests = await runWithTenant(LOME_ID, () => app.guest.findMany());
    const kpalimeGuests = await runWithTenant(KPALIME_ID, () => app.guest.findMany());
    expect(lomeGuests).toHaveLength(11);
    expect(kpalimeGuests).toHaveLength(11);
    expect(lomeGuests.every((g) => g.tenantId === LOME_ID)).toBe(true);
    expect(kpalimeGuests.every((g) => g.tenantId === KPALIME_ID)).toBe(true);

    const kpalimeGuestId = kpalimeGuests[0]?.id;
    expect(kpalimeGuestId).toBeDefined();
    const leaked = await runWithTenant(LOME_ID, () =>
      app.guest.findMany({ where: { id: kpalimeGuestId } }),
    );
    expect(leaked).toHaveLength(0);
  });
});

describe('seeds relative to today (demo-today)', () => {
  it('puts appointments, table bookings, activity bookings, housekeeping and minibar counts around the seed day', async () => {
    const today = seedToday();
    const lower = today.getTime() - 2 * 86_400_000;
    const upper = today.getTime() + 6 * 86_400_000;
    const within = (d: Date) => d.getTime() >= lower && d.getTime() <= upper;
    // The treatments of the last 30 days (analytics activity) are not the showcase ones.
    const appts = await admin.appointment.findMany({
      where: {
        tenantId: LOME_ID,
        id: { in: [1, 2, 3, 4].map((n) => seedId(`appointment:${LOME_SLUG}:${n}`)) },
      },
    });
    expect(appts.length).toBe(4);
    for (const a of appts) expect(within(a.startAt)).toBe(true);
    expect(
      appts.filter(
        (a) => a.startAt.toISOString().slice(0, 10) === today.toISOString().slice(0, 10),
      ),
    ).toHaveLength(2);
    const tables = await admin.tableReservation.findMany({ where: { tenantId: LOME_ID } });
    expect(tables.length).toBeGreaterThanOrEqual(4);
    for (const t of tables) expect(within(t.startAt)).toBe(true);
    expect(tables.some((t) => t.startAt.getTime() < today.getTime() + 86_400_000)).toBe(true);
    const bookings = await admin.activityBooking.findMany({
      where: { tenantId: LOME_ID, status: 'BOOKED' },
      include: { slot: true },
    });
    expect(bookings.length).toBeGreaterThan(0);
    for (const b of bookings) expect(within(b.slot.startAt)).toBe(true);
    const tasks = await admin.hkTask.findMany({ where: { tenantId: LOME_ID, status: 'TODO' } });
    expect(tasks.length).toBeGreaterThan(0);
    const prop = await admin.property.findUniqueOrThrow({
      where: { id: seedId(`property:${LOME_SLUG}`) },
    });
    for (const t of tasks) {
      expect(t.date.toISOString()).toBe(prop.businessDate.toISOString());
      expect(t.assignedToId).not.toBeNull();
    }
    const counts = await admin.minibarCount.findMany({ where: { tenantId: LOME_ID } });
    expect(counts.length).toBeGreaterThan(0);
    for (const c of counts)
      expect(Math.abs(c.countedAt.getTime() - today.getTime())).toBeLessThan(86_400_000);
  });
});

describe('analytics history (demo-analytics)', () => {
  const day = (d: Date) => d.toISOString().slice(0, 10);

  it('closes 12+ months and the year before, for the Premium and Medium hotels only', async () => {
    const today = seedToday();
    for (const tenantId of [LOME_ID, JESS_ID]) {
      const stats = await admin.dailyStatsProperty.findMany({
        where: { tenantId },
        orderBy: { businessDate: 'asc' },
      });
      expect(stats.length).toBeGreaterThanOrEqual(730);
      // History stops the day before the business date; nothing is closed for the open day.
      expect(day(stats.at(-1)!.businessDate)).toBe(day(new Date(today.getTime() - 86_400_000)));
      expect(
        new Set(stats.map((s) => s.businessDate.getUTCFullYear())).size,
      ).toBeGreaterThanOrEqual(2);
      for (const s of stats.slice(0, 400)) {
        expect(s.occupied).toBeLessThanOrEqual(s.available);
        expect(s.revenueTotal).toBeGreaterThanOrEqual(s.revenueRoom);
      }
      const audits = await admin.nightAudit.count({ where: { tenantId, status: 'COMPLETED' } });
      expect(audits).toBeGreaterThanOrEqual(stats.length);
    }
    expect(await admin.dailyStatsProperty.count({ where: { tenantId: KPALIME_ID } })).toBe(0);
  });

  it('plans a weekly report for Hôtel 2 Février with its past sends', async () => {
    const schedules = await admin.reportSchedule.findMany({
      where: { tenantId: { in: SEEDED_TENANTS } },
    });
    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toMatchObject({
      tenantId: LOME_ID,
      frequency: 'WEEKLY',
      weekday: 1,
      isActive: true,
    });
    expect(schedules[0]!.nextRunAt!.getUTCDay()).toBe(1);
    expect(schedules[0]!.nextRunAt!.getTime()).toBeGreaterThan(seedToday().getTime());
    expect(await admin.reportDelivery.count({ where: { scheduleId: schedules[0]!.id } })).toBe(4);
  });

  /** Rooms sold per night, from the unit nights (CONFIRMED, CHECKED_IN, PENDING hold a unit). */
  async function soldOn(tenantId: string, from: string, to: string) {
    const rows = await admin.$queryRaw<{ night: string; rooms: number }[]>`
      SELECT un.night::text AS night, count(*)::int AS rooms
        FROM unit_nights un
        JOIN reservation_rooms rr ON rr.id = un.reservation_room_id
       WHERE un.tenant_id = ${tenantId}::uuid AND rr.status::text IN ('CONFIRMED', 'CHECKED_IN')
         AND un.night BETWEEN ${from}::date AND ${to}::date
       GROUP BY 1`;
    return new Map(rows.map((r) => [r.night, r.rooms]));
  }

  it('gives Hôtel 2 Février a realistic order book: the day in line with the history, decreasing density to J+90', async () => {
    const today = seedToday();
    const at = (n: number) => day(new Date(today.getTime() + n * 86_400_000));
    const sold = await soldOn(LOME_ID, at(0), at(89));
    const available = 58; // 60 rooms, 2 out of order
    const rate = (a: number, b: number) => {
      let rooms = 0;
      for (let n = a; n <= b; n++) rooms += sold.get(at(n)) ?? 0;
      return rooms / ((b - a + 1) * available);
    };
    // Tonight is in line with the closed days (yesterday: ~85-95 %), no vertical drop at the right of the curve.
    const yesterday = await admin.dailyStatsProperty.findFirstOrThrow({
      where: { tenantId: LOME_ID, businessDate: new Date(today.getTime() - 86_400_000) },
    });
    const tonight = sold.get(at(0)) ?? 0;
    expect(Math.abs(tonight - yesterday.occupied)).toBeLessThanOrEqual(12);
    expect(tonight / available).toBeGreaterThan(0.7);
    expect(rate(1, 7)).toBeGreaterThan(0.6);
    expect(rate(1, 7)).toBeLessThan(0.8);
    expect(rate(60, 89)).toBeGreaterThan(0.18);
    expect(rate(60, 89)).toBeLessThan(0.32);
    expect(rate(0, 6)).toBeGreaterThan(rate(14, 20));
    expect(rate(14, 20)).toBeGreaterThan(rate(30, 36));
    expect(rate(30, 36)).toBeGreaterThan(rate(80, 86));
    // Arrivals and departures of the day, stays in house; no unit booked twice (checked above).
    const lines = await admin.reservationRoom.findMany({
      where: { tenantId: LOME_ID, status: { in: ['CONFIRMED', 'CHECKED_IN'] } },
      select: { arrival: true, departure: true, status: true },
    });
    const todayIso = day(today);
    expect(lines.filter((l) => day(l.arrival) === todayIso).length).toBeGreaterThanOrEqual(10);
    expect(
      lines.filter((l) => day(l.departure) === todayIso && l.status === 'CHECKED_IN').length,
    ).toBeGreaterThanOrEqual(10);
    // Reservations are created well before their arrival, spread over time (feeds the pick-up).
    const generated = await admin.reservation.findMany({
      where: { tenantId: LOME_ID, number: { gte: `RES-${todayIso.slice(0, 4)}-001000` } },
      select: { createdAt: true, confirmedAt: true, arrival: true, status: true },
    });
    expect(generated.length).toBeGreaterThan(300);
    expect(generated.every((r) => r.createdAt.getTime() < today.getTime())).toBe(true);
    expect(generated.every((r) => r.createdAt.getTime() < r.arrival.getTime())).toBe(true);
    expect(new Set(generated.map((r) => day(r.createdAt))).size).toBeGreaterThan(60);
    expect(generated.filter((r) => r.status === 'CONFIRMED').length).toBeGreaterThan(250);
  });

  it('feeds the staff performance and the departments over the last 30 days', async () => {
    const today = seedToday();
    const from = new Date(today.getTime() - 30 * 86_400_000);
    for (const tenantId of [LOME_ID, JESS_ID]) {
      const orders = await admin.order.findMany({
        where: { tenantId, status: 'PAID', businessDate: { gte: from, lt: today } },
        select: { waiterId: true, total: true },
      });
      expect(orders.length).toBeGreaterThan(100);
      expect(new Set(orders.map((o) => o.waiterId)).size).toBeGreaterThanOrEqual(2);
      expect(orders.every((o) => o.waiterId !== null && o.total > 0n)).toBe(true);
      const done = await admin.appointment.findMany({
        where: {
          tenantId,
          status: 'COMPLETED',
          settlement: { in: ['ROOM', 'PAID'] },
          businessDate: { gte: from, lt: today },
        },
        select: { therapistId: true },
      });
      expect(done.length).toBeGreaterThan(60);
      expect(new Set(done.map((a) => a.therapistId)).size).toBe(3);
      const tasks = await admin.task.findMany({
        where: { tenantId, status: 'DONE', completedAt: { gte: from, lt: today } },
        select: { assignedToId: true, dueAt: true, completedAt: true },
      });
      expect(new Set(tasks.map((t) => t.assignedToId)).size).toBeGreaterThan(8);
      expect(tasks.some((t) => t.completedAt! > t.dueAt!)).toBe(true); // some are late
      expect(tasks.some((t) => t.completedAt! <= t.dueAt!)).toBe(true);
      const entries = await admin.timeEntry.findMany({
        where: { tenantId, workDate: { gte: from, lt: today } },
      });
      expect(entries.length).toBeGreaterThan(150);
      expect(entries.some((e) => e.lateMinutes > 0)).toBe(true);
      const cleaned = await admin.hkTask.count({
        where: { tenantId, status: { in: ['DONE', 'INSPECTED'] }, date: { gte: from, lt: today } },
      });
      expect(cleaned).toBeGreaterThan(300);
      const resolved = await admin.maintenanceRequest.count({
        where: { tenantId, status: 'RESOLVED', resolvedAt: { gte: from, lt: today } },
      });
      expect(resolved).toBeGreaterThan(5);
      const attended = await admin.activityBooking.count({
        where: { tenantId, status: 'ATTENDED', settlement: { in: ['ROOM', 'PAID'] } },
      });
      expect(attended).toBeGreaterThan(10);
    }
  });
});

describe('seeds: internal messaging (L10b)', () => {
  beforeAll(async () => {
    await runSeeds(admin, SEED_OPTIONS);
  });

  it('seeds department and direct conversations with recent messages, unread for the owner and a bell', async () => {
    for (const tenantId of [LOME_ID, JESS_ID]) {
      const convs = await admin.conversation.findMany({
        where: { tenantId },
        include: { department: true, conversationMembers: true, messages: true },
      });
      const depts = convs.filter((c) => c.type === 'DEPARTMENT');
      expect(depts.map((c) => c.department?.code).sort()).toEqual([
        'HEB',
        'HK',
        'MAINT',
        'RES',
        'SPA',
      ]);
      expect(convs.filter((c) => c.type === 'DIRECT')).toHaveLength(4);
      // Unique keys: one conversation per department and per pair.
      expect(new Set(convs.map((c) => c.uniqueKey)).size).toBe(convs.length);
      for (const c of convs) {
        expect(c.conversationMembers.length).toBeGreaterThanOrEqual(2);
        expect(c.messages.length).toBeGreaterThan(1);
        const newest = Math.max(...c.messages.map((m) => m.createdAt.getTime()));
        // Messages follow the calendar: the last one is at most two days old, never in the future.
        expect(Date.now() - newest).toBeLessThan(3 * 86_400_000);
        expect(newest).toBeLessThanOrEqual(Date.now());
      }
      const owner = await admin.user.findFirstOrThrow({
        where: { tenantId, email: { startsWith: 'owner@' } },
      });
      // Messages the owner has not read: written by somebody else after their last read mark.
      let unread = 0;
      for (const c of convs) {
        const mine = c.conversationMembers.find((m) => m.userId === owner.id);
        if (!mine) continue;
        unread += c.messages.filter(
          (m) => m.senderId !== owner.id && (!mine.lastReadAt || m.createdAt > mine.lastReadAt),
        ).length;
      }
      expect(unread).toBe(7);
      // Attachments: a PDF and a photo, in the files table.
      const withFiles = convs.flatMap((c) => c.messages).filter((m) => m.fileIds.length);
      expect(withFiles).toHaveLength(2);
      const files = await admin.file.findMany({
        where: { id: { in: withFiles.flatMap((m) => m.fileIds) } },
      });
      expect(files.map((f) => f.mime).sort()).toEqual(['application/pdf', 'image/jpeg']);
      const bell = await admin.notification.findMany({ where: { tenantId, userId: owner.id } });
      expect(bell.filter((n) => !n.readAt).length).toBeGreaterThanOrEqual(3);
    }
    // Standard plan without HR file: the owner still talks to the housekeeping agent.
    const kp = await admin.conversation.findMany({ where: { tenantId: KPALIME_ID } });
    expect(kp.map((c) => c.type)).toEqual(['DIRECT']);
  });
});

describe('accounting (demo-accounting, L22a)', () => {
  it('closes the previous month of the Premium and Medium hotels with an export of the same hash', async () => {
    for (const slug of [LOME_SLUG, JESS_SLUG]) {
      const propertyId = seedId(`property:${slug}`);
      const property = await admin.property.findUniqueOrThrow({ where: { id: propertyId } });
      const bd = property.businessDate!;
      const from = new Date(Date.UTC(bd.getUTCFullYear(), bd.getUTCMonth() - 1, 1));
      const closing = await admin.periodClosing.findFirstOrThrow({
        where: { propertyId, periodStart: from },
      });
      expect(closing.action).toBe('CLOSE');
      expect(closing.totalDebit).toBe(closing.totalCredit);
      expect(closing.entryCount).toBeGreaterThan(20);
      const params = (closing.snapshot as unknown as { params: accounting.AccountingParams })
        .params;
      const sources = await accounting.loadAccountingSources(admin as never, {
        propertyId,
        from: from.toISOString().slice(0, 10),
        to: closing.periodEnd.toISOString().slice(0, 10),
        timezone: property.timezone,
        recognition: params.recognition,
      });
      const built = accounting.buildEntries(params, sources);
      expect(built.missing).toEqual([]);
      expect(accounting.entriesHash(built.entries)).toBe(closing.entriesHash);
      const journals = new Set(built.entries.map((e) => e.journal));
      for (const j of ['VT', 'OD', 'CA', 'MX', 'BQ', 'HA']) expect(journals.has(j), j).toBe(true);
      const exp = await admin.accountingExport.findFirstOrThrow({
        where: { closingId: closing.id },
      });
      expect(exp.fileHash).toBe(
        accounting.sha256(accounting.renderCsv(built.entries, 'GENERIC', params.currency)),
      );
    }
    const kpalime = seedId(`tenant:${KPALIME_SLUG}`);
    expect(await admin.ledgerAccount.count({ where: { tenantId: kpalime } })).toBeGreaterThan(20);
    expect(await admin.periodClosing.count({ where: { tenantId: kpalime } })).toBe(0);
  });

  it('receives supplier orders in the closed month (stock movements and levels stay consistent)', async () => {
    for (const slug of [LOME_SLUG, JESS_SLUG]) {
      const tenantId = seedId(`tenant:${slug}`);
      const pos = await admin.purchaseOrder.findMany({
        where: { tenantId, status: 'RECEIVED' },
        include: { purchaseOrderLines: true },
      });
      expect(pos.length).toBe(3);
      for (const po of pos) {
        expect(po.total).toBe(po.purchaseOrderLines.reduce((t, l) => t + l.amount, 0n));
        for (const l of po.purchaseOrderLines) expect(l.receivedQty.toString()).toBe(l.qty.toString());
      }
      const receipts = await admin.goodsReceipt.count({ where: { tenantId } });
      expect(receipts).toBe(3);
    }
  });

  it('declares the same taxes as the entries (EX-52 gap is zero) for the closed month', async () => {
    for (const slug of [LOME_SLUG, JESS_SLUG]) {
      const propertyId = seedId(`property:${slug}`);
      const property = await admin.property.findUniqueOrThrow({ where: { id: propertyId } });
      const bd = property.businessDate!;
      const from = new Date(Date.UTC(bd.getUTCFullYear(), bd.getUTCMonth() - 1, 1));
      const to = new Date(Date.UTC(bd.getUTCFullYear(), bd.getUTCMonth(), 0));
      const closing = await admin.periodClosing.findFirstOrThrow({ where: { propertyId, periodStart: from } });
      const params = (closing.snapshot as unknown as { params: accounting.AccountingParams }).params;
      const sources = await accounting.loadAccountingSources(admin as never, {
        propertyId,
        from: from.toISOString().slice(0, 10),
        to: to.toISOString().slice(0, 10),
        timezone: property.timezone,
        recognition: params.recognition,
      });
      const built = accounting.buildEntries(params, sources);
      const accounts = new Set(Object.values(params.mappings.tax).map((a) => a.code));
      let ledger = 0;
      for (const e of built.entries)
        for (const l of e.lines) if (accounts.has(l.account)) ledger += Number(l.credit - l.debit);
      const stats = await admin.dailyStatsProperty.findMany({
        where: { propertyId, businessDate: { gte: from, lte: to } },
      });
      let report = 0;
      for (const s of stats)
        for (const t of s.taxes as unknown as { amount: number }[]) report += t.amount;
      expect(ledger).toBeGreaterThan(0);
      expect(report).toBe(ledger);
    }
  });

  it('audits every day of the previous month for Kpalimé so that its closing is possible', async () => {
    const propertyId = seedId(`property:${KPALIME_SLUG}`);
    const property = await admin.property.findUniqueOrThrow({ where: { id: propertyId } });
    const bd = property.businessDate!;
    const from = new Date(Date.UTC(bd.getUTCFullYear(), bd.getUTCMonth() - 1, 1));
    const to = new Date(Date.UTC(bd.getUTCFullYear(), bd.getUTCMonth(), 0));
    const audits = await admin.nightAudit.count({
      where: { propertyId, businessDate: { gte: from, lte: to }, lockedAt: { not: null } },
    });
    expect(audits).toBe(to.getUTCDate());
  });
});

describe('imports (demo-imports, L21)', () => {
  it('has one completed and one partially failed guests import in the history of Hôtel 2 Février only', async () => {
    const tenantId = seedId(`tenant:${LOME_SLUG}`);
    const runs = await admin.importRun.findMany({ where: { tenantId }, orderBy: { startedAt: 'asc' } });
    expect(runs).toHaveLength(2);
    const [done, partial] = runs.map((r) => r.totals as unknown as Record<string, number>) as [
      Record<string, number>,
      Record<string, number>,
    ];
    expect(done).toMatchObject({ total: 12, created: 10, updated: 1, skipped: 1, invalid: 0, failed: 0 });
    expect(partial).toMatchObject({ total: 8, created: 4, skipped: 1, invalid: 2, failed: 1 });
    for (const r of runs) {
      const job = await admin.importJob.findUniqueOrThrow({ where: { id: r.jobId } });
      expect(job.status).toBe('COMPLETED');
      expect(await admin.importRow.count({ where: { jobId: job.id } })).toBe(job.rowCount);
    }
    // The report locates the errors without any cell value.
    const report = runs[1]!.report as unknown as { errors: { row: number }[] };
    expect(report.errors.map((e) => e.row)).toEqual([4, 6, 9]);
    expect(JSON.stringify(report)).not.toMatch(/koffi\.mensah|31\/04/);
    // Frozen: a finished import cannot be rewritten.
    await expect(
      admin.importJob.update({ where: { id: runs[0]!.jobId }, data: { status: 'FAILED' } }),
    ).rejects.toThrow();
    await expect(admin.importRun.delete({ where: { id: runs[0]!.id } })).rejects.toThrow();
    for (const other of [KPALIME_SLUG, JESS_SLUG])
      expect(await admin.importRun.count({ where: { tenantId: seedId(`tenant:${other}`) } })).toBe(0);
  });
});

describe('contact form (demo-contact, FIX-9)', () => {
  it('has one NEW and one HANDLED contact message for Hôtel 2 Février only, isolated by RLS', async () => {
    const rows = await admin.contactMessage.findMany({
      where: { tenantId: LOME_ID },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => r.status).sort()).toEqual(['HANDLED', 'NEW']);
    const handled = rows.find((r) => r.status === 'HANDLED')!;
    expect(handled.handledAt).not.toBeNull();
    expect(handled.handledBy).toBe(seedId(`user:${LOME_SLUG}:owner`));
    for (const other of [KPALIME_ID, JESS_ID])
      expect(await admin.contactMessage.count({ where: { tenantId: other } })).toBe(0);
    // The application role only sees its own tenant's messages.
    const seen = await runWithTenant(JESS_ID, () => app.contactMessage.count());
    expect(seen).toBe(0);
    const own = await runWithTenant(LOME_ID, () => app.contactMessage.count());
    expect(own).toBeGreaterThanOrEqual(2);
  });
});
