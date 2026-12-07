import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { QueueFactory, relayOutbox } from '../src/jobs/index.js';
import type { RealtimeEmitter } from '../src/realtime/socket.js';
import { overrideAuthMailer, type AuthMessage } from '../src/modules/auth/index.js';
import { setCaptchaVerifier } from '../src/modules/signup/captcha.js';
import { GUEST_MAGIC_LINK_TEMPLATE } from '../src/modules/portal-auth/index.js';
import {
  closeReservationQueues,
  overrideGuestNotifier,
  runPendingExpiry,
  setReservationsClock,
} from '../src/modules/reservations/index.js';
import type { NotifyInput } from '../src/modules/notifications/service.js';
import { bearer, captureMail, tokenFrom } from './helpers/auth.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';
import { seedLodging, type LodgingSeed } from './helpers/lodging-seed.js';

let env: TestEnv;
let app: Express;
/** Medium plan: online booking. */
let A: TenantFixture;
/** Standard plan: storefront only. */
let B: TenantFixture;
let SA: LodgingSeed;
let tokDesk: string;
let tokReader: string;
let tokManager: string;
let tokB: string;
let mail: AuthMessage[];
const notices: NotifyInput[] = [];

const GUEST_PW = 'Plage-Lome-2026';
const P = '/api/v1/portal';
const T = '/api/v1/t';
const BD = '2026-11-12';
const day = (n: number) => new Date(Date.parse(BD) + n * 86_400_000).toISOString().slice(0, 10);
const plus = (iso: string, n: number) =>
  new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);
let seq = 0;
const key = () => `idem-${Date.now()}-${seq++}`;

const portal = (f: TenantFixture, method: 'get' | 'post' | 'patch', path: string, tok?: string) => {
  const r = request(app)[method](`${P}${path}`).set('Host', f.host);
  return tok ? r.set(bearer(tok)) : r;
};
const desk = (f: TenantFixture, method: 'get' | 'post' | 'patch', path: string, tok: string) =>
  request(app)[method](`${T}${path}`).set('Host', f.host).set(bearer(tok));

/** Distinct 2-night windows so that the 3 STD units never run out across tests. */
let win = 0;
const nextWindow = () => {
  const from = 10 + 4 * win++;
  return { arrival: day(from), departure: day(from + 2) };
};

const body = (extra: Record<string, unknown> = {}) => ({
  propertyId: A.propertyId,
  ...nextWindow(),
  rooms: [{ roomTypeId: SA.std, adults: 2, children: 0 }],
  guest: {
    firstName: 'Afi',
    lastName: 'Ayivi',
    email: `afi${Date.now()}${seq++}@guest.test`,
    phone: '+22890112233',
  },
  payment: { mode: 'AT_HOTEL' },
  ...extra,
});

async function book(extra: Record<string, unknown> = {}, f: TenantFixture = A) {
  const res = await portal(f, 'post', '/bookings').set('Idempotency-Key', key()).send(body(extra));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as {
    reservation: {
      id: string;
      number: string;
      status: string;
      total: number;
      expiresAt: string;
      arrival: string;
      departure: string;
    };
    deposit: { id: string; status: string; amount: number } | null;
  };
}

/** Registers + verifies + logs a guest in on tenant `f`; returns its access token. */
async function guestToken(f: TenantFixture, email: string, names = ['Essi', 'Togbé']) {
  mail.length = 0;
  const reg = await portal(f, 'post', '/auth/register').send({
    email,
    password: GUEST_PW,
    firstName: names[0],
    lastName: names[1],
  });
  expect(reg.status).toBe(202);
  const token = tokenFrom(mail, 'guest_email_verification');
  expect((await portal(f, 'post', '/auth/verify-email').send({ token })).status).toBe(200);
  const login = await portal(f, 'post', '/auth/login').send({ email, password: GUEST_PW });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return login.body.accessToken as string;
}

beforeAll(async () => {
  setReservationsClock(() => new Date(`${BD}T10:00:00Z`));
  env = createTestEnv();
  ({ app } = createApp(env.services));
  const { admin, config } = env.services;
  mail = captureMail();
  overrideGuestNotifier((_s, input) => {
    notices.push(input);
    return Promise.resolve([]);
  });
  A = await createTenantFixture(admin, {
    label: 'pa',
    features: ['lodging.core', 'billing.core', 'portal.booking', 'loyalty'],
  });
  B = await createTenantFixture(admin, { label: 'pb', features: ['lodging.core'] });
  SA = await seedLodging(admin, A.tenantId, A.propertyId);
  await seedLodging(admin, B.tenantId, B.propertyId);
  await admin.lookupValue.create({
    data: {
      tenantId: A.tenantId,
      listKey: 'reservation_source',
      code: 'PORTAL',
      labelI18n: { fr: 'Portail', en: 'Portal' },
    },
  });
  await admin.lookupValue.create({
    data: {
      tenantId: A.tenantId,
      listKey: 'cancel_reason',
      code: 'CHANGE_OF_PLANS',
      labelI18n: { fr: 'Changement', en: 'Change' },
    },
  });
  await admin.lookupValue.create({
    data: {
      tenantId: A.tenantId,
      listKey: 'cancel_reason',
      code: 'OTHER',
      labelI18n: { fr: 'Autre', en: 'Other' },
    },
  });
  tokDesk = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  const reader = await addUser(admin, A.tenantId, ['reservations.read', 'guests.read']);
  await admin.userProperty.create({
    data: { tenantId: A.tenantId, userId: reader, propertyId: A.propertyId },
  });
  tokReader = await mintToken(config, { sub: reader, tid: A.tenantId });
  const manager = await addUser(admin, A.tenantId, ['portal.read', 'guests.anonymize']);
  await admin.userProperty.create({
    data: { tenantId: A.tenantId, userId: manager, propertyId: A.propertyId },
  });
  tokManager = await mintToken(config, { sub: manager, tid: A.tenantId });
});

afterAll(async () => {
  overrideAuthMailer(null);
  overrideGuestNotifier(null);
  setCaptchaVerifier(null);
  setReservationsClock(null);
  await closeReservationQueues(env.services);
  await env?.close();
});

beforeEach(async () => {
  await env.services.redis.eval(
    "for _,k in ipairs(redis.call('keys','hm:*rl:*')) do redis.call('del',k) end",
    0,
  );
  await env.services.redis.eval(
    "for _,k in ipairs(redis.call('keys','hm:rl:*')) do redis.call('del',k) end",
    0,
  );
});

describe('storefront (PC-01)', () => {
  it('serves branded content and gates the sections by plan', async () => {
    const a = await portal(A, 'get', '/site').query({ locale: 'en' });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.features).toMatchObject({ booking: true });
    expect(a.body.unitTypes.length).toBeGreaterThan(0);
    const std = a.body.unitTypes.find((u: { code: string }) => u.code === 'STD');
    expect(std.fromPrice.amount).toBe(30000);
    // Plan A has no spa / restaurant / activities: the sections do not exist.
    expect(a.body.sections?.spa ?? null).toBeNull();
    expect(a.body.sections?.restaurant ?? null).toBeNull();
    expect(a.body.sections?.activities ?? null).toBeNull();

    const b = await portal(B, 'get', '/site');
    expect(b.status).toBe(200);
    expect(b.body.features.booking).toBe(false);
  });

  it('refuses availability without portal.booking (Standard plan)', async () => {
    const r = await portal(B, 'get', '/site/availability').query({
      arrival: day(70),
      departure: day(72),
    });
    expect(r.status).toBe(402);
    const ok = await portal(A, 'get', '/site/availability').query({
      propertyId: A.propertyId,
      arrival: day(70),
      departure: day(72),
      adults: 2,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
});

describe('online booking (PC-02)', () => {
  it('computes the price server-side, holds the units and sends the notice', async () => {
    const sentBefore = notices.length;
    const res = await book({ price: 1, total: 1 });
    // 2 nights x 30 000 (BAR, STD, base occupancy): never the client figure.
    expect(res.reservation.total).toBe(60000);
    expect(res.reservation.status).toBe('PENDING');
    const row = await env.services.admin.reservation.findFirstOrThrow({
      where: { id: res.reservation.id },
    });
    expect(row.channel).toBe('PORTAL');
    expect(row.pendingExpiresAt).not.toBeNull();
    const hours = (row.pendingExpiresAt!.getTime() - Date.parse(`${BD}T10:00:00Z`)) / 3_600_000;
    expect(hours).toBeGreaterThan(23);
    expect(hours).toBeLessThan(25);
    expect(notices.slice(sentBefore).map((n) => n.templateCode)).toContain(
      'portal_booking_received',
    );
  });

  it('requires an Idempotency-Key and replays the first answer', async () => {
    const payload = body();
    const none = await portal(A, 'post', '/bookings').send(payload);
    expect(none.status).toBe(400);
    const k = key();
    const first = await portal(A, 'post', '/bookings').set('Idempotency-Key', k).send(payload);
    const second = await portal(A, 'post', '/bookings').set('Idempotency-Key', k).send(payload);
    expect(first.status).toBe(201);
    expect(second.body.reservation.id).toBe(first.body.reservation.id);
    const count = await env.services.admin.reservation.count({
      where: { tenantId: A.tenantId, number: first.body.reservation.number },
    });
    expect(count).toBe(1);
  });

  it('refuses a filled honeypot, a failed captcha and a flood', async () => {
    const trap = await portal(A, 'post', '/bookings')
      .set('Idempotency-Key', key())
      .send(body({ website: 'http://spam' }));
    expect(trap.status).toBe(400);
    setCaptchaVerifier({ verify: () => Promise.resolve(false) });
    const cap = await portal(A, 'post', '/bookings')
      .set('Idempotency-Key', key())
      .send(body({ captchaToken: 'bad' }));
    setCaptchaVerifier(null);
    expect(cap.status).toBe(422);
    let last = 0;
    for (let i = 0; i < 10; i++) {
      const r = await portal(A, 'post', '/bookings')
        .set('Idempotency-Key', key())
        .send(body({ website: 'x' }));
      last = r.status;
    }
    expect(last).toBe(429);
  });

  it('refuses online booking on the Standard plan but accepts a non-binding request', async () => {
    const denied = await portal(B, 'post', '/bookings')
      .set('Idempotency-Key', key())
      .send(body({ propertyId: B.propertyId }));
    expect(denied.status).toBe(402);
    const req = await portal(B, 'post', '/bookings/requests')
      .set('Idempotency-Key', key())
      .send({
        propertyId: B.propertyId,
        arrival: day(60),
        departure: day(62),
        adults: 2,
        firstName: 'Komlan',
        lastName: 'Amouzou',
        email: 'komlan@guest.test',
        phone: '+22891000011',
        message: 'Chambre calme svp',
      });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    // no unit was held and nothing was priced
    expect(await env.services.admin.reservation.count({ where: { tenantId: B.tenantId } })).toBe(0);
    const staff = await desk(B, 'get', '/portal/booking-requests', tokB);
    expect(staff.status, JSON.stringify(staff.body)).toBe(200);
    expect(staff.body.items).toHaveLength(1);
    expect(staff.body.items[0]).toMatchObject({ lastName: 'Amouzou', status: 'PENDING' });
    const handled = await desk(
      B,
      'post',
      `/portal/booking-requests/${staff.body.items[0].id}/handle`,
      tokB,
    ).send({ action: 'DECLINE', note: 'complet' });
    expect(handled.status, JSON.stringify(handled.body)).toBe(200);
    expect(handled.body.status).toBe('DECLINED');
  });

  it('expires a PENDING portal booking after the hold', async () => {
    const res = await book();
    await runPendingExpiry(env.services, new Date(`${BD}T10:00:00Z`.replace('12T', '14T')));
    const row = await env.services.admin.reservation.findFirstOrThrow({
      where: { id: res.reservation.id },
    });
    expect(row.status).toBe('CANCELLED');
  });
});

describe('declared deposit and reception validation', () => {
  it('declares a deposit, validates it into a folio payment and confirms the reservation', async () => {
    const res = await book({
      payment: {
        mode: 'DEPOSIT',
        deposit: { method: 'MIXX', reference: 'MX-2026-0042' },
      },
    });
    // 30 % of 60 000, computed by the server
    expect(res.deposit).toMatchObject({ status: 'SUBMITTED', amount: 18000 });

    const queue = await desk(A, 'get', '/portal/deposits', tokDesk);
    expect(queue.status).toBe(200);
    const item = queue.body.items.find((d: { id: string }) => d.id === res.deposit!.id);
    expect(item.reference).toBe('MX-2026-0042');

    const ok = await desk(A, 'post', `/portal/deposits/${res.deposit!.id}/approve`, tokDesk);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.reservationStatus).toBe('CONFIRMED');
    const r = await env.services.admin.reservation.findFirstOrThrow({
      where: { id: res.reservation.id },
    });
    expect(r.status).toBe('CONFIRMED');
    const pay = await env.services.admin.folioPayment.findFirstOrThrow({
      where: { reference: 'MX-2026-0042' },
    });
    expect(Number(pay.amount)).toBe(18000);
    expect(pay.method).toBe('MIXX');
    // a second click never pays twice
    const again = await desk(A, 'post', `/portal/deposits/${res.deposit!.id}/approve`, tokDesk);
    expect(again.status).toBe(409);
  });

  it('rejects a deposit only with a reason and tells the guest', async () => {
    const res = await book({
      payment: {
        mode: 'DEPOSIT',
        deposit: { method: 'MOOV_MONEY', reference: 'MV-77' },
      },
    });
    const noReason = await desk(
      A,
      'post',
      `/portal/deposits/${res.deposit!.id}/reject`,
      tokDesk,
    ).send({});
    expect(noReason.status).toBe(422);
    const before = notices.length;
    const ok = await desk(A, 'post', `/portal/deposits/${res.deposit!.id}/reject`, tokDesk).send({
      reason: 'Référence introuvable',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.status).toBe('REJECTED');
    expect(notices.slice(before).map((n) => n.templateCode)).toContain('portal_deposit_rejected');
  });

  it('confirms or declines a PENDING reservation without deposit', async () => {
    const a = await book();
    const confirmed = await desk(
      A,
      'post',
      `/portal/bookings/${a.reservation.id}/confirm`,
      tokDesk,
    ).send({});
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    const b = await book();
    const declined = await desk(
      A,
      'post',
      `/portal/bookings/${b.reservation.id}/decline`,
      tokDesk,
    ).send({
      reason: 'complet',
    });
    expect(declined.status, JSON.stringify(declined.body)).toBe(200);
    const row = await env.services.admin.reservation.findFirstOrThrow({
      where: { id: b.reservation.id },
    });
    expect(row.status).toBe('CANCELLED');
  });

  it('refuses the staff without portal.manage / folio.pay and other tenants', async () => {
    const res = await book({
      payment: { mode: 'DEPOSIT', deposit: { method: 'BANK_TRANSFER', reference: 'VIR-1' } },
    });
    const id = res.deposit!.id;
    expect((await desk(A, 'get', '/portal/deposits', tokReader)).status).toBe(403);
    expect((await desk(A, 'post', `/portal/deposits/${id}/approve`, tokReader)).status).toBe(403);
    // read-only portal permission: can look, cannot validate
    expect((await desk(A, 'get', '/portal/deposits', tokManager)).status).toBe(200);
    expect((await desk(A, 'post', `/portal/deposits/${id}/approve`, tokManager)).status).toBe(403);
    // another tenant's staff does not see it, even with the right id
    expect((await desk(B, 'post', `/portal/deposits/${id}/approve`, tokB)).status).toBe(404);
  });
});

describe('guest account (PC-03)', () => {
  it("lists, modifies (re-quoted) and cancels only the guest's own reservations", async () => {
    const email = `essi${Date.now()}@guest.test`;
    const tok = await guestToken(A, email);
    const mine = await book({ guest: { firstName: 'Essi', lastName: 'Togbé', email } });
    const other = await book();

    const list = await portal(A, 'get', '/me/reservations', tok).query({ scope: 'upcoming' });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const ids = list.body.items.map((r: { id: string }) => r.id);
    expect(ids).toContain(mine.reservation.id);
    expect(ids).not.toContain(other.reservation.id);

    // another client of the same tenant: not found, never forbidden (no existence leak)
    expect((await portal(A, 'get', `/me/reservations/${other.reservation.id}`, tok)).status).toBe(
      404,
    );
    expect(
      (await portal(A, 'post', `/me/reservations/${other.reservation.id}/cancel`, tok).send({}))
        .status,
    ).toBe(404);

    const longer = plus(mine.reservation.departure, 1);
    const quote = await portal(
      A,
      'get',
      `/me/reservations/${mine.reservation.id}/quote`,
      tok,
    ).query({
      departure: longer,
    });
    expect(quote.status, JSON.stringify(quote.body)).toBe(200);
    expect(quote.body.newTotal).toBe(90000);
    expect(quote.body.difference).toBe(30000);
    const changed = await portal(A, 'patch', `/me/reservations/${mine.reservation.id}`, tok).send({
      departure: longer,
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.total).toBe(90000);

    const prev = await portal(
      A,
      'get',
      `/me/reservations/${mine.reservation.id}/cancellation`,
      tok,
    );
    expect(prev.status).toBe(200);
    expect(prev.body.penalty).toBe(0);
    const cancel = await portal(
      A,
      'post',
      `/me/reservations/${mine.reservation.id}/cancel`,
      tok,
    ).send({});
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
  });

  it('applies the cancellation policy and requires the guest to accept the fee', async () => {
    const email = `fee${Date.now()}@guest.test`;
    const tok = await guestToken(A, email, ['Kossi', 'Dogbé']);
    // 1 day before arrival: inside the 50 % / 100 % tiers of the BAR policy
    const res = await book({
      arrival: day(1),
      departure: day(3),
      guest: { firstName: 'Kossi', lastName: 'Dogbé', email },
    });
    // The policy bites on a confirmed booking: the reception confirms it first.
    expect(
      (await desk(A, 'post', `/portal/bookings/${res.reservation.id}/confirm`, tokDesk).send({}))
        .status,
    ).toBe(200);
    const prev = await portal(A, 'get', `/me/reservations/${res.reservation.id}/cancellation`, tok);
    expect(prev.body.penalty).toBeGreaterThan(0);
    const refused = await portal(
      A,
      'post',
      `/me/reservations/${res.reservation.id}/cancel`,
      tok,
    ).send({});
    expect(refused.status).toBe(412);
    const wrong = await portal(
      A,
      'post',
      `/me/reservations/${res.reservation.id}/cancel`,
      tok,
    ).send({
      acceptPenalty: 1,
    });
    expect(wrong.status).toBe(412);
    const ok = await portal(A, 'post', `/me/reservations/${res.reservation.id}/cancel`, tok).send({
      acceptPenalty: prev.body.penalty,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('signs in with a magic link, once, in the right tenant', async () => {
    const email = `magic${Date.now()}@guest.test`;
    await guestToken(A, email, ['Akossiwa', 'Lawson']);
    mail.length = 0;
    const ask = await portal(A, 'post', '/auth/magic-link').send({ email });
    expect(ask.status).toBe(202);
    // unknown e-mail: same answer, no mail
    const none = await portal(A, 'post', '/auth/magic-link').send({ email: 'nobody@guest.test' });
    expect(none.status).toBe(202);
    expect(mail.filter((m) => m.templateCode === GUEST_MAGIC_LINK_TEMPLATE)).toHaveLength(1);
    const token = tokenFrom(mail, GUEST_MAGIC_LINK_TEMPLATE);
    expect((await portal(B, 'post', '/auth/magic-link/consume').send({ token })).status).toBe(400);
    const ok = await portal(A, 'post', '/auth/magic-link/consume').send({ token });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const me = await portal(A, 'get', '/auth/me', ok.body.accessToken);
    expect(me.status).toBe(200);
    expect((await portal(A, 'post', '/auth/magic-link/consume').send({ token })).status).toBe(400);
  });

  it('refuses a token of another tenant and anonymous calls on /me', async () => {
    const email = `iso${Date.now()}@guest.test`;
    const tok = await guestToken(A, email);
    expect((await portal(A, 'get', '/me/reservations')).status).toBe(401);
    const cross = await portal(B, 'get', '/me/reservations', tok);
    expect([401, 403]).toContain(cross.status);
  });
});

describe('privacy (PC-06)', () => {
  it('keeps consents append-only, exports data and files an erasure request', async () => {
    const email = `priv${Date.now()}@guest.test`;
    const tok = await guestToken(A, email, ['Komlan', 'Amouzou']);
    const g1 = await portal(A, 'post', '/me/privacy/consents', tok).send({
      purpose: 'MARKETING',
      granted: true,
    });
    expect(g1.status, JSON.stringify(g1.body)).toBe(200);
    const g2 = await portal(A, 'post', '/me/privacy/consents', tok).send({
      purpose: 'MARKETING',
      granted: false,
    });
    expect(g2.status).toBe(200);
    const all = await portal(A, 'get', '/me/privacy/consents', tok);
    expect(
      all.body.history.filter((h: { purpose: string }) => h.purpose === 'MARKETING'),
    ).toHaveLength(2);

    const exp = await portal(A, 'get', '/me/privacy/export', tok);
    expect(exp.status).toBe(200);
    expect(JSON.stringify(exp.body)).toContain('Komlan');
    expect(JSON.stringify(exp.body)).not.toContain('blacklistReason');

    const ask = await portal(A, 'post', '/me/privacy/deletion', tok).send({ note: 'RGPD' });
    expect(ask.status, JSON.stringify(ask.body)).toBe(201);
    expect(ask.body).toMatchObject({ status: 'PENDING', mode: 'manual' });
    expect((await portal(A, 'post', '/me/privacy/deletion', tok).send({})).status).toBe(409);

    // staff without guests.anonymize cannot decide; with it, the guest is anonymized
    const queue = await desk(A, 'get', '/portal/data-requests', tokManager);
    expect(queue.status, JSON.stringify(queue.body)).toBe(200);
    const id = queue.body.items.find((r: { id: string }) => r.id === ask.body.id).id;
    expect(
      (
        await desk(A, 'post', `/portal/data-requests/${id}/decision`, tokReader).send({
          action: 'APPROVE',
        })
      ).status,
    ).toBe(403);
    const done = await desk(A, 'post', `/portal/data-requests/${id}/decision`, tokManager).send({
      action: 'APPROVE',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const guest = await env.services.admin.guest.findFirstOrThrow({
      where: {
        tenantId: A.tenantId,
        id: queue.body.items.find((r: { id: string }) => r.id === id).guestId,
      },
    });
    expect(guest.anonymizedAt).not.toBeNull();
    // the session is gone with the profile
    expect((await portal(A, 'get', '/me/reservations', tok)).status).toBe(401);
  });

  it('anonymizes at once in automatic mode', async () => {
    const email = `auto${Date.now()}@guest.test`;
    const tok = await guestToken(A, email, ['Mawuli', 'Kpodar']);
    await env.services.admin.setting.create({
      data: {
        tenantId: A.tenantId,
        scope: 'TENANT',
        scopeId: A.tenantId,
        key: 'portal.deletion_mode',
        value: 'auto',
      },
    });
    try {
      const ask = await portal(A, 'post', '/me/privacy/deletion', tok).send({});
      expect(ask.status, JSON.stringify(ask.body)).toBe(201);
      expect(ask.body).toMatchObject({ status: 'DONE', mode: 'auto' });
    } finally {
      await env.services.admin.setting.deleteMany({
        where: { tenantId: A.tenantId, key: 'portal.deletion_mode' },
      });
    }
  });
});

describe('stay services (PC-04)', () => {
  it('serves in-house services only to a checked-in guest, scoped to its own stay', async () => {
    const email = `stay${Date.now()}@guest.test`;
    const tok = await guestToken(A, email, ['Afi', 'Ayivi']);
    // before check-in: nothing to request
    const early = await portal(A, 'post', '/me/requests', tok)
      .set('Idempotency-Key', key())
      .send({ type: 'MAINTENANCE', details: 'La climatisation ne marche pas' });
    expect(early.status).toBe(409);

    const { admin } = env.services;
    const account = await admin.guestAccount.findFirstOrThrow({
      where: { tenantId: A.tenantId, email },
    });
    const room = await admin.room.create({
      data: {
        tenantId: A.tenantId,
        propertyId: A.propertyId,
        roomTypeId: SA.std,
        number: `9${seq++}`,
        hkStatus: 'CLEAN',
      },
    });
    const b = await desk(A, 'post', '/reservations', tokDesk).send({
      propertyId: A.propertyId,
      arrival: BD,
      departure: day(2),
      guest: { id: account.guestId },
      rooms: [{ roomTypeId: SA.std, ratePlanId: SA.bar, adults: 2, roomId: room.id }],
      notifyGuest: false,
    });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    const ci = await desk(A, 'post', '/front-desk/stays', tokDesk).send({
      reservationRoomId: b.body.reservation.rooms[0].id,
      guests: [
        {
          birthDate: '1985-03-02',
          birthPlace: 'Lomé',
          nationality: 'TG',
          profession: 'Ingénieur',
          address: 'Rue des Fleurs, Lomé',
          idDocType: 'PASSPORT',
          idDocNumber: 'TG1234567',
          idIssuedOn: '2020-01-01',
          idIssuedPlace: 'Lomé',
        },
      ],
      police: { provenance: 'Accra', destination: 'Cotonou', purpose: 'Affaires' },
      notifyGuest: false,
    });
    expect(ci.status, JSON.stringify(ci.body)).toBe(201);

    const stay = await portal(A, 'get', '/me/stay', tok);
    expect(stay.status, JSON.stringify(stay.body)).toBe(200);
    expect(stay.body.stay).not.toBeNull();

    const created = await portal(A, 'post', '/me/requests', tok)
      .set('Idempotency-Key', key())
      .send({ type: 'MAINTENANCE', details: 'La climatisation ne marche pas' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    // wired to the maintenance module
    const linked = await admin.guestRequest.findFirstOrThrow({ where: { id: created.body.id } });
    expect(linked.maintenanceRequestId).not.toBeNull();
    // the reception is told live; the guest's own room gets the updates
    const events = await admin.outboxEvent.findMany({
      where: { tenantId: A.tenantId, type: 'portal.guest_request.created' },
    });
    expect(events.length).toBeGreaterThan(0);

    // status changes by the reception reach the guest's own room, and the desk gets the creation
    const upd = await desk(A, 'patch', `/portal/guest-requests/${created.body.id}`, tokDesk).send({
      status: 'IN_PROGRESS',
    });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    const toGuest: { account: string; event: string }[] = [];
    const toDept: { dept: string; event: string }[] = [];
    const emitter: RealtimeEmitter = {
      emitToTenant: () => undefined,
      emitToUser: () => undefined,
      emitToProperty: () => undefined,
      emitToDepartment: (_t, dept, event) => void toDept.push({ dept, event }),
      emitToGuest: (_t, account, event) => void toGuest.push({ account, event }),
    };
    const queues = new QueueFactory(env.services.config.REDIS_URL);
    try {
      for (let i = 0; i < 20; i++)
        if ((await relayOutbox(env.services, queues, { emitter, batch: 500 })).relayed === 0) break;
    } finally {
      await queues.close();
    }
    expect(toGuest.some((e) => e.account === account.id)).toBe(true);
    expect(toDept.some((e) => e.dept === 'FRONT_DESK')).toBe(true);

    // spa / restaurant are not in plan A
    expect((await portal(A, 'get', '/me/spa/services', tok)).status).toBe(402);
    expect((await portal(A, 'get', '/me/restaurant/outlets', tok)).status).toBe(402);

    // another guest of the same tenant cannot read this request
    const other = await guestToken(A, `other${Date.now()}@guest.test`, ['Essi', 'Togbé']);
    expect((await portal(A, 'get', `/me/requests/${created.body.id}`, other)).status).toBe(404);
  });
});

describe('billing (PC-05)', () => {
  it('lists own invoices and payments, and gates loyalty by plan', async () => {
    const email = `bill${Date.now()}@guest.test`;
    const tok = await guestToken(A, email, ['Komi', 'Adjovi']);
    expect((await portal(A, 'get', '/me/invoices', tok)).status).toBe(200);
    expect((await portal(A, 'get', '/me/payments', tok)).status).toBe(200);
    // plan A has `loyalty`; plan B (Standard) would answer 402
    expect((await portal(A, 'get', '/me/loyalty', tok)).status).toBe(200);
    expect(
      (await portal(A, 'get', '/me/invoices/00000000-0000-4000-8000-000000000000/pdf', tok)).status,
    ).toBe(404);
  });
});
