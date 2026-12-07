import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  ManualPaymentProvider,
  NoneFiscalInvoiceProvider,
  ProviderRegistry,
} from '../src/lib/providers/index.js';
import { overrideNotificationDeps } from '../src/modules/notifications/index.js';
import { closeReservationQueues } from '../src/modules/reservations/index.js';
import {
  overrideGuestNotifier,
  setReservationsClock,
  systemCtx,
} from '../src/modules/reservations/context.js';
import { sendSpaReminders } from '../src/modules/spa/jobs.js';
import { runWithTenant } from '@hm/database';
import { ALLERGY_PREFERENCE_KEY } from '@hm/shared';
import { departmentsFromPermissions } from '../src/realtime/socket.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';
import { seedLodging, type LodgingSeed } from './helpers/lodging-seed.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;
let B: TenantFixture;
let NOFEAT: TenantFixture;
let SUSP: TenantFixture;
let SA: LodgingSeed;
let tokA: string;
let tokB: string;
let tokNoFeat: string;
let tokSusp: string;
let tokDesk: string; // spa.appointments.* only
let tokRecords: string; // + spa.records.read
let tokReader: string; // spa.appointments.read only

const DAY = '2027-03-15'; // Monday, Lomé = UTC
const T = (hhmm: string, day = DAY) => `${day}T${hhmm}:00.000Z`;
let massage: string;
let hammam: string;
const therapists: string[] = [];
const rooms: string[] = [];
let guest: string;
let allergic: string;

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (method: Method, f: TenantFixture, tok: string, path: string) =>
  request(app)
    [method](`/api/v1/t${path}`)
    .set('Host', f.host)
    .set('Authorization', `Bearer ${tok}`);
const spa = (method: Method, path: string, tok = tokA) => call(method, A, tok, `/spa${path}`);
const act = (method: Method, path: string, tok = tokA) =>
  call(method, A, tok, `/activities${path}`);

const ok = <R extends { status: number; body: unknown }>(r: R, status = 200): R => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r;
};

async function staff(tenant: TenantFixture, permissions: string[]) {
  const id = await addUser(env.services.admin, tenant.tenantId, permissions);
  await env.services.admin.userProperty.create({
    data: { tenantId: tenant.tenantId, userId: id, propertyId: tenant.propertyId },
  });
  return mintToken(env.services.config, { sub: id, tid: tenant.tenantId });
}

let seq = 0;
async function mkGuest(extra: Record<string, unknown> = {}) {
  const g = await env.services.admin.guest.create({
    data: {
      tenantId: A.tenantId,
      firstName: 'Ama',
      lastName: `Spa${seq++}`,
      email: `spa${seq}@x.test`,
      phone: '+22890000000',
      ...extra,
    },
  });
  return g.id;
}

async function inHouse(guestId: string, roomNo: '101' | '102' | '103') {
  const { admin } = env.services;
  const r = await admin.reservation.create({
    data: {
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      number: `RES-SPA${Date.now()}${seq++}`,
      status: 'CHECKED_IN',
      arrival: new Date('2026-11-10'),
      departure: new Date('2026-11-20'),
      adults: 1,
      children: 0,
      bookerGuestId: guestId,
    },
  });
  const rr = await admin.reservationRoom.create({
    data: {
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      reservationId: r.id,
      roomTypeId: SA.std,
      roomId: SA.rooms[roomNo]!,
      ratePlanId: SA.bar,
      arrival: new Date('2026-11-10'),
      departure: new Date('2026-11-20'),
      adults: 1,
      children: 0,
      status: 'CHECKED_IN',
      dailyPrices: [],
    },
  });
  await admin.reservationGuest.create({
    data: { tenantId: A.tenantId, reservationRoomId: rr.id, guestId, isPrimary: true },
  });
  const stay = await admin.stay.create({
    data: {
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      reservationRoomId: rr.id,
      checkedInAt: new Date(),
    },
  });
  return stay.id;
}

const book = (startAt: string, extra: Record<string, unknown> = {}, tok = tokA) =>
  spa('post', '/appointments', tok).send({
    propertyId: A.propertyId,
    serviceId: massage,
    guestId: guest,
    startAt,
    ...extra,
  });

beforeAll(async () => {
  env = createTestEnv();
  ({ app } = createApp(env.services));
  const { admin, config } = env.services;
  overrideNotificationDeps({
    providers: new ProviderRegistry({
      name: 'fake-pdf',
      renderHtml: () => Promise.resolve(Buffer.from('%PDF-1.4 fake')),
    })
      .addPayment(new ManualPaymentProvider())
      .addFiscal(new NoneFiscalInvoiceProvider()),
    storage: {
      put: (i) => Promise.resolve({ key: `t/x/${i.key}`, size: 12 }),
      signedUrl: (k) => Promise.resolve(`https://files.test/${k}`),
    },
  });
  overrideGuestNotifier(() => Promise.resolve([]));
  const features = ['lodging.core', 'billing.core', 'spa', 'activities'];
  A = await createTenantFixture(admin, { label: 'sa', features });
  B = await createTenantFixture(admin, { label: 'sb', features });
  NOFEAT = await createTenantFixture(admin, {
    label: 'sn',
    features: ['lodging.core', 'billing.core'],
  });
  SUSP = await createTenantFixture(admin, { label: 'ss', features, subscription: 'SUSPENDED' });
  SA = await seedLodging(admin, A.tenantId, A.propertyId);
  tokA = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  tokNoFeat = await mintToken(config, { sub: NOFEAT.userId, tid: NOFEAT.tenantId });
  tokSusp = await mintToken(config, { sub: SUSP.userId, tid: SUSP.tenantId });
  tokDesk = await staff(A, ['spa.appointments.read', 'spa.appointments.manage']);
  tokRecords = await staff(A, ['spa.appointments.read', 'spa.records.read', 'spa.records.write']);
  tokReader = await staff(A, ['spa.appointments.read']);

  massage = ok(
    await spa('post', '/services').send({
      propertyId: A.propertyId,
      name: { fr: 'Massage au beurre de karité', en: 'Shea butter massage' },
      durationMin: 60,
      prepMin: 15,
      bufferMin: 15,
      price: 25_000,
      allergens: ['karite'],
      preferredTherapistGender: 'F',
    }),
    201,
  ).body.id;
  hammam = ok(
    await spa('post', '/services').send({
      propertyId: A.propertyId,
      name: { fr: 'Hammam' },
      durationMin: 45,
      price: 15_000,
      roomTypeRequired: 'HAMMAM',
    }),
    201,
  ).body.id;
  for (const [firstName, gender] of [
    ['Akossiwa', 'F'],
    ['Kodjo', 'M'],
  ] as const) {
    const t = ok(
      await spa('post', '/therapists').send({
        propertyId: A.propertyId,
        firstName,
        lastName: 'Spa',
        gender,
      }),
      201,
    ).body;
    ok(
      await spa('put', `/therapists/${t.id}/hours`).send({
        hours: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: '09:00', end: '18:00' })),
      }),
    );
    therapists.push(t.id);
  }
  for (const name of ['Baobab', 'Lagune'])
    rooms.push(
      ok(await spa('post', '/rooms').send({ propertyId: A.propertyId, name }), 201).body.id,
    );
  guest = await mkGuest();
  allergic = await mkGuest();
  await admin.guestPreference.create({
    data: {
      tenantId: A.tenantId,
      guestId: allergic,
      key: ALLERGY_PREFERENCE_KEY,
      value: ['karité'],
    },
  });
});

afterAll(async () => {
  setReservationsClock(null);
  overrideGuestNotifier(null);
  overrideNotificationDeps({});
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

describe('spa availability & booking', () => {
  it('proposes slots with a therapist and a room, preferred gender first', async () => {
    const r = ok(
      await spa('get', '/availability').query({
        propertyId: A.propertyId,
        serviceId: massage,
        date: DAY,
      }),
    );
    expect(r.body.timezone).toBe('Africa/Lome');
    const first = r.body.slots[0];
    expect(first.start).toBe(T('09:15'));
    expect(first.localStart).toBe(`${DAY}T09:15`);
    expect(first.therapistGender).toBe('F');
    expect(first.roomId).toBeTruthy();
    // The hammam needs a HAMMAM room: none yet.
    const h = ok(
      await spa('get', '/availability').query({
        propertyId: A.propertyId,
        serviceId: hammam,
        date: DAY,
      }),
    );
    expect(h.body.slots).toHaveLength(0);
  });

  it('only one of two concurrent bookings of the same therapist wins (GiST exclusion)', async () => {
    const send = () =>
      book(T('10:00'), { therapistId: therapists[0], treatmentRoomId: rooms[0] }, tokDesk);
    const [a, b] = await Promise.all([send(), send()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);
    const lost = a.status === 409 ? a : b;
    expect(['SLOT_TAKEN', 'THERAPIST_BUSY', 'ROOM_BUSY']).toContain(
      lost.body.reason ?? lost.body.meta?.reason,
    );
    // Preparation counts: 11:00 + 15 cleaning + 15 prep -> 11:15 for the same therapist is busy.
    const tight = await book(T('11:15'), { therapistId: therapists[0], treatmentRoomId: rooms[1] });
    expect(tight.status).toBe(409);
    ok(await book(T('11:30'), { therapistId: therapists[0], treatmentRoomId: rooms[1] }), 201);
  });

  it('the database refuses an overlapping busy range even without the engine', async () => {
    const { admin } = env.services;
    const s = await admin.appointment.findFirstOrThrow({
      where: { tenantId: A.tenantId, startAt: new Date(T('10:00')), status: 'BOOKED' },
    });
    await expect(
      admin.appointment.create({
        data: {
          tenantId: A.tenantId,
          propertyId: A.propertyId,
          guestId: guest,
          spaServiceId: massage,
          therapistId: s.therapistId,
          treatmentRoomId: rooms[1]!,
          startAt: new Date(T('11:05')),
          endAt: new Date(T('12:05')),
          prepMin: 15,
          bufferMin: 0,
          status: 'BOOKED',
          currency: 'XOF',
        },
      }),
    ).rejects.toThrow();
  });

  it('asks to acknowledge an allergy alert (EX-44)', async () => {
    const r = await book(T('14:00'), { guestId: allergic });
    expect(r.status).toBe(409);
    const meta = r.body.meta ?? r.body;
    expect(meta.reason).toBe('ALERTS');
    const a = ok(await book(T('14:00'), { guestId: allergic, acknowledgeAlerts: true }), 201);
    expect(a.body.allergyAlerts?.length ?? a.body.alerts?.length).toBeGreaterThan(0);
  });

  it('moves an appointment on the planning, checked by the server', async () => {
    const a = ok(await book(T('15:00'), { therapistId: therapists[1] }), 201).body;
    const moved = ok(await spa('post', `/appointments/${a.id}/move`).send({ startAt: T('16:00') }));
    expect(moved.body.startAt).toBe(T('16:00'));
    const outside = await spa('post', `/appointments/${a.id}/move`).send({ startAt: T('17:30') });
    expect(outside.status).toBe(409);
    const plan = ok(await spa('get', '/planning').query({ propertyId: A.propertyId, date: DAY }));
    expect(plan.body.therapists).toHaveLength(2);
    expect(plan.body.appointments.some((x: { id: string }) => x.id === a.id)).toBe(true);
  });

  it('cancels free early, with a fee late; no-show only once started', async () => {
    const early = ok(await book(T('09:15', '2027-03-16')), 201).body;
    const c = ok(
      await spa('post', `/appointments/${early.id}/cancel`).send({
        reason: 'Changement de programme',
      }),
    );
    expect(c.body.status).toBe('CANCELLED');
    expect(c.body.feeAmount ?? 0).toBe(0);

    const late = ok(await book(T('13:00', '2027-03-16')), 201).body;
    setReservationsClock(() => new Date(T('08:00', '2027-03-16')));
    try {
      const waive = await spa('post', `/appointments/${late.id}/cancel`, tokDesk).send({
        reason: 'Geste commercial',
        waiveFee: true,
      });
      expect(waive.status).toBe(403);
      const lc = ok(
        await spa('post', `/appointments/${late.id}/cancel`).send({ reason: 'Annulation tardive' }),
      );
      expect(lc.body.feeAmount).toBe(12_500);
      const ns = ok(await book(T('15:00', '2027-03-16')), 201).body;
      const tooEarly = await spa('post', `/appointments/${ns.id}/no-show`).send({});
      expect(tooEarly.status).toBe(409);
      setReservationsClock(() => new Date(T('15:30', '2027-03-16')));
      const done = ok(await spa('post', `/appointments/${ns.id}/no-show`).send({}));
      expect(done.body.status).toBe('NO_SHOW');
      expect(done.body.feeAmount).toBe(25_000);
    } finally {
      setReservationsClock(null);
    }
  });
});

describe('spa settlement', () => {
  it('charges a completed treatment to the room once, then reverses it', async () => {
    const g = await mkGuest();
    const stayId = await inHouse(g, '101');
    const a = ok(await book(T('09:15', '2027-03-17'), { guestId: g }), 201).body;
    expect(a.stayId).toBe(stayId);
    const early = await spa('post', `/appointments/${a.id}/charge-room`).send({});
    expect(early.status).toBe(409);
    ok(await spa('post', `/appointments/${a.id}/status`).send({ status: 'COMPLETED' }));
    const c1 = ok(await spa('post', `/appointments/${a.id}/charge-room`).send({}));
    const c2 = ok(await spa('post', `/appointments/${a.id}/charge-room`).send({}));
    expect(c2.body.alreadyCharged).toBe(true);
    const lines = await env.services.admin.folioLine.findMany({
      where: { tenantId: A.tenantId, sourceId: a.id, sourceType: 'spa_appointment' },
    });
    expect(lines).toHaveLength(1);
    expect(Number(lines[0]!.amount)).toBe(25_000);
    expect(c1.body.appointment.settlement).toBe('ROOM');

    // Immutable once settled: no move, no second charge as payment.
    const mv = await spa('post', `/appointments/${a.id}/move`).send({
      startAt: T('12:00', '2027-03-17'),
    });
    expect(mv.status).toBe(409);
    await expect(
      env.services.admin.appointment.update({ where: { id: a.id }, data: { price: 1n } }),
    ).rejects.toThrow();

    const denied = await spa('post', `/appointments/${a.id}/reverse`, tokDesk).send({
      reason: 'Erreur de saisie',
    });
    expect(denied.status).toBe(403);
    const rev = ok(
      await spa('post', `/appointments/${a.id}/reverse`).send({ reason: 'Erreur de saisie' }),
    );
    expect(rev.body.reversedAt).toBeTruthy();
    const after = await env.services.admin.folioLine.findMany({
      where: { tenantId: A.tenantId, OR: [{ sourceId: a.id }, { reversalOfId: lines[0]!.id }] },
    });
    expect(after.length).toBe(2);
  });

  it('pays a treatment immediately (idempotent)', async () => {
    const g = await mkGuest();
    const a = ok(await book(T('09:15', '2027-03-18'), { guestId: g }), 201).body;
    ok(await spa('post', `/appointments/${a.id}/status`).send({ status: 'COMPLETED' }));
    const p1 = ok(
      await spa('post', `/appointments/${a.id}/pay`).send({
        payments: [{ method: 'CARD', amount: 25_000 }],
      }),
    );
    expect(p1.body.appointment.settlement).toBe('PAID');
    const p2 = ok(
      await spa('post', `/appointments/${a.id}/pay`).send({
        payments: [{ method: 'CARD', amount: 25_000 }],
      }),
    );
    expect(p2.body.appointment.settledAt).toBe(p1.body.appointment.settledAt);
    expect(p2.body.alreadySettled).toBe(true);
  });
});

describe('treatment records (spa.records.read)', () => {
  it('writes notes during the treatment and restricts / audits the reading', async () => {
    const g = await mkGuest();
    const a = ok(await book(T('09:15', '2027-03-19'), { guestId: g }), 201).body;
    ok(await spa('post', `/appointments/${a.id}/status`).send({ status: 'IN_PROGRESS' }));
    const denied = await spa('put', `/appointments/${a.id}/record`, tokDesk).send({
      therapistNotes: 'x',
    });
    expect(denied.status).toBe(403);
    ok(
      await spa('put', `/appointments/${a.id}/record`, tokRecords).send({
        therapistNotes: 'Tensions cervicales',
        contraindications: 'Éviter les huiles essentielles',
      }),
    );
    const forbidden = await spa('get', '/records', tokReader).query({ guestId: g });
    expect(forbidden.status).toBe(403);
    const r = ok(await spa('get', '/records', tokRecords).query({ guestId: g }));
    expect(r.body.items[0].therapistNotes).toBe('Tensions cervicales');
    // The audit entry is written once the response is sent.
    let audit = 0;
    for (let i = 0; i < 50 && !audit; i++) {
      audit = await env.services.admin.auditLog.count({
        where: { tenantId: A.tenantId, action: 'spa.records.read' },
      });
      if (!audit) await new Promise((r) => setTimeout(r, 50));
    }
    expect(audit).toBeGreaterThan(0);
    const written = await env.services.admin.auditLog.findFirst({
      where: { tenantId: A.tenantId, action: 'spa.records.create' },
    });
    expect(JSON.stringify(written)).not.toContain('Tensions');
    // A later booking of that client raises the recorded contra-indication, hidden without the right.
    const alert = await book(T('10:00', '2027-03-26'), { guestId: g }, tokDesk);
    expect(alert.status).toBe(409);
    const recorded = alert.body.meta.alerts.find(
      (x: { kind: string }) => x.kind === 'RECORDED_CONTRAINDICATION',
    );
    expect(recorded.restricted).toBe(true);
    expect(recorded.detail).toBeUndefined();
  });
});

describe('packages', () => {
  let pkgId: string;
  it('validates shares and books a package: reservation + treatment rights + split revenue', async () => {
    const bad = await spa('post', '/packages').send({
      propertyId: A.propertyId,
      name: { fr: 'Mauvais' },
      price: 100_000,
      roomTypeId: SA.std,
      ratePlanId: SA.bar,
      components: [{ type: 'ROOM_NIGHT', qty: 2, revenueShare: 0.5 }],
    });
    expect(bad.status).toBe(422);
    pkgId = ok(
      await spa('post', '/packages').send({
        propertyId: A.propertyId,
        code: 'ESCAPADE',
        name: { fr: 'Escapade bien-être' },
        price: 85_000,
        roomTypeId: SA.std,
        ratePlanId: SA.bar,
        components: [
          { type: 'ROOM_NIGHT', qty: 2, revenueShare: 0.7 },
          { type: 'SPA', refId: massage, qty: 1, revenueShare: 0.3 },
        ],
      }),
      201,
    ).body.id;
    const g = await mkGuest();
    const r = ok(
      await spa('post', `/packages/${pkgId}/book`).send({
        guestId: g,
        arrival: '2027-03-22',
        adults: 2,
      }),
      201,
    );
    const booking = r.body.booking;
    expect(booking.price).toBe(85_000);
    const spaRight = booking.entitlements.find((e: { type: string }) => e.type === 'SPA');
    expect(spaRight.amount).toBe(25_500);
    expect(booking.entitlements.find((e: { type: string }) => e.type === 'ROOM_NIGHT').amount).toBe(
      59_500,
    );
    const pkgLine = await env.services.admin.folioLine.findFirst({
      where: { tenantId: A.tenantId, sourceType: 'package_component', sourceId: spaRight.id },
    });
    expect(pkgLine).toBeTruthy();

    // The right covers one massage: price 0, settled as PACKAGE when completed.
    const a = ok(
      await book(T('09:15', '2027-03-23'), { guestId: g, packageEntitlementId: spaRight.id }),
      201,
    ).body;
    expect(a.price).toBe(0);
    const twice = await book(T('14:00', '2027-03-23'), {
      guestId: g,
      packageEntitlementId: spaRight.id,
    });
    expect(twice.status).toBe(409);
    // Cancelling the appointment gives the right back; the package can then be cancelled.
    ok(
      await spa('post', `/appointments/${a.id}/cancel`).send({
        reason: 'Le client préfère plus tard',
      }),
    );
    const after = ok(await spa('get', `/package-bookings/${booking.id}`)).body;
    expect(after.entitlements.find((e: { type: string }) => e.type === 'SPA').used).toBe(0);
    const cancelled = ok(
      await spa('post', `/package-bookings/${booking.id}/cancel`).send({
        reason: 'Annulation client',
        reasonCode: 'GUEST_REQUEST',
      }),
    );
    expect(cancelled.body.status).toBe('CANCELLED');
    const reversal = await env.services.admin.folioLine.count({
      where: { tenantId: A.tenantId, reversalOfId: pkgLine!.id },
    });
    expect(reversal).toBe(1);
  });
});

describe('activities', () => {
  let activityId: string;
  let slotId: string;
  it('books places under a locked capacity counter (concurrent bookings)', async () => {
    activityId = ok(
      await act('post', '/').send({
        propertyId: A.propertyId,
        name: { fr: 'Pirogue sur le lac Togo' },
        category: 'EXCURSION',
        pricePerPerson: 10_000,
        capacity: 3,
        durationMin: 180,
      }),
      201,
    ).body.id;
    slotId = ok(
      await act('post', `/${activityId}/slots`).send({ startAt: T('08:00', '2027-03-20') }),
      201,
    ).body.id;
    const g1 = await mkGuest();
    const g2 = await mkGuest();
    const [a, b] = await Promise.all([
      act('post', '/bookings').send({ slotId, guestId: g1, participants: 2 }),
      act('post', '/bookings').send({ slotId, guestId: g2, participants: 2 }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const lost = a.status === 409 ? a : b;
    expect(lost.body.meta?.reason ?? lost.body.reason).toBe('SLOT_FULL');
    const slot = await env.services.admin.activitySlot.findUniqueOrThrow({ where: { id: slotId } });
    expect(slot.booked).toBe(2);
    const won = (a.status === 201 ? a : b).body;
    expect(won.amount).toBe(20_000);
    // The list gives the start in the time zone of the establishment.
    const listed = ok(await act('get', '/bookings').query({ propertyId: A.propertyId })).body;
    expect(listed.timezone).toEqual(expect.any(String));
    expect(listed.items.find((x: { id: string }) => x.id === won.id).localStart).toBe(
      '2027-03-20T08:00',
    );

    // Payment then cancellation: places released, payment reversed.
    ok(
      await act('post', `/bookings/${won.id}/pay`).send({
        payments: [{ method: 'CARD', amount: 20_000 }],
      }),
    );
    const c = ok(
      await act('post', `/bookings/${won.id}/cancel`).send({ reason: 'Météo défavorable' }),
    );
    expect(c.body.status).toBe('CANCELLED');
    const s2 = await env.services.admin.activitySlot.findUniqueOrThrow({ where: { id: slotId } });
    expect(s2.booked).toBe(0);
    const rev = await env.services.admin.folioLine.count({
      where: {
        tenantId: A.tenantId,
        reversalOfId: { not: null },
        folioId: won.folioId ?? c.body.folioId,
      },
    });
    expect(rev).toBeGreaterThan(0);
    const list = ok(
      await act('get', '/slots').query({
        propertyId: A.propertyId,
        from: '2027-03-20',
        to: '2027-03-20',
      }),
    );
    expect(list.body.items[0].remaining).toBe(3);
  });

  it('reports participants and spa revenue / occupancy', async () => {
    const rev = ok(
      await spa('get', '/reports/revenue').query({
        propertyId: A.propertyId,
        from: '2026-11-01',
        to: '2026-12-31',
      }),
    );
    expect(rev.body.total).toBeGreaterThanOrEqual(25_000);
    expect(rev.body.byTherapist.length).toBeGreaterThan(0);
    const occ = ok(
      await spa('get', '/reports/occupancy').query({
        propertyId: A.propertyId,
        from: DAY,
        to: DAY,
      }),
    );
    expect(occ.body.therapists[0].availableMin).toBe(540);
    expect(occ.body.therapistRate).toBeGreaterThan(0);
    const ar = ok(
      await act('get', '/reports').query({
        propertyId: A.propertyId,
        from: '2027-03-01',
        to: '2027-03-31',
      }),
    );
    expect(ar.body).toHaveProperty('participants');
  });
});

describe('reminders job', () => {
  it('sends each spa reminder once through the notifications module', async () => {
    const sent: unknown[] = [];
    overrideGuestNotifier((_s, input) => {
      sent.push(input);
      return Promise.resolve([]);
    });
    try {
      const a = ok(await book(T('09:15', '2027-03-24')), 201).body;
      const at = new Date(T('12:00', '2027-03-23'));
      const run = () =>
        runWithTenant(A.tenantId, () => sendSpaReminders(systemCtx(env.services, A.tenantId), at));
      await run();
      await run();
      const mine = sent.filter((x) =>
        (x as { idempotencyKey: string }).idempotencyKey.includes(a.id),
      );
      expect(mine).toHaveLength(1);
      expect((mine[0] as { templateCode: string }).templateCode).toBe('spa_appointment_reminder');
    } finally {
      overrideGuestNotifier(() => Promise.resolve([]));
    }
  });
});

describe('spa isolation and gating', () => {
  it('does not leak across tenants', async () => {
    const a = ok(await book(T('16:30', '2027-03-19')), 201).body;
    const r = await call('get', B, tokB, `/spa/appointments/${a.id}`);
    expect(r.status).toBe(404);
    const list = ok(await call('get', B, tokB, '/spa/services').query({}));
    expect(list.body.items).toHaveLength(0);
    const cross = await call('post', B, tokB, '/spa/appointments').send({
      propertyId: A.propertyId,
      serviceId: massage,
      guestId: guest,
      startAt: T('10:00', '2027-03-19'),
    });
    expect([403, 404]).toContain(cross.status);
  });

  it('refuses without permission, without the feature, and writes when suspended', async () => {
    const r = await spa('post', '/services', tokReader).send({
      propertyId: A.propertyId,
      name: { fr: 'X' },
      durationMin: 30,
      price: 1,
    });
    expect(r.status).toBe(403);
    const bk = await act('post', '/bookings', tokReader).send({
      slotId: rooms[0],
      guestId: guest,
      participants: 1,
    });
    expect(bk.status).toBe(403);
    const nf = await call('get', NOFEAT, tokNoFeat, '/spa/services');
    expect(nf.status).toBe(402);
    expect(nf.body.code).toBe('FEATURE_NOT_IN_PLAN');
    const na = await call('get', NOFEAT, tokNoFeat, '/activities/').query({});
    expect(na.status).toBe(402);
    const susp = await call('post', SUSP, tokSusp, '/spa/rooms').send({
      propertyId: SUSP.propertyId,
      name: 'X',
    });
    expect(susp.status).toBe(402);
    expect(susp.body.code).toBe('SUBSCRIPTION_SUSPENDED');
  });

  it('joins the spa / activities realtime rooms from permissions', () => {
    expect(departmentsFromPermissions(['spa.appointments.read', 'activities.read'])).toEqual(
      expect.arrayContaining(['SPA', 'ACTIVITIES']),
    );
    expect(departmentsFromPermissions(['spa.records.read'])).not.toContain('SPA');
  });
});
