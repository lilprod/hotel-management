import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { QueueFactory, relayOutbox } from '../src/jobs/index.js';
import type { RealtimeEmitter } from '../src/realtime/socket.js';
import { setCaptchaVerifier } from '../src/modules/signup/captcha.js';
import {
  closeReservationQueues,
  overrideGuestNotifier,
} from '../src/modules/reservations/index.js';
import type { NotifyInput } from '../src/modules/notifications/service.js';
import { bearer } from './helpers/auth.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';

/** FIX-9 — public contact form of the storefront and its reception queue. */

let env: TestEnv;
let app: Express;
/** Standard plan (storefront only): the form exists on every plan. */
let A: TenantFixture;
let B: TenantFixture;
let tokA: string;
let tokB: string;
let tokReader: string;
let tokNone: string;
const notices: NotifyInput[] = [];

const P = '/api/v1/portal';
const T = '/api/v1/t';
let seq = 0;
const key = () => `contact-${Date.now()}-${seq++}`;

const body = (extra: Record<string, unknown> = {}) => ({
  name: 'Yawa Kpodo',
  email: `yawa${Date.now()}${seq++}@guest.test`,
  phone: '+22890112277',
  subject: 'Séminaire en février',
  message: 'Bonjour, avez-vous une salle pour 20 personnes ?',
  locale: 'fr',
  ...extra,
});

const send = (f: TenantFixture, b: Record<string, unknown>, k = key()) =>
  request(app).post(`${P}/contact`).set('Host', f.host).set('Idempotency-Key', k).send(b);
const desk = (f: TenantFixture, method: 'get' | 'post', path: string, tok: string) =>
  request(app)[method](`${T}/portal${path}`).set('Host', f.host).set(bearer(tok));

async function clearLimits() {
  await env.services.redis.eval(
    "for _,k in ipairs(redis.call('keys','hm:*rl:*')) do redis.call('del',k) end",
    0,
  );
}

beforeAll(async () => {
  env = createTestEnv();
  ({ app } = createApp(env.services));
  const { admin, config } = env.services;
  overrideGuestNotifier((_s, input) => {
    notices.push(input);
    return Promise.resolve([]);
  });
  A = await createTenantFixture(admin, { label: 'ct', features: ['lodging.core'] });
  B = await createTenantFixture(admin, { label: 'cu', features: ['lodging.core'] });
  tokA = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  const reader = await addUser(admin, A.tenantId, ['portal.read']);
  await admin.userProperty.create({
    data: { tenantId: A.tenantId, userId: reader, propertyId: A.propertyId },
  });
  tokReader = await mintToken(config, { sub: reader, tid: A.tenantId });
  const none = await addUser(admin, A.tenantId, ['reservations.read']);
  await admin.userProperty.create({
    data: { tenantId: A.tenantId, userId: none, propertyId: A.propertyId },
  });
  tokNone = await mintToken(config, { sub: none, tid: A.tenantId });
});

afterAll(async () => {
  overrideGuestNotifier(null);
  setCaptchaVerifier(null);
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

beforeEach(async () => {
  setCaptchaVerifier(null);
  await clearLimits();
});

describe('contact form (public)', () => {
  it('stores the message on the tenant of the host, acknowledges it and tells the reception live', async () => {
    const before = notices.length;
    const b = body();
    const k = key();
    const res = await send(A, b, k);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.status).toBe('NEW');
    // Idempotent: the same key replays the answer, no second message.
    const again = await send(A, b, k);
    expect(again.status).toBe(201);
    expect(again.body.id).toBe(res.body.id);
    const rows = await env.services.admin.contactMessage.findMany({ where: { email: b.email } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      name: 'Yawa Kpodo',
      subject: 'Séminaire en février',
      status: 'NEW',
      guestId: null,
    });
    const ack = notices.slice(before).filter((n) => n.templateCode === 'contact_message_received');
    expect(ack).toHaveLength(1);
    expect(ack[0]!.to).toMatchObject({ email: b.email });

    const toDept: { dept: string; event: string }[] = [];
    const emitter: RealtimeEmitter = {
      emitToTenant: () => undefined,
      emitToUser: () => undefined,
      emitToProperty: () => undefined,
      emitToDepartment: (_t, dept, _e, data) =>
        void toDept.push({ dept, event: String((data as { type?: string }).type) }),
      emitToGuest: () => undefined,
    };
    const queues = new QueueFactory(env.services.config.REDIS_URL);
    try {
      for (let i = 0; i < 20; i++)
        if ((await relayOutbox(env.services, queues, { emitter, batch: 500 })).relayed === 0) break;
    } finally {
      await queues.close();
    }
    expect(toDept).toContainEqual({ dept: 'FRONT_DESK', event: 'portal.contact_message.created' });
  });

  it('never takes the tenant or property from the body', async () => {
    const b = body({ propertyId: B.propertyId });
    const res = await send(A, b);
    // B's property does not exist for the tenant of the host.
    expect(res.status).toBe(404);
    expect(await env.services.admin.contactMessage.count({ where: { email: b.email } })).toBe(0);
    const forged = await send(A, body({ tenantId: B.tenantId }));
    expect(forged.status, JSON.stringify(forged.body)).toBe(201);
    const row = await env.services.admin.contactMessage.findUniqueOrThrow({
      where: { id: forged.body.id },
    });
    expect(row.tenantId).toBe(A.tenantId);
  });

  it('validates the fields and requires an Idempotency-Key', async () => {
    expect((await send(A, body({ message: 'x'.repeat(2001) }))).status).toBe(422);
    expect((await send(A, body({ subject: '' }))).status).toBe(422);
    expect((await send(A, body({ email: 'pas-un-email' }))).status).toBe(422);
    const noKey = await request(app).post(`${P}/contact`).set('Host', A.host).send(body());
    expect(noKey.status).toBe(400);
  });

  it('refuses a failed captcha with 422 CAPTCHA_FAILED and accepts a valid one', async () => {
    setCaptchaVerifier({ verify: (t) => Promise.resolve(t === 'good') });
    const b = body({ captchaToken: 'nope' });
    const bad = await send(A, b);
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toContain('CAPTCHA_FAILED');
    const missing = await send(A, body());
    expect(missing.status).toBe(422);
    expect(await env.services.admin.contactMessage.count({ where: { email: b.email } })).toBe(0);
    const good = await send(A, body({ captchaToken: 'good' }));
    expect(good.status, JSON.stringify(good.body)).toBe(201);
  });

  it('drops a filled honeypot without storing anything', async () => {
    const before = notices.length;
    const b = body({ website: 'http://spam.example' });
    const res = await send(A, b);
    expect(res.status).toBe(400);
    expect(await env.services.admin.contactMessage.count({ where: { email: b.email } })).toBe(0);
    expect(notices.length).toBe(before);
  });

  it('rate limits per e-mail and per IP (429)', async () => {
    const email = `flood${Date.now()}@guest.test`;
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await send(A, body({ email }))).status);
    expect(codes.slice(0, 6)).toEqual([201, 201, 201, 201, 201, 201]);
    expect(codes[6]).toBe(429);
    await clearLimits();
    const ip: number[] = [];
    for (let i = 0; i < 9; i++) ip.push((await send(A, body())).status);
    expect(ip.slice(0, 8).every((c) => c === 201)).toBe(true);
    expect(ip[8]).toBe(429);
  });
});

describe('contact messages (reception desk)', () => {
  it('lists by status with cursor pagination, newest first, and counts NEW in the summary', async () => {
    for (let i = 0; i < 3; i++)
      expect((await send(B, body({ subject: `Objet ${i}` }))).status).toBe(201);
    const p1 = await desk(B, 'get', '/contact-messages?limit=2', tokB);
    expect(p1.status, JSON.stringify(p1.body)).toBe(200);
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.items[0].subject).toBe('Objet 2');
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await desk(B, 'get', `/contact-messages?limit=2&cursor=${p1.body.nextCursor}`, tokB);
    expect(p2.body.items.map((x: { subject: string }) => x.subject)).toEqual(['Objet 0']);
    expect(p2.body.nextCursor).toBeNull();
    const summary = await desk(B, 'get', '/summary', tokB);
    expect(summary.body.contactMessages).toBe(3);
  });

  it('marks a message handled once (idempotent, audited) and moves it to HANDLED', async () => {
    const created = await send(A, body({ subject: 'À traiter' }));
    const id = created.body.id as string;
    const first = await desk(A, 'post', `/contact-messages/${id}/handle`, tokA);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.status).toBe('HANDLED');
    expect(first.body.handledBy).toBe(A.userId);
    const second = await desk(A, 'post', `/contact-messages/${id}/handle`, tokA);
    expect(second.status).toBe(200);
    expect(second.body.handledAt).toBe(first.body.handledAt);
    const audits = await env.services.admin.auditLog.count({
      where: { tenantId: A.tenantId, action: 'portal.contact_message.handle', entityId: id },
    });
    expect(audits).toBe(1);
    const handled = await desk(A, 'get', '/contact-messages?status=HANDLED&limit=100', tokA);
    expect(handled.body.items.some((x: { id: string }) => x.id === id)).toBe(true);
    const fresh = await desk(A, 'get', '/contact-messages?limit=100', tokA);
    expect(fresh.body.items.some((x: { id: string }) => x.id === id)).toBe(false);
  });

  it('refuses the queue without portal.read and the handling without portal.manage', async () => {
    const created = await send(A, body());
    expect((await desk(A, 'get', '/contact-messages', tokNone)).status).toBe(403);
    expect((await desk(A, 'get', '/contact-messages', tokReader)).status).toBe(200);
    const denied = await desk(A, 'post', `/contact-messages/${created.body.id}/handle`, tokReader);
    expect(denied.status).toBe(403);
    const row = await env.services.admin.contactMessage.findUniqueOrThrow({
      where: { id: created.body.id },
    });
    expect(row.status).toBe('NEW');
  });

  it('isolates tenants: another tenant neither lists nor handles the message', async () => {
    const created = await send(A, body({ subject: 'Privé A' }));
    const id = created.body.id as string;
    const list = await desk(B, 'get', '/contact-messages?status=ALL&limit=100', tokB);
    expect(list.body.items.some((x: { id: string }) => x.id === id)).toBe(false);
    expect((await desk(B, 'post', `/contact-messages/${id}/handle`, tokB)).status).toBe(404);
    // A token of tenant A on the host of tenant B is refused.
    expect((await desk(B, 'get', '/contact-messages', tokA)).status).toBe(403);
    const row = await env.services.admin.contactMessage.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe('NEW');
  });
});
