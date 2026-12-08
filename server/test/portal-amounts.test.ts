import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { overrideAuthMailer, type AuthMessage } from '../src/modules/auth/index.js';
import { setCaptchaVerifier } from '../src/modules/signup/captcha.js';
import {
  closeReservationQueues,
  overrideGuestNotifier,
  setReservationsClock,
} from '../src/modules/reservations/index.js';
import { bearer, captureMail, tokenFrom } from './helpers/auth.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { createTenantFixture, type TenantFixture } from './helpers/fixtures.js';
import { computeTaxes } from '../src/modules/folio/index.js';
import { seedLodging, type LodgingSeed } from './helpers/lodging-seed.js';

let env: TestEnv;
let app: Express;
/** Medium plan: online booking. */
let A: TenantFixture;
let SA: LodgingSeed;
let tokDesk: string;
let mail: AuthMessage[];

const GUEST_PW = 'Plage-Lome-2026';
const P = '/api/v1/portal';
const T = '/api/v1/t';
const BD = '2026-11-12';
const day = (n: number) => new Date(Date.parse(BD) + n * 86_400_000).toISOString().slice(0, 10);
let seq = 0;

const portal = (method: 'get' | 'post', path: string, tok?: string) => {
  const r = request(app)[method](`${P}${path}`).set('Host', A.host);
  return tok ? r.set(bearer(tok)) : r;
};
const desk = (method: 'get' | 'post', path: string) =>
  request(app)[method](`${T}${path}`).set('Host', A.host).set(bearer(tokDesk));

beforeAll(async () => {
  setReservationsClock(() => new Date(`${BD}T10:00:00Z`));
  env = createTestEnv();
  ({ app } = createApp(env.services));
  const { admin, config } = env.services;
  mail = captureMail();
  overrideGuestNotifier(() => Promise.resolve([]));
  A = await createTenantFixture(admin, {
    label: 'pam',
    features: ['lodging.core', 'billing.core', 'portal.booking'],
  });
  SA = await seedLodging(admin, A.tenantId, A.propertyId);
  await admin.lookupValue.create({
    data: {
      tenantId: A.tenantId,
      listKey: 'reservation_source',
      code: 'PORTAL',
      labelI18n: { fr: 'Portail', en: 'Portal' },
    },
  });
  // Togo-like lodging taxes: 18 % VAT added on the net + a fixed tourist tax per person and night.
  await admin.tax.create({
    data: {
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      code: 'TVA18',
      name: 'TVA 18 %',
      type: 'PERCENT',
      value: '18',
      inclusive: false,
      appliesTo: ['LODGING', 'FOLIO'],
    },
  });
  await admin.tax.create({
    data: {
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      code: 'TAXE_SEJOUR',
      name: 'Taxe de séjour',
      type: 'FIXED_PER_PERSON_NIGHT',
      value: '1000',
      inclusive: false,
      appliesTo: ['LODGING'],
    },
  });
  tokDesk = await mintToken(config, { sub: A.userId, tid: A.tenantId });
});

afterAll(async () => {
  overrideAuthMailer(null);
  overrideGuestNotifier(null);
  setCaptchaVerifier(null);
  setReservationsClock(null);
  await closeReservationQueues(env.services);
  await env?.close();
});

describe('one amount from quote to folio payment', () => {
  it('quote total = stored total = deposit base = staff view = folio payment', async () => {
    const arrival = day(30);
    const departure = day(32);
    // 2 nights x 30 000 = 60 000 + TVA 18 % (10 800) + 2 persons x 2 nights x 1 000 = 74 800.
    const quote = await portal('get', '/site/availability').query({
      propertyId: A.propertyId,
      arrival,
      departure,
      adults: 2,
    });
    expect(quote.status, JSON.stringify(quote.body)).toBe(200);
    const std = quote.body.items.find((i: { roomTypeId: string }) => i.roomTypeId === SA.std);
    const plan = std.ratePlans.find((p: { name: string }) => p.name === 'Best available');
    expect(plan).toMatchObject({ total: 74800, subtotal: 60000, taxTotal: 14800 });
    expect(plan.taxes.map((t: { code: string; amount: number }) => [t.code, t.amount])).toEqual(
      expect.arrayContaining([
        ['TVA18', 10800],
        ['TAXE_SEJOUR', 4000],
      ]),
    );
    // 30 % of what the guest is shown, announced by the server
    expect(plan.depositAmount).toBe(22440);

    const res = await portal('post', '/bookings')
      .set('Idempotency-Key', `amt-${Date.now()}-${seq++}`)
      .send({
        propertyId: A.propertyId,
        arrival,
        departure,
        rooms: [{ roomTypeId: SA.std, ratePlanId: plan.ratePlanId, adults: 2, children: 0 }],
        guest: { firstName: 'Kofi', lastName: 'Mensah', email: `kofi${Date.now()}@guest.test` },
        payment: { mode: 'DEPOSIT', deposit: { method: 'MIXX', reference: 'MX-AMT-1' } },
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.reservation).toMatchObject({
      total: plan.total,
      subtotal: 60000,
      taxTotal: 14800,
    });
    expect(res.body.deposit.amount).toBe(plan.depositAmount);

    // staff reservation view
    const staff = await desk('get', `/reservations/${res.body.reservation.id}`);
    expect(staff.status, JSON.stringify(staff.body)).toBe(200);
    expect(staff.body).toMatchObject({ total: plan.total, roomTotal: 60000, taxTotal: 14800 });

    // staff reservation list: same gross total as the detail
    const list = await desk('get', `/reservations?propertyId=${A.propertyId}&limit=100`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const listed = list.body.items.find((i: { id: string }) => i.id === res.body.reservation.id);
    expect(listed).toMatchObject({ total: plan.total, taxTotal: 14800 });

    // staff portal queue
    const queue = await desk('get', '/portal/bookings');
    const row = queue.body.items.find((i: { id: string }) => i.id === res.body.reservation.id);
    expect(row.total).toBe(plan.total);
    expect(row.deposits[0].amount).toBe(plan.depositAmount);

    // validation, then payment on the folio
    const ok = await desk('post', `/portal/deposits/${res.body.deposit.id}/approve`);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const pay = await env.services.admin.folioPayment.findFirstOrThrow({
      where: { reference: 'MX-AMT-1' },
    });
    expect(Number(pay.amount)).toBe(plan.depositAmount);
    const folio = await desk('get', `/folios/${pay.folioId}`);
    expect(folio.status, JSON.stringify(folio.body)).toBe(200);
    expect(folio.body.balance).toBe(-plan.depositAmount);

    // what the folio will charge for the nights equals the quote (same tax rules)
    const taxes = (
      await env.services.admin.tax.findMany({ where: { propertyId: A.propertyId } })
    ).map((t) => ({
      id: t.id,
      code: t.code,
      name: t.name,
      type: t.type,
      value: t.value.toString(),
      inclusive: t.inclusive,
    }));
    const night = computeTaxes(30_000n, taxes, { persons: 2, withFixed: true });
    expect(Number(night.total) * 2).toBe(plan.total);
  });

  it('refuses a deposit on a CONFIRMED stay once the percentage is paid, and hides the action', async () => {
    const email = `ama${Date.now()}@guest.test`;
    const reg = await portal('post', '/auth/register').send({
      email,
      password: GUEST_PW,
      firstName: 'Ama',
      lastName: 'Kodjo',
    });
    expect(reg.status).toBe(202);
    await portal('post', '/auth/verify-email').send({
      token: tokenFrom(mail, 'guest_email_verification'),
    });
    const login = await portal('post', '/auth/login').send({ email, password: GUEST_PW });
    const tok = login.body.accessToken as string;
    const res = await portal('post', '/bookings', tok)
      .set('Idempotency-Key', `amt-${Date.now()}-${seq++}`)
      .send({
        propertyId: A.propertyId,
        arrival: day(40),
        departure: day(42),
        rooms: [{ roomTypeId: SA.std, adults: 2, children: 0 }],
        payment: { mode: 'DEPOSIT', deposit: { method: 'MIXX', reference: 'MX-AMT-2' } },
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.reservation.id as string;
    // PENDING with an open declaration: nothing more to declare
    const pending = await portal('get', `/me/reservations/${id}`, tok);
    expect(pending.body).toMatchObject({
      status: 'PENDING',
      total: 74800,
      canDeclareDeposit: false,
    });
    expect((await desk('post', `/portal/deposits/${res.body.deposit.id}/approve`)).status).toBe(
      200,
    );

    const confirmed = await portal('get', `/me/reservations/${id}`, tok);
    expect(confirmed.body).toMatchObject({
      status: 'CONFIRMED',
      total: 74800,
      depositDue: 0,
      canDeclareDeposit: false,
    });
    const again = await portal('post', `/me/reservations/${id}/deposits`, tok)
      .set('Idempotency-Key', `amt-${Date.now()}-${seq++}`)
      .send({ method: 'MIXX', reference: 'MX-AMT-3' });
    expect(again.status, JSON.stringify(again.body)).toBe(409);
  });

  it('prices the optional services in the quote, stores them and posts them on the folio at confirmation', async () => {
    const admin = env.services.admin;
    await admin.setting.create({
      data: {
        tenantId: A.tenantId,
        scope: 'TENANT',
        scopeId: A.tenantId,
        key: 'portal.booking_extras',
        value: [
          {
            code: 'BREAKFAST',
            label: { fr: 'Petit-déjeuner', en: 'Breakfast' },
            price: 3000,
            unit: 'PERSON_NIGHT',
            departmentCode: 'RES',
          },
          { code: 'AIRPORT', label: { fr: 'Transfert aéroport' }, price: 15000, unit: 'STAY' },
          { code: 'NOTE_ONLY', label: { fr: 'Fleurs en chambre' } },
        ],
      },
    });
    try {
      const arrival = day(50);
      const departure = day(52);
      const opts = await portal('get', '/site/availability').query({
        propertyId: A.propertyId,
        arrival,
        departure,
        adults: 2,
      });
      // a service without a catalogue price is not offered
      expect(opts.body.options.extras.map((e: { code: string }) => e.code)).toEqual([
        'BREAKFAST',
        'AIRPORT',
      ]);
      const std = opts.body.items.find((i: { roomTypeId: string }) => i.roomTypeId === SA.std);
      const plan = std.ratePlans.find((p: { name: string }) => p.name === 'Best available');
      // 2 persons x 2 nights x 3 000 = 12 000, + 15 000 = 27 000 on top of 74 800
      const quote = await portal('get', '/site/booking-quote').query({
        propertyId: A.propertyId,
        arrival,
        departure,
        adults: 2,
        roomTypeId: SA.std,
        ratePlanId: plan.ratePlanId,
        extras: 'BREAKFAST,AIRPORT',
      });
      expect(quote.status, JSON.stringify(quote.body)).toBe(200);
      expect(quote.body).toMatchObject({
        stayTotal: 74800,
        extrasTotal: 27000,
        total: 101800,
        depositAmount: 30540,
      });
      const body = {
        propertyId: A.propertyId,
        arrival,
        departure,
        rooms: [{ roomTypeId: SA.std, ratePlanId: plan.ratePlanId, adults: 2, children: 0 }],
        guest: { firstName: 'Yao', lastName: 'Agbo', email: `yao${Date.now()}@guest.test` },
        extras: ['BREAKFAST', 'AIRPORT'],
        payment: { mode: 'DEPOSIT', deposit: { method: 'MIXX', reference: 'MX-AMT-3' } },
      };
      const bad = await portal('post', '/bookings')
        .set('Idempotency-Key', `amt-${Date.now()}-${seq++}`)
        .send({ ...body, extras: ['NOTE_ONLY'] });
      expect(bad.status).toBe(422);
      const res = await portal('post', '/bookings')
        .set('Idempotency-Key', `amt-${Date.now()}-${seq++}`)
        .send(body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.reservation).toMatchObject({ total: quote.body.total, extrasTotal: 27000 });
      expect(res.body.deposit.amount).toBe(quote.body.depositAmount);
      const id = res.body.reservation.id as string;
      // nothing is posted while the booking is pending
      expect(
        await admin.folioLine.count({ where: { sourceType: 'portal_extra', sourceId: id } }),
      ).toBe(0);
      const queue = await desk('get', '/portal/bookings');
      expect(queue.body.items.find((i: { id: string }) => i.id === id).total).toBe(
        quote.body.total,
      );
      // validating the deposit confirms the booking and posts the services, once
      expect((await desk('post', `/portal/deposits/${res.body.deposit.id}/approve`)).status).toBe(
        200,
      );
      const lines = await admin.folioLine.findMany({
        where: { sourceType: 'portal_extra', sourceId: id },
      });
      expect(lines.map((l) => [l.departmentCode, Number(l.amount)]).sort()).toEqual([
        ['EXTRA', 15000],
        ['RES', 12000],
      ]);
      expect(Number(lines.reduce((t, l) => t + l.amount, 0n))).toBe(27000);
      // cancelling the booking reverses the services (contre-passation, originals kept)
      const folioId = lines[0]!.folioId;
      const before = await admin.folioLine.count({ where: { folioId } });
      const c = await desk('post', `/reservations/${id}/cancel`).send({
        reasonCode: 'GUEST_REQUEST',
        waivePenalty: true,
      });
      expect(c.status, JSON.stringify(c.body)).toBe(200);
      const after = await admin.folioLine.findMany({ where: { folioId } });
      const extrasNet = after.filter((l) => l.sourceType === 'portal_extra' && l.sourceId === id);
      expect(extrasNet).toHaveLength(4); // 2 originals + 2 reversals
      expect(extrasNet.filter((l) => l.reversalOfId)).toHaveLength(2);
      expect(Number(extrasNet.reduce((t, l) => t + l.amount, 0n))).toBe(0);
      // their tax lines are reversed too: the folio no longer owes anything for the services
      const live = after.filter((l) => l.createdAt >= lines[0]!.createdAt);
      expect(Number(live.reduce((t, l) => t + l.amount, 0n))).toBe(0);
      expect(after.length).toBeGreaterThan(before);
      // idempotent: a second cancel is refused and posts nothing more
      expect(
        (await desk('post', `/reservations/${id}/cancel`).send({ reasonCode: 'GUEST_REQUEST' }))
          .status,
      ).toBe(409);
      expect(await admin.folioLine.count({ where: { folioId } })).toBe(after.length);
      const folio = await admin.folio.findUniqueOrThrow({ where: { id: folioId } });
      expect(Number(folio.balance)).toBeLessThanOrEqual(0);
    } finally {
      await admin.setting.deleteMany({
        where: { tenantId: A.tenantId, key: 'portal.booking_extras' },
      });
    }
  });
});
