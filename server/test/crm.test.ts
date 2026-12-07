/**
 * L9 — CRM: guest file 360, preferences, journal, consents, personal data (export, anonymization,
 * retention), duplicates and merge, blacklist and alerts, companies. Business rules, cross-tenant
 * isolation, denied permissions, missing feature and suspended subscription on every new route.
 */
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  MERGE_REPOINT,
  MERGE_SELF,
  MERGE_SPECIAL,
  crmSettings,
  dispatchRetention,
  runRetention,
} from '../src/modules/guests/index.js';
import {
  closeReservationQueues,
  overrideGuestNotifier,
  runSystem,
} from '../src/modules/reservations/index.js';
import { eventually } from './helpers/auth.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';
import { seedLodging, type LodgingSeed } from './helpers/lodging-seed.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;
let B: TenantFixture;
let L: TenantFixture; // no crm.core
let X: TenantFixture; // suspended
let SA: LodgingSeed;
let SB: LodgingSeed;
let tokA: string; // owner
let tokB: string;
let tokL: string;
let tokX: string;
let tokRead: string; // guests.read
let tokDesk: string; // guests.read / create / update + reservations + front desk
let tokMerge: string; // desk + guests.merge
let tokExport: string; // guests.read + guests.export
let tokAnon: string; // guests.read + guests.anonymize
let tokLedger: string; // guests.read + city_ledger.read

const T = '/api/v1/t';
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const api = (method: Method, path: string, tok = tokA, f: TenantFixture = A) =>
  request(app)[method](`${T}${path}`).set('Host', f.host).set('Authorization', `Bearer ${tok}`);

let seq = 0;
const uniq = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;
const BD = '2026-11-12';
const addDay = (d: string, n: number) =>
  new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const NIL = '00000000-0000-4000-8000-000000000999';

const identity = {
  birthDate: '1985-03-02',
  birthPlace: 'Lomé',
  nationality: 'TG',
  profession: 'Ingénieur',
  address: 'Rue des Fleurs, Lomé',
  idDocType: 'PASSPORT',
  idDocNumber: 'TG1234567',
  idIssuedOn: '2020-01-01',
  idIssuedPlace: 'Lomé',
};
const police = { provenance: 'Accra', destination: 'Cotonou', purpose: 'Affaires' };

async function mkGuest(extra: Record<string, unknown> = {}, tok = tokA, f = A) {
  const res = await api('post', '/guests', tok, f).send({
    firstName: 'Kofi',
    lastName: `Mensah${uniq()}`,
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; firstName: string; lastName: string };
}

async function newRoom(f = A, s = SA) {
  return env.services.admin.room.create({
    data: {
      tenantId: f.tenantId,
      propertyId: f.propertyId,
      roomTypeId: s.std,
      number: `R${uniq()}`,
      hkStatus: 'CLEAN',
    },
  });
}

async function book(
  guest: Record<string, unknown>,
  o: {
    arrival?: string;
    departure?: string;
    f?: TenantFixture;
    s?: LodgingSeed;
    tok?: string;
    companyId?: string;
  } = {},
) {
  const f = o.f ?? A;
  const s = o.s ?? SA;
  const res = await api('post', '/reservations', o.tok ?? (f === A ? tokA : tokB), f).send({
    propertyId: f.propertyId,
    arrival: o.arrival ?? BD,
    departure: o.departure ?? addDay(BD, 2),
    guest,
    rooms: [{ roomTypeId: s.std, ratePlanId: s.bar, adults: 2, roomId: (await newRoom(f, s)).id }],
    ...(o.companyId ? { companyId: o.companyId } : {}),
    notifyGuest: false,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const r = res.body.reservation;
  return {
    reservationId: r.id as string,
    rrId: r.rooms[0].id as string,
    number: r.number as string,
    warnings: res.body.warnings as { code: string; message: string }[],
  };
}

const checkInBody = (rrId: string) => ({
  reservationRoomId: rrId,
  guests: [identity],
  police,
  notifyGuest: false,
});

async function invoice(
  rrId: string,
  total: number,
  kind: 'FINAL' | 'CREDIT_NOTE' = 'FINAL',
  of?: string,
  snapshot: object = {},
) {
  const folio = await api('post', '/folios/resolve').send({ reservationRoomId: rrId });
  expect(folio.status, JSON.stringify(folio.body)).toBe(200);
  return env.services.admin.invoice.create({
    data: {
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      folioId: folio.body.id,
      number: `${kind === 'FINAL' ? 'F' : 'AV'}-${uniq()}`,
      kind,
      ...(of ? { creditNoteOfId: of } : {}),
      issueDate: new Date(BD),
      customerSnapshot: snapshot,
      subtotal: BigInt(total),
      taxTotal: 0n,
      total: BigInt(total),
      totals: {},
    },
  });
}

const auditOf = (action: string, entityId?: string, tenantId = A.tenantId) =>
  eventually(() =>
    env.services.admin.auditLog.findMany({
      where: { tenantId, action, ...(entityId ? { entityId } : {}) },
    }),
  );

beforeAll(async () => {
  overrideGuestNotifier(() => Promise.resolve([]));
  env = createTestEnv();
  ({ app } = createApp(env.services));
  const { admin, config } = env.services;
  const all = ['lodging.core', 'billing.core', 'crm.core', 'city_ledger'];
  A = await createTenantFixture(admin, { label: 'ca', features: all });
  B = await createTenantFixture(admin, { label: 'cb', features: all });
  L = await createTenantFixture(admin, { label: 'cl', features: ['lodging.core', 'billing.core'] });
  X = await createTenantFixture(admin, { label: 'cx', features: all, subscription: 'SUSPENDED' });
  SA = await seedLodging(admin, A.tenantId, A.propertyId);
  SB = await seedLodging(admin, B.tenantId, B.propertyId);
  tokA = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  tokL = await mintToken(config, { sub: L.userId, tid: L.tenantId });
  tokX = await mintToken(config, { sub: X.userId, tid: X.tenantId });
  const mk = async (perms: string[]) => {
    const id = await addUser(admin, A.tenantId, perms);
    await admin.userProperty.create({
      data: { tenantId: A.tenantId, userId: id, propertyId: A.propertyId },
    });
    return mintToken(config, { sub: id, tid: A.tenantId });
  };
  tokRead = await mk(['guests.read']);
  tokDesk = await mk(['guests.read', 'guests.create', 'guests.update', 'reservations.read']);
  tokMerge = await mk(['guests.read', 'guests.update', 'guests.merge']);
  tokExport = await mk(['guests.read', 'guests.export']);
  tokAnon = await mk(['guests.read', 'guests.anonymize']);
  tokLedger = await mk(['guests.read', 'city_ledger.read']);
});

afterAll(async () => {
  overrideGuestNotifier(null);
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

// ───────────────────────────── profile 360 ─────────────────────────────

describe('guest file 360 (OP-30)', () => {
  it('gathers identity, preferences, stays with folios, revenue, journal, consents and alerts', async () => {
    const g = await mkGuest({
      email: 'ama@example.com',
      phone: '+22890112233',
      idDocNumber: 'AB123456',
      tags: ['vip-list'],
      vip: true,
    });
    const prefs = await api('put', `/guests/${g.id}/preferences`).send({
      preferences: {
        pillow: 'ferme',
        allergies: ['arachides', 'gluten'],
        diet: 'sans porc',
        floor: 'haut',
      },
    });
    expect(prefs.status, JSON.stringify(prefs.body)).toBe(200);
    expect(prefs.body.items.map((p: { key: string }) => p.key)).toEqual([
      'allergies',
      'diet',
      'floor',
      'pillow',
    ]);

    const b1 = await book({ id: g.id }, { arrival: BD, departure: addDay(BD, 2) });
    const b2 = await book({ id: g.id }, { arrival: addDay(BD, 10), departure: addDay(BD, 12) });
    const inv = await invoice(b1.rrId, 100_000);
    await invoice(b1.rrId, -20_000, 'CREDIT_NOTE', inv.id);
    // Completed stay → counted in stays / nights.
    await env.services.admin.reservationRoom.update({
      where: { id: b1.rrId },
      data: { status: 'COMPLETED' },
    });

    expect(
      (
        await api('post', `/guests/${g.id}/communications`).send({
          kind: 'NOTE',
          body: 'Préfère le calme',
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await api('post', `/guests/${g.id}/communications`).send({
          kind: 'CALL',
          body: 'A appelé pour modifier',
          direction: 'INBOUND',
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await api('post', `/guests/${g.id}/communications`).send({
          kind: 'SPECIAL_REQUEST',
          body: 'Lit bébé',
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await api('post', `/guests/${g.id}/consents`).send({
          purpose: 'MARKETING',
          granted: true,
          source: 'front_desk',
        })
      ).status,
    ).toBe(201);

    const res = await api('get', `/guests/${g.id}/profile`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const p = res.body;
    expect(p.guest).toMatchObject({
      id: g.id,
      vip: true,
      isBlacklisted: false,
      idDocNumberMasked: '••••3456',
    });
    expect(p.guest.alerts).toEqual({
      blacklisted: false,
      vip: true,
      allergies: ['arachides', 'gluten'],
    });
    expect(p.preferences).toHaveLength(4);
    expect(p.stats).toMatchObject({
      stays: 1,
      nights: 2,
      lastDeparture: addDay(BD, 2),
      revenue: [{ currency: 'XOF', amount: 80_000 }],
    });
    expect(p.stays.map((s: { number: string }) => s.number)).toEqual([b2.number, b1.number]);
    const s1 = p.stays.find((s: { number: string }) => s.number === b1.number);
    expect(s1).toMatchObject({ role: 'BOOKER', nights: 2, invoiced: 80_000 });
    expect(s1.folios).toHaveLength(1);
    expect(p.hasMoreStays).toBe(false);
    expect(p.communications.map((c: { kind: string }) => c.kind)).toEqual([
      'SPECIAL_REQUEST',
      'CALL',
      'NOTE',
    ]);
    expect(p.consents).toEqual([
      expect.objectContaining({ purpose: 'MARKETING', granted: true, source: 'front_desk' }),
      { purpose: 'PROFILING', granted: false, at: null, source: null },
    ]);
    expect(p.hasPortalAccount).toBe(false);
  });

  it('paginates the stay history by cursor', async () => {
    const g = await mkGuest();
    const nums: string[] = [];
    for (let i = 0; i < 5; i++)
      nums.push(
        (
          await book(
            { id: g.id },
            { arrival: addDay(BD, 20 + i * 3), departure: addDay(BD, 21 + i * 3) },
          )
        ).number,
      );
    const p1 = await api('get', `/guests/${g.id}/stays?limit=2`);
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await api('get', `/guests/${g.id}/stays?limit=2&cursor=${p1.body.nextCursor}`);
    const p3 = await api('get', `/guests/${g.id}/stays?limit=2&cursor=${p2.body.nextCursor}`);
    const got = [...p1.body.items, ...p2.body.items, ...p3.body.items].map(
      (s: { number: string }) => s.number,
    );
    expect(new Set(got).size).toBe(5);
    expect(got).toEqual([...nums].reverse());
    expect(p3.body.nextCursor).toBeNull();
    const profile = await api('get', `/guests/${g.id}/profile`);
    expect(profile.body.stays).toHaveLength(5);
  });

  it('keeps a constant number of queries whatever the history size (no N+1)', async () => {
    const countQueries = async (path: string) => {
      const real = env.services.db;
      let n = 0;
      const counted = real.$extends({
        query: {
          $allOperations({ args, query }) {
            n++;
            return query(args);
          },
        },
      });
      const holder = env.services as unknown as { db: unknown };
      holder.db = counted;
      try {
        const res = await api('get', path);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return { n, body: res.body };
      } finally {
        holder.db = real;
      }
    };
    const small = await mkGuest();
    const big = await mkGuest();
    await api('put', `/guests/${big.id}/preferences`).send({
      preferences: { allergies: 'lait', bed: 'king' },
    });
    for (let i = 0; i < 6; i++) {
      const b = await book(
        { id: big.id },
        { arrival: addDay(BD, 40 + i * 2), departure: addDay(BD, 41 + i * 2) },
      );
      await invoice(b.rrId, 10_000 + i);
      await api('post', `/guests/${big.id}/communications`).send({ kind: 'NOTE', body: `n${i}` });
    }
    const mid = await mkGuest();
    for (let i = 0; i < 2; i++) {
      const b = await book(
        { id: mid.id },
        { arrival: addDay(BD, 80 + i * 2), departure: addDay(BD, 81 + i * 2) },
      );
      await invoice(b.rrId, 5_000 + i);
    }
    await api('post', `/guests/${mid.id}/communications`).send({ kind: 'NOTE', body: 'x' });
    await countQueries(`/guests/${small.id}/profile`); // warm-up (caches, grants)
    const s = await countQueries(`/guests/${mid.id}/profile`);
    const l = await countQueries(`/guests/${big.id}/profile`);
    expect((await countQueries(`/guests/${small.id}/profile`)).body.stays).toHaveLength(0);
    expect(s.body.stays).toHaveLength(2);
    expect(l.body.stays).toHaveLength(6);
    expect(l.body.communications).toHaveLength(5);
    expect(l.n).toBe(s.n);
    const ls = await countQueries(`/guests/${big.id}/stays?limit=3`);
    const ls2 = await countQueries(`/guests/${big.id}/stays?limit=6`);
    expect(ls2.n).toBe(ls.n);
    const list1 = await countQueries('/guests?limit=2');
    const list2 = await countQueries('/guests?limit=25');
    expect(list2.n).toBe(list1.n);
  });

  it('is isolated per tenant, per permission and per feature', async () => {
    const g = await mkGuest();
    expect((await api('get', `/guests/${g.id}/profile`, tokB, B)).status).toBe(404);
    expect((await api('get', `/guests/${g.id}/profile`, tokL, L)).body.code).toBe(
      'FEATURE_NOT_IN_PLAN',
    );
    const noPerm = await api(
      'get',
      `/guests/${g.id}/profile`,
      await mintToken(env.services.config, {
        sub: await addUser(env.services.admin, A.tenantId, ['reservations.read']),
        tid: A.tenantId,
      }),
    );
    expect(noPerm.status).toBe(403);
  });
});

// ───────────────────────────── preferences ─────────────────────────────

describe('preferences', () => {
  it('upserts, deletes with null and validates keys', async () => {
    const g = await mkGuest();
    await api('put', `/guests/${g.id}/preferences`).send({
      preferences: { pillow: 'mou', bed: 'twin' },
    });
    const upd = await api('put', `/guests/${g.id}/preferences`).send({
      preferences: { pillow: 'ferme', bed: null },
    });
    expect(upd.body.items).toEqual([expect.objectContaining({ key: 'pillow', value: 'ferme' })]);
    expect(
      (await api('put', `/guests/${g.id}/preferences`).send({ preferences: { 'Bad Key': 'x' } }))
        .status,
    ).toBe(422);
    expect((await api('put', `/guests/${g.id}/preferences`).send({ preferences: {} })).status).toBe(
      422,
    );
    expect((await api('get', `/guests/${g.id}/preferences`)).body.items).toHaveLength(1);
    const a = await auditOf('guest.preferences_update', g.id);
    expect(a.length).toBeGreaterThanOrEqual(2);
  });

  it('refuses without guests.update and across tenants', async () => {
    const g = await mkGuest();
    expect(
      (
        await api('put', `/guests/${g.id}/preferences`, tokRead).send({
          preferences: { bed: 'king' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api('put', `/guests/${g.id}/preferences`, tokB, B).send({
          preferences: { bed: 'king' },
        })
      ).status,
    ).toBe(404);
  });
});

// ───────────────────────────── journal ─────────────────────────────

describe('communication journal (OP-32)', () => {
  it('logs notes, calls and requests; lists newest first with a cursor and a kind filter', async () => {
    const g = await mkGuest();
    for (const [i, kind] of (
      ['NOTE', 'CALL', 'SPECIAL_REQUEST', 'NOTE', 'CALL'] as const
    ).entries()) {
      const r = await api('post', `/guests/${g.id}/communications`).send({
        kind,
        subject: `s${i}`,
        body: `b${i}`,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(r.body.user?.id).toBe(A.userId);
      if (kind === 'SPECIAL_REQUEST') expect(r.body.direction).toBe('INBOUND');
      if (kind === 'CALL') expect(r.body.channel).toBe('PHONE');
    }
    // An e-mail sent by the notifications module (traced by its deliver job) shows up as a MESSAGE.
    await env.services.admin.communication.create({
      data: {
        tenantId: A.tenantId,
        guestId: g.id,
        channel: 'EMAIL',
        direction: 'OUTBOUND',
        subject: 'Confirmation',
        body: 'Bonjour',
        templateCode: 'booking_confirmation',
        sentAt: new Date(),
      },
    });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: request.Response = await api(
        'get',
        `/guests/${g.id}/communications?limit=2${cursor ? `&cursor=${cursor}` : ''}`,
      );
      expect(page.status).toBe(200);
      seen.push(...page.body.items.map((c: { subject: string }) => c.subject));
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual(['Confirmation', 's4', 's3', 's2', 's1', 's0']);
    const msgs = await api('get', `/guests/${g.id}/communications?kind=MESSAGE`);
    expect(msgs.body.items).toHaveLength(1);
    expect(msgs.body.items[0]).toMatchObject({
      kind: 'MESSAGE',
      channel: 'EMAIL',
      templateCode: 'booking_confirmation',
    });
    expect((await api('get', `/guests/${g.id}/communications?kind=CALL`)).body.items).toHaveLength(
      2,
    );
  });

  it('validates, enforces permissions and tenant isolation', async () => {
    const g = await mkGuest();
    expect(
      (await api('post', `/guests/${g.id}/communications`).send({ kind: 'EMAIL', body: 'x' }))
        .status,
    ).toBe(422);
    expect(
      (await api('post', `/guests/${g.id}/communications`).send({ kind: 'NOTE', body: '' })).status,
    ).toBe(422);
    expect(
      (
        await api('post', `/guests/${g.id}/communications`, tokRead).send({
          kind: 'NOTE',
          body: 'x',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api('post', `/guests/${g.id}/communications`, tokB, B).send({
          kind: 'NOTE',
          body: 'x',
        })
      ).status,
    ).toBe(404);
    expect((await api('get', `/guests/${g.id}/communications`, tokB, B)).status).toBe(404);
  });
});

// ───────────────────────────── consents ─────────────────────────────

describe('consents (OP-33)', () => {
  it('keeps an immutable history and derives the current state per purpose', async () => {
    const g = await mkGuest();
    expect((await api('get', `/guests/${g.id}/consents`)).body.current).toEqual([
      { purpose: 'MARKETING', granted: false, at: null, source: null },
      { purpose: 'PROFILING', granted: false, at: null, source: null },
    ]);
    const first = await api('post', `/guests/${g.id}/consents`).send({
      purpose: 'MARKETING',
      granted: true,
      source: 'paper_form',
    });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    await api('post', `/guests/${g.id}/consents`).send({
      purpose: 'PROFILING',
      granted: true,
      source: 'portal',
    });
    const withdraw = await api('post', `/guests/${g.id}/consents`).send({
      purpose: 'MARKETING',
      granted: false,
      source: 'front_desk',
    });
    expect(withdraw.body.current).toEqual([
      expect.objectContaining({ purpose: 'MARKETING', granted: false, source: 'front_desk' }),
      expect.objectContaining({ purpose: 'PROFILING', granted: true, source: 'portal' }),
    ]);
    const state = await api('get', `/guests/${g.id}/consents`);
    expect(state.body.history).toHaveLength(3);
    expect(state.body.history.map((h: { granted: boolean }) => h.granted)).toEqual([
      false,
      true,
      true,
    ]);
    // The database refuses any rewrite of the history, even for the owner role.
    const { admin } = env.services;
    await expect(
      admin.consent.update({ where: { id: first.body.consent.id }, data: { granted: false } }),
    ).rejects.toThrow(/immutable/);
    await expect(admin.consent.delete({ where: { id: first.body.consent.id } })).rejects.toThrow(
      /immutable/,
    );
    expect(await admin.consent.count({ where: { guestId: g.id } })).toBe(3);
    expect((await auditOf('guest.consent', g.id)).length).toBe(3);
  });

  it('validates, refuses without guests.update and across tenants', async () => {
    const g = await mkGuest();
    expect(
      (
        await api('post', `/guests/${g.id}/consents`).send({
          purpose: 'SPAM',
          granted: true,
          source: 'x1',
        })
      ).status,
    ).toBe(422);
    expect(
      (await api('post', `/guests/${g.id}/consents`).send({ purpose: 'MARKETING', granted: true }))
        .status,
    ).toBe(422);
    expect(
      (
        await api('post', `/guests/${g.id}/consents`, tokRead).send({
          purpose: 'MARKETING',
          granted: true,
          source: 'portal',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api('post', `/guests/${g.id}/consents`, tokB, B).send({
          purpose: 'MARKETING',
          granted: true,
          source: 'portal',
        })
      ).status,
    ).toBe(404);
  });
});

// ───────────────────────────── blacklist and alerts ─────────────────────────────

describe('blacklist and alerts (EX-44, EX-45)', () => {
  it('requires a reason, warns at booking and check-in without blocking, and never crosses tenants', async () => {
    const g = await mkGuest({ lastName: `Fraud${uniq()}` });
    const noReason = await api('patch', `/guests/${g.id}`).send({ isBlacklisted: true });
    expect(noReason.status).toBe(422);
    expect(noReason.body.errors?.[0]?.path ?? JSON.stringify(noReason.body)).toContain(
      'blacklistReason',
    );
    const ok = await api('patch', `/guests/${g.id}`).send({
      isBlacklisted: true,
      blacklistReason: 'Chèque sans provision',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({
      isBlacklisted: true,
      blacklistReason: 'Chèque sans provision',
    });
    expect(ok.body.alerts.blacklisted).toBe(true);
    expect((await auditOf('guest.blacklist', g.id)).length).toBe(1);

    // Booking: warning, not a refusal.
    const b = await book({ id: g.id });
    expect(b.warnings.find((w) => w.code === 'GUEST_BLACKLISTED')?.message).toContain(
      'Chèque sans provision',
    );
    // Check-in: warning in the result.
    const ci = await api('post', '/front-desk/stays').send(checkInBody(b.rrId));
    expect(ci.status, JSON.stringify(ci.body)).toBe(201);
    expect(
      ci.body.warnings.some(
        (w: string) => w.startsWith('GUEST_BLACKLISTED') && w.includes('Chèque sans provision'),
      ),
    ).toBe(true);
    // Reservation and arrivals carry the alert.
    const r = await api('get', `/reservations/${b.reservationId}`);
    expect(r.body.booker.alerts).toMatchObject({ blacklisted: true });
    expect(r.body.booker.blacklistReason).toBe('Chèque sans provision');

    // Not shared between tenants.
    const other = await api('get', '/guests?search=Fraud', tokB, B);
    expect(other.body.items).toHaveLength(0);
    expect((await api('get', `/guests/${g.id}`, tokB, B)).status).toBe(404);

    // Lifting clears the reason; a reason alone is refused on a clean guest.
    const lift = await api('patch', `/guests/${g.id}`).send({ isBlacklisted: false });
    expect(lift.body).toMatchObject({ isBlacklisted: false, blacklistReason: null });
    expect((await auditOf('guest.unblacklist', g.id)).length).toBe(1);
    expect((await api('patch', `/guests/${g.id}`).send({ blacklistReason: 'Encore' })).status).toBe(
      422,
    );
    // The database enforces the rule too.
    await expect(
      env.services.admin.guest.update({
        where: { id: g.id },
        data: { isBlacklisted: true, blacklistReason: ' ' },
      }),
    ).rejects.toThrow();
  });

  it('lists allergies, VIP and blacklist on the arrivals and filters the guest list', async () => {
    const g = await mkGuest({ lastName: `Allergic${uniq()}`, vip: true, tags: ['presse'] });
    await api('put', `/guests/${g.id}/preferences`).send({
      preferences: { allergies: 'Arachides; fruits de mer' },
    });
    const b = await book({ id: g.id }, { arrival: BD, departure: addDay(BD, 1) });
    const arrivals = await api('get', `/front-desk/arrivals?propertyId=${A.propertyId}`);
    const row = arrivals.body.items.find(
      (i: { reservationRoomId: string }) => i.reservationRoomId === b.rrId,
    );
    expect(row.guest.alerts).toEqual({
      blacklisted: false,
      vip: true,
      allergies: ['Arachides', 'fruits de mer'],
    });
    const ci = await api('post', '/front-desk/stays').send(checkInBody(b.rrId));
    expect(ci.body.warnings).toContain('GUEST_ALLERGIES: Arachides, fruits de mer');

    const vip = await api('get', '/guests?vip=true&limit=100');
    expect(vip.body.items.some((x: { id: string }) => x.id === g.id)).toBe(true);
    expect(vip.body.items.every((x: { vip: boolean }) => x.vip)).toBe(true);
    const tagged = await api('get', '/guests?tag=presse');
    expect(tagged.body.items.map((x: { id: string }) => x.id)).toContain(g.id);
    const searched = await api('get', `/guests?search=Allergic&vip=true`);
    expect(searched.body.items.map((x: { id: string }) => x.id)).toContain(g.id);
    expect(searched.body.items[0].alerts.allergies).toEqual(['Arachides', 'fruits de mer']);
  });
});

// ───────────────────────────── duplicates and merge ─────────────────────────────

describe('duplicate detection (OP-33)', () => {
  it('finds same e-mail, same normalized +228 phone and similar names, per tenant only', async () => {
    const tag = uniq();
    const a = await mkGuest({
      firstName: 'Edem',
      lastName: `Dupond${tag}`,
      email: `edem.${tag}@example.com`,
      phone: '+22890551122',
    });
    const b = await mkGuest({
      firstName: 'Edem',
      lastName: `Dupond${tag}`,
      email: `EDEM.${tag}@example.com`,
    });
    const c = await mkGuest({ firstName: 'Yawo', lastName: `Autre${tag}`, phone: '90 55 11 22' });
    const d = await mkGuest({
      firstName: 'Mawuli',
      lastName: `Zorro${tag}`,
      phone: '+33 6 12 34 56 78',
    });
    const e = await mkGuest({
      firstName: 'Mawuli',
      lastName: `Distinct${tag}`,
      phone: '0033 6 12 34 56 78',
    });
    const z = await mkGuest({ firstName: 'Solo', lastName: `Seul${tag}` });
    // Another tenant holds the same e-mail: never matched.
    await mkGuest(
      { firstName: 'Edem', lastName: `Dupond${tag}`, email: `edem.${tag}@example.com` },
      tokB,
      B,
    );

    const res = await api('get', '/guests/duplicates?limit=100');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const pair = (x: string, y: string) =>
      res.body.items.find(
        (i: { a: { id: string }; b: { id: string } }) =>
          [i.a.id, i.b.id].sort().join() === [x, y].sort().join(),
      );
    expect(pair(a.id, b.id).reasons).toEqual(expect.arrayContaining(['EMAIL', 'NAME']));
    expect(pair(a.id, c.id).reasons).toContain('PHONE');
    expect(pair(d.id, e.id).reasons).toContain('PHONE');
    expect(pair(a.id, z.id)).toBeUndefined();
    const only = await api('get', `/guests/duplicates?guestId=${a.id}`);
    const ids = only.body.items.flatMap((i: { a: { id: string }; b: { id: string } }) => [
      i.a.id,
      i.b.id,
    ]);
    expect(ids).toContain(b.id);
    expect(ids).toContain(c.id);
    expect(ids).not.toContain(d.id);
    expect(only.body.items[0].score).toBeGreaterThanOrEqual(only.body.items.at(-1).score);
    // Cross-tenant: tenant B sees only its own pair-less guests.
    const other = await api('get', `/guests/duplicates?guestId=${a.id}`, tokB, B);
    expect(other.body.items).toHaveLength(0);
  });

  it('does not suggest two people sharing a name but born on different dates', async () => {
    const tag = uniq();
    await mkGuest({ firstName: 'Kossi', lastName: `Homonyme${tag}`, birthDate: '1980-01-01' });
    const y = await mkGuest({
      firstName: 'Kossi',
      lastName: `Homonyme${tag}`,
      birthDate: '1999-09-09',
    });
    const res = await api('get', `/guests/duplicates?guestId=${y.id}`);
    expect(res.body.items).toHaveLength(0);
  });

  it('requires guests.merge', async () => {
    expect((await api('get', '/guests/duplicates', tokDesk)).status).toBe(403);
    expect((await api('get', '/guests/duplicates', tokMerge)).status).toBe(200);
  });
});

describe('merge of duplicates (OP-33)', () => {
  async function pair() {
    const tag = uniq();
    const target = await mkGuest({
      firstName: 'Akoua',
      lastName: `Cible${tag}`,
      email: `cible.${tag}@example.com`,
      tags: ['a'],
      notes: 'note cible',
    });
    const source = await mkGuest({
      firstName: 'Akoua',
      lastName: `Cible${tag}`,
      phone: '+22891000001',
      profession: 'Médecin',
      tags: ['b'],
      notes: 'note source',
      vip: true,
    });
    return { target, source, tag };
  }

  it('re-points every reference, resolves conflicts and soft-deletes the source (audited)', async () => {
    const { admin } = env.services;
    const { target, source } = await pair();
    await api('put', `/guests/${source.id}/preferences`).send({
      preferences: { pillow: 'mou', allergies: ['arachides'], bed: 'king' },
    });
    await api('put', `/guests/${target.id}/preferences`).send({
      preferences: { pillow: 'ferme', allergies: ['Gluten', 'arachides'], diet: 'halal' },
    });
    await api('post', `/guests/${source.id}/communications`).send({
      kind: 'NOTE',
      body: 'ancienne note',
    });
    await api('post', `/guests/${source.id}/consents`).send({
      purpose: 'MARKETING',
      granted: true,
      source: 'paper_form',
    });

    // Reservations: source books one (and stays through the check-in → police record), target another.
    const bs = await book({ id: source.id });
    const bt = await book(
      { id: target.id },
      { arrival: addDay(BD, 10), departure: addDay(BD, 11) },
    );
    const ci = await api('post', '/front-desk/stays').send(checkInBody(bs.rrId));
    expect(ci.status, JSON.stringify(ci.body)).toBe(201);
    expect(await admin.policeRecord.count({ where: { guestId: source.id } })).toBeGreaterThan(0);
    // Same room occupied by both profiles: the (room, guest) uniqueness must not break the merge.
    await admin.reservationGuest.create({
      data: { tenantId: A.tenantId, reservationRoomId: bt.rrId, guestId: source.id },
    });

    // Portal account and loyalty on the source.
    await admin.guestAccount.create({
      data: {
        tenantId: A.tenantId,
        guestId: source.id,
        email: `portal.${uniq()}@example.com`,
        passwordHash: 'x',
      },
    });
    const prog = await admin.loyaltyProgram.create({
      data: { tenantId: A.tenantId, name: `P${uniq()}`, unitAmount: 1000n, pointValue: 10n },
    });
    const prog2 = await admin.loyaltyProgram.create({
      data: {
        tenantId: A.tenantId,
        name: `Q${uniq()}`,
        unitAmount: 1000n,
        pointValue: 10n,
        isActive: false,
      },
    });
    const silver = await admin.loyaltyTier.create({
      data: {
        tenantId: A.tenantId,
        programId: prog.id,
        code: 'SILVER',
        name: 'Silver',
        minPoints: 100,
      },
    });
    const gold = await admin.loyaltyTier.create({
      data: {
        tenantId: A.tenantId,
        programId: prog.id,
        code: 'GOLD',
        name: 'Gold',
        minPoints: 400,
      },
    });
    const accS = await admin.loyaltyAccount.create({
      data: {
        tenantId: A.tenantId,
        programId: prog.id,
        guestId: source.id,
        balance: 300,
        lifetimePoints: 500,
        tierId: gold.id,
      },
    });
    const accT = await admin.loyaltyAccount.create({
      data: {
        tenantId: A.tenantId,
        programId: prog.id,
        guestId: target.id,
        balance: 200,
        lifetimePoints: 250,
        tierId: silver.id,
      },
    });
    await admin.loyaltyAccount.create({
      data: {
        tenantId: A.tenantId,
        programId: prog2.id,
        guestId: source.id,
        balance: 50,
        lifetimePoints: 50,
      },
    });

    // Preview writes nothing.
    const preview = await api('post', '/guests/merge/preview').send({
      sourceId: source.id,
      targetId: target.id,
    });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(await admin.guest.findUnique({ where: { id: source.id } })).toMatchObject({
      deletedAt: null,
      mergedIntoId: null,
    });
    expect(await admin.communication.count({ where: { guestId: target.id } })).toBe(0);

    const res = await api('post', '/guests/merge').send({
      sourceId: source.id,
      targetId: target.id,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { report, guest } = res.body;
    expect(report).toEqual(preview.body.report);
    expect(report.moved).toMatchObject({ reservations: 1, communications: 1, consents: 1 });
    expect(report.moved.police_records).toBeGreaterThan(0);
    expect(report.moved['reservation_guests (already present, merged)']).toBe(1);
    expect(report.filledFields).toEqual(expect.arrayContaining(['phone', 'profession']));
    expect(report.preferences).toMatchObject({
      moved: ['bed'],
      united: ['allergies'],
      conflicts: [{ key: 'pillow', kept: 'target' }],
    });
    expect(report.loyalty).toEqual({
      transferred: 1,
      summed: [{ programId: prog.id, points: 300 }],
    });
    expect(report.portalAccount).toBe('moved');
    // The check-in rewrote the identity of the source from the desk form (profession 'Ingénieur').
    expect(guest).toMatchObject({
      id: target.id,
      phone: '+22891000001',
      profession: 'Ingénieur',
      vip: true,
      idDocType: 'PASSPORT',
    });

    // Source: soft-deleted with a link to the target, hidden from the API.
    const src = await admin.guest.findUniqueOrThrow({ where: { id: source.id } });
    expect(src.mergedIntoId).toBe(target.id);
    expect(src.deletedAt).not.toBeNull();
    expect((await api('get', `/guests/${source.id}`)).status).toBe(404);
    const found = (
      await api('get', `/guests?search=${encodeURIComponent(target.lastName)}`)
    ).body.items.map((g: { id: string }) => g.id);
    expect(found).toContain(target.id);
    expect(found).not.toContain(source.id);
    // References.
    expect(
      (await admin.reservation.findUniqueOrThrow({ where: { id: bs.reservationId } }))
        .bookerGuestId,
    ).toBe(target.id);
    expect(await admin.policeRecord.count({ where: { guestId: source.id } })).toBe(0);
    expect(await admin.communication.count({ where: { guestId: target.id } })).toBe(1);
    expect(await admin.consent.count({ where: { guestId: target.id } })).toBe(1);
    expect(await admin.reservationGuest.count({ where: { guestId: source.id } })).toBe(0);
    expect(await admin.guestAccount.count({ where: { guestId: target.id } })).toBe(1);
    // Preferences: allergies united (safety), conflict → target, absent → moved.
    const prefs = Object.fromEntries(
      (await admin.guestPreference.findMany({ where: { guestId: target.id } })).map((p) => [
        p.key,
        p.value,
      ]),
    );
    expect(prefs).toEqual({
      pillow: 'ferme',
      allergies: ['Gluten', 'arachides'],
      diet: 'halal',
      bed: 'king',
    });
    expect(await admin.guestPreference.count({ where: { guestId: source.id } })).toBe(0);
    // Tags united, notes appended.
    const t = await admin.guest.findUniqueOrThrow({ where: { id: target.id } });
    expect([...t.tags].sort()).toEqual(['a', 'b']);
    expect(t.notes).toBe('note cible\n\n[Fusion] note source');
    // Loyalty: summed through traced ADJUST transactions; the other program moved over.
    const tAcc = await admin.loyaltyAccount.findUniqueOrThrow({ where: { id: accT.id } });
    expect(tAcc).toMatchObject({ balance: 500, lifetimePoints: 750, tierId: gold.id });
    expect((await admin.loyaltyAccount.findUniqueOrThrow({ where: { id: accS.id } })).balance).toBe(
      0,
    );
    const txs = await admin.loyaltyTransaction.findMany({
      where: { accountId: { in: [accS.id, accT.id] } },
      orderBy: { points: 'asc' },
    });
    expect(
      txs.map((x) => [x.type, x.points, x.accountId === accT.id ? 'T' : 'S', x.sourceType]),
    ).toEqual([
      ['ADJUST', -300, 'S', 'guest_merge'],
      ['ADJUST', 300, 'T', 'guest_merge'],
    ]);
    expect(await admin.loyaltyAccount.count({ where: { guestId: target.id } })).toBe(2);
    // Audit.
    const audit = await auditOf('guest.merge', target.id);
    expect(audit[0]?.before).toEqual({ sourceId: source.id });
  });

  it('merges chains: profiles already merged follow the new target', async () => {
    const { admin } = env.services;
    const a = await mkGuest();
    const b = await mkGuest();
    const c = await mkGuest();
    expect(
      (await api('post', '/guests/merge').send({ sourceId: a.id, targetId: b.id })).status,
    ).toBe(200);
    const r = await api('post', '/guests/merge').send({ sourceId: b.id, targetId: c.id });
    expect(r.body.report.moved['guests.merged_into_id']).toBe(1);
    expect((await admin.guest.findUniqueOrThrow({ where: { id: a.id } })).mergedIntoId).toBe(c.id);
    expect((await admin.guest.findUniqueOrThrow({ where: { id: b.id } })).mergedIntoId).toBe(c.id);
  });

  it('lets the caller choose the source for fields and preferences', async () => {
    const { target, source } = await pair();
    await api('patch', `/guests/${target.id}`).send({
      profession: 'Avocat',
      phone: '+22890000009',
    });
    await api('patch', `/guests/${source.id}`).send({
      profession: 'Médecin',
      phone: '+22891000001',
    });
    await api('put', `/guests/${source.id}/preferences`).send({ preferences: { pillow: 'mou' } });
    await api('put', `/guests/${target.id}/preferences`).send({ preferences: { pillow: 'ferme' } });
    const res = await api('post', '/guests/merge').send({
      sourceId: source.id,
      targetId: target.id,
      useSource: ['profession'],
      useSourcePreferences: ['pillow'],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.report.fieldConflicts).toEqual(
      expect.arrayContaining([
        { field: 'profession', kept: 'source' },
        { field: 'phone', kept: 'target' },
      ]),
    );
    expect(res.body.guest).toMatchObject({ profession: 'Médecin', phone: '+22890000009' });
    const prefs = await api('get', `/guests/${target.id}/preferences`);
    expect(prefs.body.items).toEqual([expect.objectContaining({ key: 'pillow', value: 'mou' })]);
  });

  it('inherits the blacklist of the source and refuses the same loyalty account twice', async () => {
    const { target, source } = await pair();
    await api('patch', `/guests/${source.id}`).send({
      isBlacklisted: true,
      blacklistReason: 'Dégradations',
    });
    const res = await api('post', '/guests/merge').send({
      sourceId: source.id,
      targetId: target.id,
    });
    expect(res.body.report.blacklist).toBe('inherited');
    expect(res.body.guest).toMatchObject({ isBlacklisted: true });
    expect(res.body.guest.blacklistReason).toContain('Dégradations');
  });

  it('rolls everything back when the merge fails midway', async () => {
    const { admin } = env.services;
    const { target, source } = await pair();
    await api('post', `/guests/${source.id}/communications`).send({ kind: 'NOTE', body: 'x' });
    // A loyalty transaction of the source account cannot be written: the program account row is
    // locked by a trigger we install for the test only.
    await admin.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION hm_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$`,
    );
    const prog = await admin.loyaltyProgram.create({
      data: {
        tenantId: A.tenantId,
        name: `R${uniq()}`,
        unitAmount: 1000n,
        pointValue: 10n,
        isActive: false,
      },
    });
    await admin.loyaltyAccount.create({
      data: { tenantId: A.tenantId, programId: prog.id, guestId: source.id, balance: 10 },
    });
    await admin.loyaltyAccount.create({
      data: { tenantId: A.tenantId, programId: prog.id, guestId: target.id, balance: 10 },
    });
    await admin.$executeRawUnsafe(
      `CREATE TRIGGER hm_test_fail BEFORE INSERT ON loyalty_transactions FOR EACH ROW EXECUTE FUNCTION hm_test_fail()`,
    );
    try {
      const res = await api('post', '/guests/merge').send({
        sourceId: source.id,
        targetId: target.id,
      });
      expect(res.status).toBeGreaterThanOrEqual(500);
    } finally {
      await admin.$executeRawUnsafe(`DROP TRIGGER hm_test_fail ON loyalty_transactions`);
    }
    // Nothing moved, the source is untouched.
    expect(await admin.communication.count({ where: { guestId: source.id } })).toBe(1);
    expect(await admin.communication.count({ where: { guestId: target.id } })).toBe(0);
    expect(await admin.guest.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({
      deletedAt: null,
      mergedIntoId: null,
    });
  });

  it('refuses invalid merges, anonymized profiles, missing permission and other tenants', async () => {
    const a = await mkGuest();
    const b = await mkGuest();
    expect(
      (await api('post', '/guests/merge').send({ sourceId: a.id, targetId: a.id })).status,
    ).toBe(422);
    expect(
      (await api('post', '/guests/merge').send({ sourceId: a.id, targetId: NIL })).status,
    ).toBe(404);
    expect(
      (await api('post', '/guests/merge', tokDesk).send({ sourceId: a.id, targetId: b.id })).status,
    ).toBe(403);
    expect(
      (await api('post', '/guests/merge/preview', tokDesk).send({ sourceId: a.id, targetId: b.id }))
        .status,
    ).toBe(403);
    expect(
      (await api('post', '/guests/merge', tokB, B).send({ sourceId: a.id, targetId: b.id })).status,
    ).toBe(404);
    expect(
      (await api('post', '/guests/merge', tokL, L).send({ sourceId: a.id, targetId: b.id })).body
        .code,
    ).toBe('FEATURE_NOT_IN_PLAN');
    const bOwn = await mkGuest({}, tokB, B);
    expect(
      (await api('post', '/guests/merge').send({ sourceId: a.id, targetId: bOwn.id })).status,
    ).toBe(404);
    // Anonymized profiles are not merged.
    await api('post', `/guests/${a.id}/anonymize`).send({ confirm: 'ANONYMIZE' });
    const res = await api('post', '/guests/merge').send({ sourceId: a.id, targetId: b.id });
    expect(res.status).toBe(409);
    // Already merged source is gone.
    const c = await mkGuest();
    await api('post', '/guests/merge').send({ sourceId: c.id, targetId: b.id });
    expect(
      (await api('post', '/guests/merge').send({ sourceId: c.id, targetId: b.id })).status,
    ).toBe(404);
  });

  it('covers every foreign key towards guests', async () => {
    const rows = await env.services.admin.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT cl.relname AS table_name, att.attname AS column_name
        FROM pg_constraint c
        JOIN pg_class cl ON cl.oid = c.conrelid
        JOIN pg_class rf ON rf.oid = c.confrelid
        JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = ANY (c.conkey)
       WHERE c.contype = 'f' AND rf.relname = 'guests'`;
    const found = rows.map((r) => `${r.table_name}.${r.column_name}`).sort();
    const handled = [
      ...MERGE_REPOINT.map((r) => `${r.table}.${r.column}`),
      ...MERGE_SPECIAL.map((t) => `${t}.guest_id`),
      `${MERGE_SELF.table}.${MERGE_SELF.column}`,
    ].sort();
    expect(found).toEqual(handled);
  });
});

// ───────────────────────────── personal data ─────────────────────────────

describe('personal data: export (OP-33, EX-56)', () => {
  it('exports everything held about a guest, restricted to guests.export and audited', async () => {
    const g = await mkGuest({ email: 'export@example.com', idDocNumber: 'PASS-998877' });
    await api('put', `/guests/${g.id}/preferences`).send({ preferences: { diet: 'vegan' } });
    await api('post', `/guests/${g.id}/communications`).send({ kind: 'NOTE', body: 'contenu' });
    await api('post', `/guests/${g.id}/consents`).send({
      purpose: 'MARKETING',
      granted: true,
      source: 'portal',
    });
    const b = await book({ id: g.id });
    await api('post', '/front-desk/stays').send(checkInBody(b.rrId));
    await invoice(b.rrId, 50_000);

    expect((await api('get', `/guests/${g.id}/export`, tokDesk)).status).toBe(403);
    expect((await api('get', `/guests/${g.id}/export`, tokB, B)).status).toBe(404);
    const res = await api('get', `/guests/${g.id}/export`, tokExport);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers['content-disposition']).toContain(`guest-${g.id}.json`);
    const doc = res.body;
    // The check-in form replaced the document number (TG1234567): the export shows it in clear.
    expect(doc.guest).toMatchObject({
      id: g.id,
      email: 'export@example.com',
      idDocNumber: 'TG1234567',
    });
    expect(doc.guest.idDocNumberEnc).toBeUndefined();
    expect(doc.preferences).toHaveLength(1);
    expect(doc.communications.length).toBeGreaterThan(0);
    expect(doc.consents).toHaveLength(1);
    expect(doc.reservations).toHaveLength(1);
    expect(doc.policeRecords.length).toBeGreaterThan(0);
    expect(doc.folios[0].invoices[0].total).toBe(50_000);
    expect(typeof doc.folios[0].balance).toBe('number');
    // Audited, without the data itself.
    const audit = await auditOf('guest.export', g.id);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0]?.after)).not.toContain('TG1234567');
    expect(JSON.stringify(audit[0]?.after)).not.toContain('export@example.com');
  });
});

describe('personal data: anonymization (OP-33)', () => {
  it('wipes identity, contacts and document but keeps financial and police records', async () => {
    const { admin } = env.services;
    const tag = uniq();
    const g = await mkGuest({
      firstName: 'Selom',
      lastName: `Effacé${tag}`,
      email: `selom.${tag}@example.com`,
      phone: '+22892001122',
      idDocNumber: 'ID-445566',
      address: 'Rue 1',
      tags: ['x'],
      notes: 'secret',
      vip: true,
    });
    await api('put', `/guests/${g.id}/preferences`).send({ preferences: { allergies: 'lait' } });
    await api('post', `/guests/${g.id}/communications`).send({
      kind: 'NOTE',
      subject: 'Sujet perso',
      body: 'Texte perso',
    });
    await api('post', `/guests/${g.id}/consents`).send({
      purpose: 'MARKETING',
      granted: true,
      source: 'portal',
    });
    await admin.guestAccount.create({
      data: {
        tenantId: A.tenantId,
        guestId: g.id,
        email: `portal.${tag}@example.com`,
        passwordHash: 'hash',
      },
    });
    const b = await book({ id: g.id });
    await api('post', '/front-desk/stays').send(checkInBody(b.rrId));
    await invoice(b.rrId, 70_000, 'FINAL', undefined, {
      name: `Selom Effacé${tag}`,
      email: `selom.${tag}@example.com`,
    });
    const police = await admin.policeRecord.findFirstOrThrow({ where: { guestId: g.id } });

    // An active reservation blocks the operation.
    const blocked = await api('post', `/guests/${g.id}/anonymize`).send({ confirm: 'ANONYMIZE' });
    expect(blocked.status).toBe(409);
    expect(
      blocked.body.meta?.reason ?? blocked.body.reason ?? JSON.stringify(blocked.body),
    ).toContain('GUEST_HAS_ACTIVE_RESERVATION');
    await admin.reservation.update({
      where: { id: b.reservationId },
      data: { status: 'COMPLETED' },
    });
    await admin.reservationRoom.update({ where: { id: b.rrId }, data: { status: 'COMPLETED' } });

    expect(
      (await api('post', `/guests/${g.id}/anonymize`, tokDesk).send({ confirm: 'ANONYMIZE' }))
        .status,
    ).toBe(403);
    expect(
      (await api('post', `/guests/${g.id}/anonymize`, tokB, B).send({ confirm: 'ANONYMIZE' }))
        .status,
    ).toBe(404);
    expect((await api('post', `/guests/${g.id}/anonymize`, tokAnon).send({})).status).toBe(422);
    const res = await api('post', `/guests/${g.id}/anonymize`, tokAnon).send({
      confirm: 'ANONYMIZE',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      firstName: 'Anonymisé',
      email: null,
      phone: null,
      address: null,
      idDocNumberMasked: null,
      tags: [],
      notes: null,
      vip: false,
    });
    expect(res.body.anonymizedAt).not.toBeNull();

    const row = await admin.guest.findUniqueOrThrow({ where: { id: g.id } });
    expect(row).toMatchObject({
      idDocNumberEnc: null,
      idDocType: null,
      birthDate: null,
      nationality: null,
    });
    expect(await admin.guestPreference.count({ where: { guestId: g.id } })).toBe(0);
    const comm = await admin.communication.findFirstOrThrow({ where: { guestId: g.id } });
    expect(comm).toMatchObject({ subject: null, body: '[anonymisé]' });
    const acc = await admin.guestAccount.findFirstOrThrow({ where: { guestId: g.id } });
    expect(acc).toMatchObject({ passwordHash: null, isActive: false });
    expect(acc.email).not.toContain(tag);
    // Consent history kept, plus a withdrawal per purpose.
    const consents = await admin.consent.findMany({ where: { guestId: g.id } });
    expect(consents).toHaveLength(3);
    expect(consents.filter((c) => c.source === 'anonymization' && !c.granted)).toHaveLength(2);
    // Financial documents and the legal police record are untouched.
    const inv = await admin.invoice.findFirstOrThrow({
      where: { folio: { reservationId: b.reservationId } },
    });
    expect(JSON.stringify(inv.customerSnapshot)).toContain(`Effacé${tag}`);
    expect(Number(inv.total)).toBe(70_000);
    const police2 = await admin.policeRecord.findUniqueOrThrow({ where: { id: police.id } });
    expect(police2.snapshot).toEqual(police.snapshot);
    expect(police2.guestId).toBe(g.id);
    // Irreversible: nothing can be changed or re-anonymized afterwards.
    expect(
      (await api('post', `/guests/${g.id}/anonymize`, tokAnon).send({ confirm: 'ANONYMIZE' }))
        .status,
    ).toBe(409);
    expect((await api('patch', `/guests/${g.id}`).send({ firstName: 'Retour' })).status).toBe(409);
    expect(
      (await api('put', `/guests/${g.id}/preferences`).send({ preferences: { bed: 'x' } })).status,
    ).toBe(409);
    expect(
      (
        await api('post', `/guests/${g.id}/consents`).send({
          purpose: 'MARKETING',
          granted: true,
          source: 'portal',
        })
      ).status,
    ).toBe(409);
    // Audited, without personal data.
    const audit = await auditOf('guest.anonymize', g.id);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0])).not.toContain(tag);
    // A search no longer finds the person.
    expect(
      (await api('get', `/guests?search=${encodeURIComponent(`Effacé${tag}`)}`)).body.items,
    ).toHaveLength(0);
  });

  it('anonymizes the profiles merged into the guest with it', async () => {
    const { admin } = env.services;
    const tag = uniq();
    const target = await mkGuest({ lastName: `Chain${tag}` });
    const source = await mkGuest({ lastName: `Chain${tag}`, email: `old.${tag}@example.com` });
    await api('post', '/guests/merge').send({ sourceId: source.id, targetId: target.id });
    expect(
      (await api('post', `/guests/${target.id}/anonymize`, tokAnon).send({ confirm: 'ANONYMIZE' }))
        .status,
    ).toBe(200);
    expect(await admin.guest.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({
      email: null,
      firstName: 'Anonymisé',
    });
  });
});

describe('personal data: retention (EX-56)', () => {
  it('proposes guests inactive beyond crm.retention_months, never those with an active reservation', async () => {
    const { admin, settings } = env.services;
    expect((await api('get', '/guests/retention', tokDesk)).status).toBe(403);
    const def = await api('get', '/guests/retention', tokAnon);
    expect(def.body.retentionMonths).toBe(36);
    await settings.set(crmSettings.retentionMonths, 12, { tenantId: A.tenantId, scope: 'TENANT' });
    const old = await mkGuest({ lastName: `Ancien${uniq()}` });
    const oldActive = await mkGuest({ lastName: `AncienActif${uniq()}` });
    const recent = await mkGuest({ lastName: `Recent${uniq()}` });
    await admin.guest.updateMany({
      where: { id: { in: [old.id, oldActive.id] } },
      data: { createdAt: new Date('2020-01-01') },
    });
    await book({ id: oldActive.id });
    const res = await api('get', '/guests/retention?limit=200', tokAnon);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.retentionMonths).toBe(12);
    const ids = res.body.items.map((i: { id: string }) => i.id);
    expect(ids).toContain(old.id);
    expect(ids).not.toContain(oldActive.id);
    expect(ids).not.toContain(recent.id);
    expect(
      (await api('get', '/guests/retention', tokB, B)).body.items.map((i: { id: string }) => i.id),
    ).not.toContain(old.id);
    await expect(
      settings.set(crmSettings.retentionMonths, 1, { tenantId: A.tenantId, scope: 'TENANT' }),
    ).rejects.toThrow();
  });
});

describe('personal data: extended anonymization, export and retention job (FIX-8a)', () => {
  async function stayRequest(guestId: string | null, email: string) {
    return env.services.admin.bookingRequest.create({
      data: {
        tenantId: A.tenantId,
        propertyId: A.propertyId,
        guestId,
        firstName: 'Kossi',
        lastName: 'Demande',
        email,
        phone: '+22890112233',
        arrival: new Date('2027-01-10'),
        departure: new Date('2027-01-12'),
        message: 'Chambre calme svp, allergie aux arachides',
      },
    });
  }

  it('exports the stay and data requests, then anonymizes notes, requests and the ID scan', async () => {
    const { admin } = env.services;
    const tag = uniq();
    const email = `kossi.${tag}@example.com`;
    const g = await mkGuest({ firstName: 'Kossi', lastName: `Notes${tag}`, email });
    const byEmail = await stayRequest(null, email.toUpperCase());
    const linked = await stayRequest(g.id, `autre.${tag}@example.com`);
    const dataReq = await admin.guestDataRequest.create({
      data: { tenantId: A.tenantId, guestId: g.id, note: 'Effacez tout', status: 'REJECTED' },
    });
    const scan = await admin.file.create({
      data: {
        tenantId: A.tenantId,
        key: `t/${A.tenantId}/front-desk/id_scan/${tag}.png`,
        originalName: `cni-${tag}.png`,
        mime: 'image/png',
        size: 10n,
        isSensitive: true,
      },
    });
    await admin.guest.update({ where: { id: g.id }, data: { idDocFileId: scan.id } });
    const r = await book({ id: g.id });
    await admin.reservation.update({
      where: { id: r.reservationId },
      data: { notes: `Arrivée tardive, code porte ${tag}`, status: 'CANCELLED' },
    });
    await admin.reservationRoom.updateMany({
      where: { reservationId: r.reservationId },
      data: { status: 'CANCELLED' },
    });

    // Right of access: booking_requests and guest_data_requests are in the export.
    expect((await api('get', `/guests/${g.id}/export`, tokAnon)).status).toBe(403);
    const exp = await api('get', `/guests/${g.id}/export`, tokExport);
    expect(exp.status, JSON.stringify(exp.body)).toBe(200);
    const reqIds = exp.body.bookingRequests.map((x: { id: string }) => x.id);
    expect(reqIds).toEqual(expect.arrayContaining([byEmail.id, linked.id]));
    expect(exp.body.dataRequests.map((x: { id: string }) => x.id)).toEqual([dataReq.id]);
    // Another tenant never sees the guest.
    expect((await api('get', `/guests/${g.id}/export`, tokB, B)).status).toBe(404);

    const res = await api('post', `/guests/${g.id}/anonymize`, tokAnon).send({
      confirm: 'ANONYMIZE',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    for (const id of [byEmail.id, linked.id]) {
      const br = await admin.bookingRequest.findUniqueOrThrow({ where: { id } });
      expect(br).toMatchObject({ phone: null, message: null, email: 'anonymized@invalid.example' });
    }
    expect(
      (await admin.guestDataRequest.findUniqueOrThrow({ where: { id: dataReq.id } })).note,
    ).toBeNull();
    expect(
      (await admin.reservation.findUniqueOrThrow({ where: { id: r.reservationId } })).notes,
    ).toBeNull();
    const g2 = await admin.guest.findUniqueOrThrow({ where: { id: g.id } });
    expect(g2.idDocFileId).toBeNull();
    expect(
      (await admin.file.findUniqueOrThrow({ where: { id: scan.id } })).originalName,
    ).toBeNull();
  });

  it('retention job: anonymizes past-retention guests, never with an active stay or a balance due', async () => {
    const { admin, settings } = env.services;
    await settings.set(crmSettings.retentionMonths, 12, { tenantId: A.tenantId, scope: 'TENANT' });
    const old = await mkGuest({ lastName: `Expire${uniq()}`, email: `exp.${uniq()}@example.com` });
    const active = await mkGuest({ lastName: `ExpireActif${uniq()}` });
    const owing = await mkGuest({ lastName: `ExpireDoit${uniq()}` });
    const recent = await mkGuest({ lastName: `Recent${uniq()}` });
    const bOld = await mkGuest({ lastName: `ExpireB${uniq()}` }, tokB, B);
    await admin.guest.updateMany({
      where: { id: { in: [old.id, active.id, owing.id, bOld.id] } },
      data: { createdAt: new Date('2019-01-01') },
    });
    await book({ id: active.id }, { arrival: addDay(BD, 30), departure: addDay(BD, 32) });
    const debt = await book({ id: owing.id });
    await admin.reservation.update({
      where: { id: debt.reservationId },
      data: {
        status: 'CHECKED_OUT',
        arrival: new Date('2019-02-01'),
        departure: new Date('2019-02-03'),
      },
    });
    await admin.reservationRoom.updateMany({
      where: { reservationId: debt.reservationId },
      data: {
        status: 'CHECKED_OUT',
        arrival: new Date('2019-02-01'),
        departure: new Date('2019-02-03'),
      },
    });
    const debtRoom = await admin.reservationRoom.findFirstOrThrow({
      where: { reservationId: debt.reservationId },
    });
    await admin.folio.create({
      data: {
        tenantId: A.tenantId,
        propertyId: A.propertyId,
        reservationId: debt.reservationId,
        reservationRoomId: debtRoom.id,
        number: `F-RET-${uniq()}`,
        balance: 15_000n,
      },
    });

    // Disabled: report only, nothing anonymized.
    await settings.set(crmSettings.autoAnonymize, false, { tenantId: A.tenantId, scope: 'TENANT' });
    const off = await runSystem(env.services, A.tenantId, (ctx) => runRetention(ctx));
    expect(off.disabled).toBe(true);
    expect(off.anonymized).toEqual([]);
    expect((await dispatchRetention(env.services)).enqueued).not.toContain(A.tenantId);
    expect(
      (await admin.guest.findUniqueOrThrow({ where: { id: old.id } })).anonymizedAt,
    ).toBeNull();

    await settings.set(crmSettings.autoAnonymize, true, { tenantId: A.tenantId, scope: 'TENANT' });
    expect((await dispatchRetention(env.services)).enqueued).toContain(A.tenantId);
    const rep = await runSystem(env.services, A.tenantId, (ctx) => runRetention(ctx));
    expect(rep.anonymized).toContain(old.id);
    expect(rep.anonymized).not.toContain(active.id);
    expect(rep.anonymized).not.toContain(recent.id);
    expect(rep.anonymized).not.toContain(owing.id);
    expect(rep.skipped.balanceDue).toContain(owing.id);
    expect(
      (await admin.guest.findUniqueOrThrow({ where: { id: old.id } })).anonymizedAt,
    ).not.toBeNull();
    for (const id of [active.id, owing.id, recent.id])
      expect((await admin.guest.findUniqueOrThrow({ where: { id } })).anonymizedAt).toBeNull();
    // Cross-tenant: tenant B is untouched by tenant A's run.
    expect(
      (await admin.guest.findUniqueOrThrow({ where: { id: bOld.id } })).anonymizedAt,
    ).toBeNull();
    // Execution report in the tenant audit trail, without personal data.
    const audit = await eventually(() =>
      admin.auditLog.findFirst({
        where: {
          tenantId: A.tenantId,
          action: 'crm.retention.run',
          after: { path: ['anonymized'], array_contains: [old.id] },
        },
        orderBy: { at: 'desc' },
      }),
    );
    expect(JSON.stringify(audit.after)).toContain(old.id);
    expect(JSON.stringify(audit.after)).not.toContain(old.lastName);
  });
});

// ───────────────────────────── companies ─────────────────────────────

describe('companies (OP-34)', () => {
  const body = (extra: Record<string, unknown> = {}) => ({
    name: `Société ${uniq()}`,
    taxId: `NIF${uniq()}`,
    address: 'Boulevard du 13 Janvier, Lomé',
    contact: {
      name: 'M. Agbodjan',
      email: 'achats@societe.tg',
      phone: '+22890000000',
      position: 'Achats',
    },
    creditLimit: 5_000_000,
    conditions: 'Paiement à 30 jours, petit-déjeuner inclus',
    paymentTermsDays: 30,
    ...extra,
  });

  it('creates, reads, updates and lists with negotiated conditions and the ledger balance', async () => {
    const { admin } = env.services;
    const c = await api('post', '/companies').send(body({ ratePlanId: SA.flex }));
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body).toMatchObject({
      creditLimit: 5_000_000,
      paymentTermsDays: 30,
      ratePlanId: SA.flex,
      ratePlanName: 'Flexible',
      currency: 'XOF',
    });
    const id = c.body.id as string;

    const r = await book({ firstName: 'Voyageur', lastName: `Sté${uniq()}` }, { companyId: id });
    // Account of the company in the city ledger (OP-96), created at first need, with a balance.
    const acc = await api('get', `/city-ledger/accounts/${id}?propertyId=${A.propertyId}`);
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    await admin.folio.update({ where: { id: acc.body.id }, data: { balance: 12_000n } });

    const detail = await api('get', `/companies/${id}`);
    expect(detail.body.reservations).toEqual({ total: 1, active: 1 });
    expect(detail.body.balance).toBe(12_000);
    expect(detail.body.accounts).toEqual([
      expect.objectContaining({ folioId: acc.body.id, balance: 12_000, propertyId: A.propertyId }),
    ]);

    const list = await api('get', `/companies?search=${encodeURIComponent(c.body.name)}`);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].balance).toBe(12_000);
    // Without city_ledger.read the finance figures are hidden.
    const noLedger = await api('get', `/companies/${id}`, tokRead);
    expect(noLedger.body.balance).toBeNull();
    expect(noLedger.body.accounts).toBeNull();
    expect((await api('get', `/companies/${id}`, tokLedger)).body.balance).toBe(12_000);

    const resv = await api('get', `/companies/${id}/reservations`);
    expect(resv.body.items).toEqual([
      expect.objectContaining({ id: r.reservationId, number: r.number, rooms: 1 }),
    ]);

    const upd = await api('patch', `/companies/${id}`).send({
      creditLimit: null,
      conditions: 'Paiement comptant',
      contact: null,
      ratePlanId: null,
    });
    expect(upd.body).toMatchObject({
      creditLimit: null,
      conditions: 'Paiement comptant',
      contact: null,
      ratePlanId: null,
    });
    expect((await auditOf('company.update', id)).length).toBe(1);
  });

  it('validates and protects the data', async () => {
    const b = body();
    expect((await api('post', '/companies').send(b)).status).toBe(201);
    const dup = await api('post', '/companies').send(body({ taxId: b.taxId.toLowerCase() }));
    expect(dup.status).toBe(409);
    expect((await api('post', '/companies').send(body({ creditLimit: -5 }))).status).toBe(422);
    expect((await api('post', '/companies').send(body({ creditLimit: 1.5 }))).status).toBe(422);
    expect((await api('post', '/companies').send(body({ name: 'x' }))).status).toBe(422);
    // A rate plan of another tenant is unknown here.
    expect((await api('post', '/companies').send(body({ ratePlanId: SB.flex }))).status).toBe(422);
    expect((await api('post', '/companies', tokRead).send(body())).status).toBe(403);
  });

  it('is isolated per tenant and refuses deletion with active reservations or an open account', async () => {
    const { admin } = env.services;
    const c = await api('post', '/companies').send(body());
    const id = c.body.id as string;
    expect((await api('get', `/companies/${id}`, tokB, B)).status).toBe(404);
    expect((await api('patch', `/companies/${id}`, tokB, B).send({ name: 'Pirate' })).status).toBe(
      404,
    );
    expect((await api('delete', `/companies/${id}`, tokB, B)).status).toBe(404);
    expect(
      (await api('get', `/companies?search=${encodeURIComponent(c.body.name)}`, tokB, B)).body
        .items,
    ).toHaveLength(0);
    expect((await api('get', '/companies', tokL, L)).body.code).toBe('FEATURE_NOT_IN_PLAN');

    const r = await book({ firstName: 'V', lastName: `Sté${uniq()}` }, { companyId: id });
    const active = await api('delete', `/companies/${id}`);
    expect(active.status).toBe(409);
    await admin.reservation.update({
      where: { id: r.reservationId },
      data: { status: 'CANCELLED' },
    });
    const acc = await api('get', `/city-ledger/accounts/${id}?propertyId=${A.propertyId}`);
    await admin.folio.update({ where: { id: acc.body.id }, data: { balance: 500n } });
    expect((await api('delete', `/companies/${id}`)).status).toBe(409);
    await admin.folio.update({ where: { id: acc.body.id }, data: { balance: 0n } });
    expect((await api('delete', `/companies/${id}`, tokDesk)).status).toBe(200);
    expect((await api('get', `/companies/${id}`)).status).toBe(404);
  });
});

// ───────────────────────────── transversal guards ─────────────────────────────

const WRITES: [Method, string, Record<string, unknown>][] = [
  ['patch', `/guests/${NIL}`, { vip: true }],
  ['put', `/guests/${NIL}/preferences`, { preferences: { bed: 'x' } }],
  ['post', `/guests/${NIL}/communications`, { kind: 'NOTE', body: 'x' }],
  ['post', `/guests/${NIL}/consents`, { purpose: 'MARKETING', granted: true, source: 'portal' }],
  ['post', `/guests/${NIL}/anonymize`, { confirm: 'ANONYMIZE' }],
  ['post', '/guests/merge', { sourceId: NIL, targetId: '00000000-0000-4000-8000-000000000998' }],
  [
    'post',
    '/guests/merge/preview',
    { sourceId: NIL, targetId: '00000000-0000-4000-8000-000000000998' },
  ],
  ['post', '/companies', { name: 'Suspendue SA' }],
  ['patch', `/companies/${NIL}`, { name: 'Autre' }],
  ['delete', `/companies/${NIL}`, {}],
];

describe('suspended subscription: writes refused on every new route, reads still served', () => {
  it.each(WRITES)('%s %s → 402', async (method, path, body) => {
    const res = await api(method, path, tokX, X).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(402);
    expect(res.body.code).toBe('SUBSCRIPTION_SUSPENDED');
  });

  it('still reads the guest file and the companies of a suspended tenant', async () => {
    const g = await env.services.admin.guest.create({
      data: { tenantId: X.tenantId, firstName: 'Lecture', lastName: 'Seule' },
    });
    const profile = await api('get', `/guests/${g.id}/profile`, tokX, X);
    expect(profile.status, JSON.stringify(profile.body)).toBe(200);
    expect((await api('get', '/companies', tokX, X)).status).toBe(200);
    expect((await api('get', `/guests/${g.id}/export`, tokX, X)).status).toBe(200);
  });
});

describe('permission denied on every new route', () => {
  const READS = [
    `/guests/${NIL}/profile`,
    `/guests/${NIL}/stays`,
    `/guests/${NIL}/preferences`,
    `/guests/${NIL}/communications`,
    `/guests/${NIL}/consents`,
    '/companies',
    `/companies/${NIL}`,
    `/companies/${NIL}/reservations`,
  ];
  let nobody: string;
  beforeAll(async () => {
    nobody = await mintToken(env.services.config, {
      sub: await addUser(env.services.admin, A.tenantId, ['reservations.read']),
      tid: A.tenantId,
    });
  });

  it.each(READS)('GET %s → 403 without guests.read', async (path) => {
    expect((await api('get', path, nobody)).status).toBe(403);
  });

  it.each([
    ...WRITES,
    ['get', `/guests/${NIL}/export`, {}] as [Method, string, Record<string, unknown>],
    ['get', '/guests/duplicates', {}] as [Method, string, Record<string, unknown>],
    ['get', '/guests/retention', {}] as [Method, string, Record<string, unknown>],
  ])('%s %s → 403 with guests.read only', async (method, path, body) => {
    const res = await api(method, path, tokRead).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(403);
  });

  it('gates every CRM route on the crm.core feature', async () => {
    for (const [method, path, body] of [
      ...WRITES.slice(1, 7),
      ['get', `/guests/${NIL}/profile`, {}],
      ['get', '/guests/duplicates', {}],
    ] as [Method, string, Record<string, unknown>][]) {
      const res = await api(method, path, tokL, L).send(body);
      expect(res.body.code, `${method} ${path}`).toBe('FEATURE_NOT_IN_PLAN');
    }
  });
});

describe('phone normalization used by the detection', () => {
  it('compares +228 numbers whatever their writing', async () => {
    const rows = await env.services.admin.$queryRaw<{ n: string | null }[]>`
      SELECT hm_norm_phone(p) AS n FROM unnest(ARRAY['+228 90 11 22 33', '00228 90112233', '228 90112233', '90 11 22 33', '12', NULL, '+33 6 12 34 56 78', '0033 6 12 34 56 78']::text[]) AS p`;
    expect(rows.map((r) => r.n)).toEqual([
      '90112233',
      '90112233',
      '90112233',
      '90112233',
      null,
      null,
      '33612345678',
      '33612345678',
    ]);
  });
});
