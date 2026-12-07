import ExcelJS from 'exceljs';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  NotificationChannel,
  NotificationMessage,
  NotificationProvider,
} from '../src/lib/providers/index.js';
import {
  ManualPaymentProvider,
  NoneFiscalInvoiceProvider,
  ProviderRegistry,
} from '../src/lib/providers/index.js';
import { createApp } from '../src/app.js';
import { overrideNotificationDeps } from '../src/modules/notifications/index.js';
import { closeReservationQueues, systemCtx } from '../src/modules/reservations/context.js';
import { runWithTenant } from '@hm/database';
import { dispatchScheduledReports, sendScheduledReport } from '../src/modules/analytics/jobs.js';
import { kpiOf, n1Of, periodsOf, previousOf, shiftYear } from '../src/modules/analytics/kpi.js';
import { nextRun, periodOf } from '../src/modules/analytics/scheduling.js';
import {
  projectDays,
  windowsOf,
  type ForecastDayInput,
} from '../src/modules/analytics/forecast.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';
import { seedLodging, type LodgingSeed } from './helpers/lodging-seed.js';

class FakeEmail implements NotificationProvider {
  readonly name = 'smtp';
  readonly channel: NotificationChannel = 'email';
  readonly sent: NotificationMessage[] = [];
  send(m: NotificationMessage) {
    this.sent.push(m);
    return Promise.resolve({ channel: this.channel, provider: this.name, accepted: true });
  }
}
const mail = new FakeEmail();
const htmls: string[] = [];

let env: TestEnv;
let app: Express;
let P: TenantFixture; // Premium
let M: TenantFixture; // Medium (analytics.advanced, no scheduling)
let S: TenantFixture; // Standard
let X: TenantFixture; // Premium, suspended
let O: TenantFixture; // another tenant
let SP: LodgingSeed;
let tokP: string;
let tokM: string;
let tokS: string;
let tokX: string;
let tokO: string;
let tokDesk: string; // analytics.read only (front desk like)
let tokNoExport: string; // analytics.* but no reports.export
let managerId: string;

const D = '2026-11-12'; // open business date of the fixtures
const PREMIUM = [
  'lodging.core',
  'billing.core',
  'housekeeping',
  'maintenance.preventive',
  'restaurant',
  'analytics.advanced',
  'reports.scheduled',
];

const get = (f: TenantFixture, tok: string, path: string) =>
  request(app)
    .get(`/api/v1/t/analytics${path}`)
    .set('Host', f.host)
    .set('Authorization', `Bearer ${tok}`);
const send = (method: 'post' | 'patch' | 'delete', f: TenantFixture, tok: string, path: string) =>
  request(app)
    [method](`/api/v1/t/analytics${path}`)
    .set('Host', f.host)
    .set('Authorization', `Bearer ${tok}`);

const ok = <R extends { status: number; body: unknown }>(r: R, status = 200): R => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r;
};

const binary = (res: request.Response) => {
  const chunks: Buffer[] = [];
  return new Promise<Buffer>((resolve) => {
    if (Buffer.isBuffer(res.body)) return resolve(res.body);
    resolve(Buffer.from(res.text ?? '', 'utf8'));
    void chunks;
  });
};

async function staffToken(f: TenantFixture, permissions: string[], email?: string) {
  const id = await addUser(env.services.admin, f.tenantId, permissions);
  await env.services.admin.userProperty.create({
    data: { tenantId: f.tenantId, userId: id, propertyId: f.propertyId },
  });
  if (email) await env.services.admin.user.update({ where: { id }, data: { email } });
  return { id, token: await mintToken(env.services.config, { sub: id, tid: f.tenantId }) };
}

/** A closed day as the night audit stores it. */
function closedDay(
  f: TenantFixture,
  date: string,
  v: {
    sold: number;
    available: number;
    room: number;
    total: number;
    dept?: Record<string, number>;
  },
) {
  return env.services.admin.dailyStatsProperty.create({
    data: {
      tenantId: f.tenantId,
      propertyId: f.propertyId,
      businessDate: new Date(date),
      occupied: v.sold,
      available: v.available,
      revenueRoom: BigInt(v.room),
      revenueTotal: BigInt(v.total),
      revenueByDept: v.dept ?? { ROOM: v.room },
      adr: BigInt(v.sold ? Math.round(v.room / v.sold) : 0),
      revpar: BigInt(Math.round(v.room / v.available)),
      paymentsByMethod: [{ method: 'CASH', amount: v.total }],
      paymentsTotal: BigInt(v.total),
      taxes: [{ code: 'TVA', name: 'TVA 18 %', kind: 'VAT', amount: Math.round(v.total * 0.18) }],
      vatTotal: BigInt(Math.round(v.total * 0.18)),
    },
  });
}

let seq = 0;
async function bookNight(
  f: TenantFixture,
  seed: LodgingSeed,
  night: string,
  total: number,
  status: 'CONFIRMED' | 'CHECKED_IN' | 'PENDING',
  opts: { roomId?: string; createdAt?: Date } = {},
) {
  const { admin } = env.services;
  const next = new Date(new Date(night).getTime() + 86_400_000);
  const r = await admin.reservation.create({
    data: {
      tenantId: f.tenantId,
      propertyId: f.propertyId,
      number: `AN-${seq++}-${Math.random().toString(36).slice(2, 7)}`,
      status,
      arrival: new Date(night),
      departure: next,
      ...(opts.createdAt ? { createdAt: opts.createdAt, confirmedAt: opts.createdAt } : {}),
    },
  });
  await admin.reservationRoom.create({
    data: {
      tenantId: f.tenantId,
      propertyId: f.propertyId,
      reservationId: r.id,
      roomTypeId: seed.std,
      ratePlanId: seed.bar,
      ...(opts.roomId ? { roomId: opts.roomId } : {}),
      arrival: new Date(night),
      departure: next,
      adults: 1,
      status,
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
      dailyPrices: [
        {
          date: night,
          rateId: null,
          seasonId: null,
          base: total,
          extraAdultAmount: 0,
          extraChildAmount: 0,
          total,
        },
      ],
    },
  });
}

beforeAll(async () => {
  env = createTestEnv();
  ({ app } = createApp(env.services));
  overrideNotificationDeps({
    providers: new ProviderRegistry({
      name: 'fake-pdf',
      renderHtml: (html: string) => {
        htmls.push(html);
        return Promise.resolve(Buffer.from('%PDF-1.4 fake'));
      },
    })
      .addPayment(new ManualPaymentProvider())
      .addFiscal(new NoneFiscalInvoiceProvider())
      .addNotification(mail),
    storage: {
      put: (i) => Promise.resolve({ key: `t/x/${i.key}`, size: 12 }),
      signedUrl: (k) => Promise.resolve(`https://files.test/${k}?sig=1`),
    },
  });
  const { admin, config } = env.services;
  P = await createTenantFixture(admin, { label: 'anp', features: PREMIUM });
  M = await createTenantFixture(admin, {
    label: 'anm',
    features: ['lodging.core', 'billing.core', 'housekeeping', 'analytics.advanced'],
  });
  S = await createTenantFixture(admin, {
    label: 'ans',
    features: ['lodging.core', 'billing.core'],
  });
  X = await createTenantFixture(admin, {
    label: 'anx',
    features: PREMIUM,
    subscription: 'SUSPENDED',
  });
  O = await createTenantFixture(admin, { label: 'ano', features: PREMIUM });
  SP = await seedLodging(admin, P.tenantId, P.propertyId);
  tokP = await mintToken(config, { sub: P.userId, tid: P.tenantId });
  tokM = await mintToken(config, { sub: M.userId, tid: M.tenantId });
  tokS = await mintToken(config, { sub: S.userId, tid: S.tenantId });
  tokX = await mintToken(config, { sub: X.userId, tid: X.tenantId });
  tokO = await mintToken(config, { sub: O.userId, tid: O.tenantId });
  tokDesk = (await staffToken(P, ['analytics.read'])).token;
  tokNoExport = (await staffToken(P, ['analytics.read', 'analytics.advanced'])).token;
  // A manager who can be a recipient of the scheduled reports.
  const mgr = await staffToken(P, ['analytics.*', 'reports.*'], 'manager@anp.test');
  managerId = mgr.id;

  // Known data set of tenant P: Nov 1..11 2026 closed (2 rooms of 5 sold, 60 000 room revenue),
  // the same days one year earlier (1 room sold, 25 000), plus the previous day Nov 11.
  for (let d = 1; d <= 11; d++) {
    const day = String(d).padStart(2, '0');
    await closedDay(P, `2026-11-${day}`, {
      sold: 2,
      available: 5,
      room: 60_000,
      total: 80_000,
      dept: { ROOM: 60_000, RESTAURANT: 20_000 },
    });
  }
  for (let d = 1; d <= 12; d++) {
    const day = String(d).padStart(2, '0');
    await closedDay(P, `2025-11-${day}`, { sold: 1, available: 5, room: 25_000, total: 25_000 });
  }
  // The open day D: room 301 is out of service; 2 confirmed + 1 checked-in night on the books,
  // one pending reservation (kept apart), prices excluding tax (no tax configured).
  await admin.roomBlock.create({
    data: {
      tenantId: P.tenantId,
      roomId: SP.rooms['301']!,
      fromDate: new Date('2026-11-10'),
      toDate: new Date('2026-11-20'),
      reason: 'MAINTENANCE',
    },
  });
  await bookNight(P, SP, D, 30_000, 'CONFIRMED');
  await bookNight(P, SP, D, 30_000, 'CONFIRMED');
  await bookNight(P, SP, D, 50_000, 'CHECKED_IN');
  await bookNight(P, SP, D, 99_000, 'PENDING');
  // Future nights for the forecast.
  await bookNight(P, SP, '2026-11-13', 30_000, 'CONFIRMED');
  await bookNight(P, SP, '2026-11-13', 30_000, 'PENDING');
});

afterAll(async () => {
  overrideNotificationDeps({});
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

describe('indicator maths (pure)', () => {
  it('computes TO, ADR and RevPAR from sums, rounding half away from zero', () => {
    const k = kpiOf({ sold: 25, available: 59, roomRevenue: 770_000, totalRevenue: 0, days: 12 });
    expect(k.occupancyBp).toBe(4237); // 42.37 %
    expect(k.adr).toBe(30_800);
    expect(k.revpar).toBe(13_051);
    expect(
      kpiOf({ sold: 0, available: 0, roomRevenue: 5, totalRevenue: 0, days: 1 }),
    ).toMatchObject({
      occupancyBp: 0,
      adr: 0,
      revpar: 0,
    });
  });
  it('builds the periods, N-1 and previous period (29 February, month lengths)', () => {
    const p = periodsOf('2026-03-31');
    expect(p.mtd).toEqual({ from: '2026-03-01', to: '2026-03-31' });
    expect(p.ytd.from).toBe('2026-01-01');
    expect(shiftYear('2028-02-29', -1)).toBe('2027-02-28');
    expect(n1Of(p.mtd)).toEqual({ from: '2025-03-01', to: '2025-03-31' });
    // 31 days of March against February: clamped to its length.
    expect(previousOf('mtd', p.mtd)).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(previousOf('day', p.day)).toEqual({ from: '2026-03-30', to: '2026-03-30' });
    expect(previousOf('ytd', p.ytd)).toBeNull();
  });
  it('schedules runs in the property time zone and reports on the right period', () => {
    const rule = {
      frequency: 'WEEKLY' as const,
      weekday: 1,
      sendTime: '07:00',
      timezone: 'Africa/Lome',
    };
    // 2026-12-07 is a Monday.
    expect(nextRun(rule, new Date('2026-12-02T10:00:00Z')).toISOString()).toBe(
      '2026-12-07T07:00:00.000Z',
    );
    expect(nextRun(rule, new Date('2026-12-07T07:00:00Z')).toISOString()).toBe(
      '2026-12-14T07:00:00.000Z',
    );
    expect(
      nextRun({ ...rule, frequency: 'DAILY' }, new Date('2026-12-02T10:00:00Z')).toISOString(),
    ).toBe('2026-12-03T07:00:00.000Z');
    const tokyo = { ...rule, frequency: 'DAILY' as const, timezone: 'Asia/Tokyo' };
    expect(nextRun(tokyo, new Date('2026-12-02T10:00:00Z')).toISOString()).toBe(
      '2026-12-02T22:00:00.000Z',
    );
    expect(periodOf('DAILY', '2026-12-07')).toEqual({ from: '2026-12-06', to: '2026-12-06' });
    expect(periodOf('WEEKLY', '2026-12-07')).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    expect(periodOf('MONTHLY', '2026-12-01')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });
});

describe('dashboard (OP-100)', () => {
  it('estimates the open day and adds it to the closed days (out-of-service room excluded)', async () => {
    const r = ok(await get(P, tokP, '/dashboard')).body;
    expect(r.businessDate).toBe(D);
    expect(r.today.estimated).toBe(true);
    // 5 rooms - 1 out of service = 4 available; 3 nights on the books (pending excluded).
    expect(r.today.occupancy).toEqual({ sold: 3, available: 4, bp: 7500 });
    const day = r.kpis.day;
    expect(day.estimated).toBe(true);
    expect(day.kpi).toMatchObject({
      sold: 3,
      available: 4,
      roomRevenue: 110_000,
      adr: 36_667,
      revpar: 27_500,
    });
    // Previous day = closed Nov 11: 2 / 5, ADR 30 000.
    expect(day.previous.kpi).toMatchObject({
      sold: 2,
      available: 5,
      adr: 30_000,
      occupancyBp: 4000,
    });
    // N-1 of Nov 12 = closed 2025-11-12: 1 / 5, ADR 25 000.
    expect(day.n1.kpi).toMatchObject({ sold: 1, available: 5, adr: 25_000 });
    expect(day.n1.variationBp.adr).toBe(4667); // +46.67 %
    // Month to date: 11 closed days + the estimate.
    const mtd = r.kpis.mtd.kpi;
    expect(mtd).toMatchObject({
      sold: 25,
      available: 59,
      roomRevenue: 770_000,
      adr: 30_800,
      revpar: 13_051,
      occupancyBp: 4237,
    });
    expect(r.kpis.mtd.estimated).toBe(true);
    // Nov 1..11 only exist for N-1 as 12 closed days (1 sold, 5 available, 25 000 each).
    expect(r.kpis.mtd.n1.kpi).toMatchObject({
      sold: 12,
      available: 60,
      roomRevenue: 300_000,
      occupancyBp: 2000,
    });
    expect(r.kpis.mtd.n1.estimated).toBe(false);
    expect(r.kpis.ytd.previous).toBeNull();
  });

  it('shows the revenue of the month by department and the movements of the day', async () => {
    const r = ok(await get(P, tokP, `/dashboard?propertyId=${P.propertyId}`)).body;
    expect(r.month.revenue.byDepartment.RESTAURANT).toBe(220_000);
    expect(r.month.revenue.byDepartment.ROOM).toBe(770_000);
    expect(r.today.revenue.byDepartment.ROOM).toBe(110_000);
    expect(r.today.movements.arrivals).toEqual({ expected: 3, done: 1 });
    expect(r.today.movements.inHouse).toBe(1);
    expect(r.series.daily).toHaveLength(30);
    expect(r.series.monthly).toHaveLength(12);
    expect(r.currency).toBe('XOF');
  });

  it('never estimates a day whose closing is already stored', async () => {
    await closedDay(O, D, { sold: 4, available: 5, room: 120_000, total: 130_000 });
    const r = ok(await get(O, tokO, '/dashboard')).body;
    expect(r.today.estimated).toBe(false);
    expect(r.kpis.day.kpi).toMatchObject({ sold: 4, available: 5, adr: 30_000 });
  });

  it('is open to the Standard plan and refuses a caller without analytics.read', async () => {
    ok(await get(S, tokS, '/dashboard'));
    const { token } = await staffToken(P, ['reservations.read']);
    expect((await get(P, token, '/dashboard')).status).toBe(403);
    ok(await get(P, tokDesk, '/dashboard'));
  });

  it('isolates tenants: another tenant cannot read the property of this one', async () => {
    const cross = await get(O, tokO, `/dashboard?propertyId=${P.propertyId}`);
    expect(cross.status).toBe(404);
    const mine = ok(await get(O, tokO, '/dashboard')).body;
    expect(mine.kpis.mtd.kpi.roomRevenue).not.toBe(770_000);
  });
});

describe('plan gating', () => {
  const adv = `?propertyId=`;
  it('Standard: 402 FEATURE_NOT_IN_PLAN on every advanced route', async () => {
    for (const path of [
      `/departments${adv}${S.propertyId}&from=${D}&to=${D}`,
      `/forecast`,
      `/staff${adv}${S.propertyId}&from=${D}&to=${D}`,
    ]) {
      const r = await get(S, tokS, path);
      expect(r.status, path).toBe(402);
      expect(r.body.code).toBe('FEATURE_NOT_IN_PLAN');
    }
    const rep = await get(
      S,
      tokS,
      `/reports/restaurant?propertyId=${S.propertyId}&from=${D}&to=${D}`,
    );
    expect(rep.status).toBe(402);
    ok(await get(S, tokS, `/reports/kpi?from=2026-11-01&to=2026-11-11`));
  });

  it('Medium: advanced analytics yes, scheduled sends no (402)', async () => {
    ok(await get(M, tokM, `/forecast`));
    const dep = ok(
      await get(M, tokM, `/departments?propertyId=${M.propertyId}&from=2026-11-01&to=${D}`),
    ).body;
    // Only the modules of the plan: housekeeping is in, restaurant / spa / inventory are not.
    expect(dep.available).toEqual(['housekeeping']);
    expect(Object.keys(dep.blocks)).toEqual(['housekeeping']);
    for (const [m, path] of [
      ['get', '/schedules'],
      ['get', '/deliveries'],
    ] as const) {
      const r = await get(M, tokM, path);
      expect(r.status, m + path).toBe(402);
      expect(r.body.code).toBe('FEATURE_NOT_IN_PLAN');
    }
    const create = await send('post', M, tokM, '/schedules').send({
      name: 'x',
      reportKey: 'kpi',
      propertyId: M.propertyId,
      frequency: 'DAILY',
      formats: ['csv'],
      recipientUserIds: [M.userId],
    });
    expect(create.status).toBe(402);
  });

  it('Premium: the catalogue says what the caller can open', async () => {
    const cat = ok(await get(P, tokDesk, '/reports')).body as {
      key: string;
      allowed: boolean;
      reason: string | null;
    }[];
    expect(cat.find((r) => r.key === 'kpi')!.allowed).toBe(true);
    expect(cat.find((r) => r.key === 'forecast')).toMatchObject({
      allowed: false,
      reason: 'permission',
    });
    const prem = ok(await get(P, tokP, '/reports')).body as typeof cat;
    expect(prem.find((r) => r.key === 'staff')!.allowed).toBe(true);
    expect(prem.find((r) => r.key === 'spa')).toMatchObject({ allowed: false, reason: 'plan' });
  });
});

describe('departments, forecast and staff', () => {
  it('computes the maintenance and housekeeping blocks', async () => {
    const { admin } = env.services;
    const room = SP.rooms['101']!;
    const created = new Date('2026-11-03T08:00:00Z');
    await admin.maintenanceRequest.create({
      data: {
        tenantId: P.tenantId,
        propertyId: P.propertyId,
        source: 'STAFF',
        title: 'Fuite',
        priority: 'URGENT',
        status: 'RESOLVED',
        createdAt: created,
        resolvedAt: new Date('2026-11-03T10:00:00Z'),
      },
    });
    await admin.maintenanceRequest.create({
      data: {
        tenantId: P.tenantId,
        propertyId: P.propertyId,
        source: 'STAFF',
        title: 'Clim',
        priority: 'NORMAL',
        status: 'OPEN',
        createdAt: created,
      },
    });
    const agent = await addUser(admin, P.tenantId, ['housekeeping.read']);
    await admin.hkTask.create({
      data: {
        tenantId: P.tenantId,
        propertyId: P.propertyId,
        roomId: room,
        assignedToId: agent,
        date: new Date('2026-11-05'),
        type: 'CLEAN',
        status: 'DONE',
        startedAt: new Date('2026-11-05T09:00:00Z'),
        completedAt: new Date('2026-11-05T09:30:00Z'),
      },
    });
    const r = ok(
      await get(P, tokP, `/departments?propertyId=${P.propertyId}&from=2026-11-01&to=2026-11-11`),
    ).body;
    expect(r.available).toEqual(['restaurant', 'maintenance', 'housekeeping']);
    expect(r.blocks.maintenance).toMatchObject({ open: 1, resolved: 1, avgResolutionMinutes: 120 });
    expect(
      r.blocks.maintenance.byPriority.find((p: { priority: string }) => p.priority === 'URGENT'),
    ).toMatchObject({
      resolved: 1,
      avgResolutionMinutes: 120,
    });
    expect(r.blocks.housekeeping).toMatchObject({ roomsCleaned: 1, avgMinutes: 30, agents: 1 });
    expect(r.blocks.restaurant).toMatchObject({ covers: 0, orders: 0 });
  });

  it('projects = on the books + expected pick-up by lead time (J0, J+30, J+90)', () => {
    const day = (lead: number, o: Partial<ForecastDayInput> = {}): ForecastDayInput => ({
      date: `2026-12-${String(lead + 1).padStart(2, '0')}`,
      leadDays: lead,
      available: 20,
      otb: { rooms: 4, net: 120_000 },
      pending: { rooms: 2, net: 60_000 },
      n1Sold: null,
      n1Otb: null,
      ...o,
    });
    const trailing = { sold: 100, soldN1: null, roomRevenue: 3_000_000 };
    // No last-year history: bookings only, nothing projected.
    const none = projectDays([day(10)], trailing);
    expect(none[0]).toMatchObject({
      basis: 'bookings',
      projectedRooms: 4,
      method: 'none',
      pendingRooms: 2,
    });
    // Default curve (60 days), N-1 level 10, 4 on the books -> gap 6.
    const at = (lead: number) => projectDays([day(lead, { n1Sold: 10, n1Otb: 0 })], trailing)[0]!;
    // J0: the projection is the real figure, nothing added.
    expect(at(0)).toMatchObject({ projectedRooms: 4, basis: 'bookings', method: 'curve' });
    expect(at(0).projectedRevenue).toBe(120_000);
    // J+30: half of the gap (3 rooms at the 30 000 ADR of the bookings).
    expect(at(30)).toMatchObject({ projectedRooms: 7, basis: 'projection' });
    expect(at(30).projectedRevenue).toBe(120_000 + 3 * 30_000);
    // J+90: the whole gap is expected.
    expect(at(90)).toMatchObject({ projectedRooms: 10, basis: 'projection' });
    // The setting moves the curve: full at 30 days -> J+30 fills the gap.
    expect(projectDays([day(30, { n1Sold: 10, n1Otb: 0 })], trailing, 30)[0]!.projectedRooms).toBe(
      10,
    );
    // Already above last year: never reduced.
    expect(projectDays([day(90, { n1Sold: 3, n1Otb: 0 })], trailing)[0]!.projectedRooms).toBe(4);
    // Bounded by the rooms available.
    expect(projectDays([day(90, { n1Sold: 30, n1Otb: 0 })], trailing)[0]!.projectedRooms).toBe(20);
    // The trend scales the N-1 level (+20 % -> 12).
    expect(
      projectDays([day(90, { n1Sold: 10, n1Otb: 0 })], {
        sold: 120,
        soldN1: 100,
        roomRevenue: 3_000_000,
      })[0]!.projectedRooms,
    ).toBe(12);
  });

  it('uses the real N-1 booking curve when reservation dates are known', () => {
    const days: ForecastDayInput[] = Array.from({ length: 7 }, (_, i) => ({
      date: `2026-12-${String(i + 8).padStart(2, '0')}`,
      leadDays: i + 7,
      available: 20,
      otb: { rooms: 4, net: 120_000 },
      pending: { rooms: 0, net: 0 },
      n1Sold: 10,
      n1Otb: 8, // 80 % of the final level was booked at that lead N-1 -> 20 % still to come
    }));
    const out = projectDays(days, { sold: 100, soldN1: 100, roomRevenue: 3_000_000 });
    // gap 6 x 20 % = 1.2 -> 1 room.
    expect(out[0]).toMatchObject({ method: 'pickup', projectedRooms: 5, basis: 'projection' });
    const w = windowsOf(out, [7]);
    expect(w[0]).toMatchObject({ otbRooms: 28, projectedRooms: 35, projectionShareBp: 10_000 });
  });

  it('reports the share of nights really projected, not the nights with a history', () => {
    const mk = (lead: number): ForecastDayInput => ({
      date: `2026-12-${String(lead + 1).padStart(2, '0')}`,
      leadDays: lead,
      available: 10,
      otb: { rooms: 2, net: 60_000 },
      pending: { rooms: 0, net: 0 },
      n1Sold: 5,
      n1Otb: 0,
    });
    const out = projectDays([mk(0), mk(20), mk(40), mk(60)], {
      sold: 100,
      soldN1: 100,
      roomRevenue: 3_000_000,
    });
    expect(out[0]!.basis).toBe('bookings');
    const w = windowsOf(out, [4]);
    expect(w[0]!.projectionShareBp).toBe(7500);
  });

  it('serves the forecast from the reservations on the books (pending separate)', async () => {
    const r = ok(await get(P, tokP, '/forecast?horizon=30')).body;
    expect(r.windows).toHaveLength(1);
    const first = r.days[0];
    expect(first).toMatchObject({
      date: D,
      otbRooms: 3,
      otbRevenue: 110_000,
      pendingRooms: 1,
      available: 4,
    });
    const next = r.days[1];
    expect(next).toMatchObject({ date: '2026-11-13', otbRooms: 1, pendingRooms: 1 });
    // The days of last year exist for 2025-11-12 only: the rest has no trend.
    expect(
      r.days.every(
        (d: { projectedRooms: number; otbRooms: number }) => d.projectedRooms >= d.otbRooms,
      ),
    ).toBe(true);
    expect(r.method.pickup).toContain('OTB');
    // The business date: what is booked is the figure, nothing is projected on top of it.
    expect(first).toMatchObject({ projectedRooms: 3, basis: 'bookings' });
    expect(r.windows[0].projectionShareBp).toBeLessThan(10_000);
  });

  it('keeps the staff performance behind analytics.staff', async () => {
    const q = `?propertyId=${P.propertyId}&from=2026-11-01&to=2026-11-11`;
    expect((await get(P, tokNoExport, `/staff${q}`)).status).toBe(403);
    expect((await get(P, tokDesk, `/staff${q}`)).status).toBe(403);
    const r = ok(await get(P, tokP, `/staff${q}`)).body;
    expect(Array.isArray(r.rows)).toBe(true);
    expect(r.waiters).toEqual([]);
  });
});

describe('exports (OP-104)', () => {
  let q = '';
  beforeAll(() => {
    q = `propertyId=${P.propertyId}&from=2026-11-01&to=2026-11-11`;
  });

  it('CSV: BOM, integer amounts, totals and notes', async () => {
    const res = ok(await get(P, tokP, `/reports/kpi/export?format=csv&${q}`));
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('.csv');
    const text = res.text;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).split('\r\n');
    expect(lines[0]).toContain('Indicateurs');
    expect(text).toContain('2026-11-05;2;5;40.00;30000;12000;60000;80000');
    expect(text).toContain('Total;22;55;40.00;30000;12000;660000;880000');
    expect(text).not.toMatch(/\d\.\d{3,}/);
    const en = ok(await get(P, tokP, `/reports/kpi/export?format=csv&locale=en&${q}`)).text;
    expect(en).toContain('Rooms sold');
    expect(en).toContain('2026-11-05,2,5,40.00,30000,12000,60000,80000');
  });

  it('CSV neutralises formulas typed by users', async () => {
    const { toCsv } = await import('../src/modules/analytics/export.js');
    const out = toCsv({
      key: 'x',
      title: 't',
      subtitle: 's',
      locale: 'fr',
      property: null,
      currency: 'XOF',
      timezone: 'Africa/Lome',
      from: null,
      to: null,
      generatedAt: '2026-11-12T00:00:00.000Z',
      summary: [],
      notes: [],
      sections: [{ columns: [{ label: 'n', type: 'text' }], rows: [['=HYPERLINK("x")'], ['a;b']] }],
    });
    const text = out.body.toString('utf8');
    expect(text).toContain("'=HYPERLINK");
    expect(text).toContain('"a;b"');
  });

  it('Excel: a real workbook with numeric cells', async () => {
    const res = await get(P, tokP, `/reports/revenue/export?format=xlsx&${q}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body as ArrayBuffer);
    expect(wb.worksheets.length).toBe(2);
    const byDay = wb.worksheets[1]!;
    const rows: unknown[][] = [];
    byDay.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
    const header = rows.find((r) => r[0] === 'Date')!;
    expect(header).toContain('Restaurant'.toUpperCase() === 'x' ? '' : 'RESTAURANT');
    const total = rows.find((r) => r[0] === 'Total')!;
    expect(total.at(-1)).toBe(880_000);
    expect(typeof total.at(-1)).toBe('number');
    void binary;
  });

  it('PDF: branded document rendered from the report template', async () => {
    htmls.length = 0;
    const res = await get(P, tokP, `/reports/payments/export?format=pdf&${q}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect(htmls).toHaveLength(1);
    expect(htmls[0]).toContain('Encaissements par moyen de paiement');
    expect(htmls[0]).toContain('Espèces');
    expect(htmls[0]).toMatch(/880\s000\sFCFA/);
  });

  it('PDF: readable dates (5 nov. 2026 / 05/11/2026), the CSV keeps the ISO date', async () => {
    htmls.length = 0;
    await get(P, tokP, `/reports/revenue/export?format=pdf&${q}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(htmls[0]).toContain('1 nov. 2026 - 11 nov. 2026');
    expect(htmls[0]).toContain('01/11/2026');
    expect(htmls[0]).not.toContain('2026-11-01');
    const csv = await get(P, tokP, `/reports/revenue/export?format=csv&${q}`);
    expect(csv.text).toContain('2026-11-01');
    htmls.length = 0;
    await get(P, tokP, `/reports/revenue/export?format=pdf&locale=en&${q}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(htmls[0]).toContain('1 Nov 2026 - 11 Nov 2026');
    expect(htmls[0]).toContain('01/11/2026');
  });

  it('refuses without reports.export, on an unknown report, a missing property and a plan gap', async () => {
    expect((await get(P, tokNoExport, `/reports/kpi/export?format=csv&${q}`)).status).toBe(403);
    expect((await get(P, tokP, `/reports/nope/export?format=csv&${q}`)).status).toBe(422);
    const noProp = await get(P, tokP, `/reports/restaurant/export?format=csv&from=${D}&to=${D}`);
    expect(noProp.status).toBe(422);
    expect((await get(P, tokP, `/reports/spa/export?format=csv&${q}`)).status).toBe(402);
    expect((await get(P, tokP, `/reports/kpi/export?format=docx&${q}`)).status).toBe(422);
    expect(
      (
        await get(
          P,
          tokP,
          `/reports/kpi/export?format=csv&propertyId=${O.propertyId}&from=${D}&to=${D}`,
        )
      ).status,
    ).toBe(404);
  });

  it('keeps exporting on a suspended subscription (read-only) but not planning', async () => {
    const x = await get(X, tokX, `/reports/kpi/export?format=csv&from=2026-11-01&to=2026-11-11`);
    expect(x.status, JSON.stringify(x.body)).toBe(200);
    const plan = await send('post', X, tokX, '/schedules').send({
      name: 'x',
      reportKey: 'kpi',
      propertyId: X.propertyId,
      frequency: 'DAILY',
      formats: ['csv'],
      recipientUserIds: [X.userId],
    });
    expect(plan.status).toBe(402);
    expect(plan.body.code).toBe('SUBSCRIPTION_SUSPENDED');
  });
});

describe('scheduled sends (Premium)', () => {
  let scheduleId = '';
  const body = () => ({
    name: 'Hebdo direction',
    reportKey: 'kpi',
    propertyId: P.propertyId,
    frequency: 'WEEKLY',
    weekday: 1,
    sendTime: '07:00',
    formats: ['csv', 'xlsx', 'pdf'],
    locale: 'fr',
    recipientUserIds: [managerId],
  });

  it('validates the plan: recipients must exist and be allowed to read the report', async () => {
    const notAllowed = await send('post', P, tokP, '/schedules').send({
      ...body(),
      recipientUserIds: [P.userId, (await staffToken(P, ['analytics.read'], 'desk@anp.test')).id],
      reportKey: 'forecast',
    });
    expect(notAllowed.status).toBe(422);
    expect(JSON.stringify(notAllowed.body)).toContain('RECIPIENT_NOT_ALLOWED');
    const weekly = await send('post', P, tokP, '/schedules').send({
      ...body(),
      weekday: undefined,
    });
    expect(weekly.status).toBe(422);
    const stranger = await send('post', P, tokP, '/schedules').send({
      ...body(),
      recipientUserIds: [O.userId],
    });
    expect(stranger.status).toBe(422);
    const denied = await send('post', P, tokDesk, '/schedules').send(body());
    expect(denied.status).toBe(403);
  });

  it('creates, lists, edits and pauses a plan', async () => {
    const created = ok(await send('post', P, tokP, '/schedules').send(body()), 201).body;
    scheduleId = created.id;
    expect(created).toMatchObject({
      frequency: 'WEEKLY',
      weekday: 1,
      formats: ['csv', 'xlsx', 'pdf'],
      isActive: true,
    });
    expect(created.nextRunAt).toBeTruthy();
    expect(new Date(created.nextRunAt).getUTCDay()).toBe(1);
    const list = ok(await get(P, tokP, '/schedules')).body;
    expect(list).toHaveLength(1);
    const edited = ok(
      await send('patch', P, tokP, `/schedules/${scheduleId}`).send({
        sendTime: '08:30',
        frequency: 'DAILY',
      }),
    ).body;
    expect(edited).toMatchObject({ sendTime: '08:30', frequency: 'DAILY', weekday: null });
    ok(await send('patch', P, tokP, `/schedules/${scheduleId}`).send({ isActive: false }));
    const paused = ok(await get(P, tokP, '/schedules')).body[0];
    expect(paused).toMatchObject({ isActive: false, nextRunAt: null });
    ok(await send('patch', P, tokP, `/schedules/${scheduleId}`).send({ isActive: true }));
  });

  it('does not expose the plans of another tenant', async () => {
    expect(
      (await send('patch', O, tokO, `/schedules/${scheduleId}`).send({ name: 'hack' })).status,
    ).toBe(404);
    expect(ok(await get(O, tokO, '/schedules')).body).toEqual([]);
  });

  it('sends the report by e-mail with attachments, once per run, and keeps the history', async () => {
    mail.sent.length = 0;
    const ctx = systemCtx(env.services, P.tenantId);
    const outcome = await runWithTenant(P.tenantId, () =>
      sendScheduledReport(ctx, scheduleId, '2026-11-12'),
    );
    expect(outcome).toBe('sent');
    expect(mail.sent).toHaveLength(1);
    const m = mail.sent[0]!;
    expect(m.to).toBe('manager@anp.test');
    expect(m.subject).toContain('Indicateurs');
    expect(m.attachments?.map((a) => a.filename.split('.').pop()).sort()).toEqual([
      'csv',
      'pdf',
      'xlsx',
    ]);
    const csv = m.attachments!.find((a) => a.filename.endsWith('.csv'))!.content.toString('utf8');
    // Daily plan of 2026-11-12: reports the previous day (closed).
    expect(csv).toContain('2026-11-11;2;5;40.00;30000;12000;60000;80000');
    // Replayed: no second e-mail.
    const again = await runWithTenant(P.tenantId, () =>
      sendScheduledReport(ctx, scheduleId, '2026-11-12'),
    );
    expect(again).toBe('duplicate');
    expect(mail.sent).toHaveLength(1);
    const history = ok(await get(P, tokP, `/deliveries?scheduleId=${scheduleId}`)).body;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      status: 'SENT',
      periodFrom: '2026-11-11',
      periodTo: '2026-11-11',
    });
    expect(history[0].recipients).toEqual([{ userId: managerId, email: 'manager@anp.test' }]);
    expect(history[0].fileIds).toHaveLength(3);
    const url = ok(
      await get(P, tokP, `/deliveries/${history[0].id}/files/${history[0].fileIds[0]}`),
    ).body;
    expect(url.url).toContain('https://files.test/');
    // A plan with sends is deactivated, not deleted (history is kept).
    const del = ok(await send('delete', P, tokP, `/schedules/${scheduleId}`)).body;
    expect(del).toEqual({ deleted: false, deactivated: true });
  });

  it('the dispatcher claims due plans once and skips tenants that lost the feature or are suspended', async () => {
    const { admin } = env.services;
    const plan = ok(
      await send('post', P, tokP, '/schedules').send({
        ...body(),
        name: 'Quotidien',
        frequency: 'DAILY',
      }),
      201,
    ).body;
    await admin.reportSchedule.update({
      where: { id: plan.id },
      data: { nextRunAt: new Date('2026-11-12T07:00:00Z') },
    });
    const at = new Date('2026-11-12T07:05:00Z');
    const first = await dispatchScheduledReports(env.services, at);
    expect(first.enqueued).toContain(plan.id);
    const moved = await admin.reportSchedule.findUniqueOrThrow({ where: { id: plan.id } });
    expect(moved.nextRunAt!.toISOString()).toBe('2026-11-13T07:00:00.000Z');
    const second = await dispatchScheduledReports(env.services, at);
    expect(second.enqueued).not.toContain(plan.id);
  });
});

describe('performance (TR-04): one year of closed days', () => {
  it('serves the dashboard, a year report and the forecast from SQL aggregates in well under 2 s', async () => {
    const { admin } = env.services;
    const F = await createTenantFixture(admin, { label: 'anperf', features: PREMIUM });
    await seedLodging(admin, F.tenantId, F.propertyId);
    const tok = await mintToken(env.services.config, { sub: F.userId, tid: F.tenantId });
    const start = new Date('2025-11-13T00:00:00Z').getTime();
    const rows = Array.from({ length: 730 }, (_, i) => {
      const room = 60_000 + (i % 7) * 10_000;
      return {
        tenantId: F.tenantId,
        propertyId: F.propertyId,
        businessDate: new Date(start + i * 86_400_000),
        occupied: 2 + (i % 3),
        available: 5,
        revenueRoom: BigInt(room),
        revenueTotal: BigInt(room + 20_000),
        revenueByDept: { ROOM: room, RESTAURANT: 20_000 },
        paymentsByMethod: [{ method: 'CASH', amount: room + 20_000 }],
        paymentsTotal: BigInt(room + 20_000),
      };
    });
    await admin.dailyStatsProperty.createMany({ data: rows });
    const timed = async (path: string) => {
      const t0 = performance.now();
      const r = await get(F, tok, path);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return performance.now() - t0;
    };
    await timed('/dashboard'); // warm-up
    const dash = await timed('/dashboard');
    const year = await timed(
      `/reports/kpi?propertyId=${F.propertyId}&from=2026-01-01&to=2026-11-12`,
    );
    const fc = await timed('/forecast?horizon=90');
    for (const ms of [dash, year, fc]) expect(ms).toBeLessThan(2000);
    const body = (await get(F, tok, '/dashboard')).body;
    expect(body.series.monthly).toHaveLength(12);
    expect(body.kpis.ytd.kpi.days).toBe(316);
  });
});
