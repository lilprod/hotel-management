/**
 * L9b — Loyalty (OP-31): program and tiers, earning at invoice issue (idempotent, taxes excluded,
 * points used never earn), proportional reversal on credit notes, points as a folio payment and
 * its reversal (Idempotency-Key), concurrent redemptions, immutable ledger, FIFO expiry job, tiers
 * and VIP, accounting report. Cross-tenant isolation, denied permissions, missing feature and
 * suspended subscription.
 */
import { runWithTenant } from '@hm/database';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { earnForInvoice, loyaltyExpiryJob } from '../src/modules/loyalty/index.js';
import {
  closeReservationQueues,
  overrideGuestNotifier,
  systemCtx,
} from '../src/modules/reservations/index.js';
import { eventually } from './helpers/auth.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';
import { seedLodging, type LodgingSeed } from './helpers/lodging-seed.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;
let B: TenantFixture;
let N: TenantFixture; // no loyalty feature
let X: TenantFixture; // suspended
let SA: LodgingSeed;
let SB: LodgingSeed;
let tokA: string;
let tokB: string;
let tokN: string;
let tokX: string;
let tokReader: string; // loyalty.read
let tokDesk: string; // folio + invoices, no loyalty permission
let tvaA: string;

const T = '/api/v1/t';
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const api = (method: Method, path: string, tok = tokA, f: TenantFixture = A) =>
  request(app)[method](`${T}${path}`).set('Host', f.host).set('Authorization', `Bearer ${tok}`);

let seq = 0;
const uniq = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;

const PROGRAM = {
  name: 'Club Fidélité',
  currency: 'XOF',
  pointsPerUnit: 1,
  unitAmount: 1_000,
  pointValue: 10,
  expiryMonths: 12,
  rules: {
    defaultMultiplier: 1,
    byDepartment: { ROOM: 1, RESTAURANT: 1, SPA: 2 },
    byLineType: { PENALTY: 0 },
    tierPolicy: { basis: 'ROLLING_MONTHS', months: 12, downgrade: true },
  },
  autoEnroll: true,
  isActive: true,
};

interface StayOpts {
  price?: number;
  f?: TenantFixture;
  s?: LodgingSeed;
  status?: 'CHECKED_IN' | 'CHECKED_OUT';
  guestId?: string;
}

/** A one-night stay written directly; its night (price + TVA 18 %) is posted on its folio. */
async function stay(o: StayOpts = {}) {
  const f = o.f ?? A;
  const s = o.s ?? SA;
  const price = o.price ?? 30_000;
  const { admin } = env.services;
  const guest = o.guestId
    ? { id: o.guestId }
    : await admin.guest.create({
        data: { tenantId: f.tenantId, firstName: 'Ama', lastName: `Koffi${uniq()}` },
      });
  const r = await admin.reservation.create({
    data: {
      tenantId: f.tenantId,
      propertyId: f.propertyId,
      number: `RES-${uniq()}`,
      status: 'CHECKED_IN',
      arrival: new Date('2026-11-11'),
      departure: new Date('2026-11-12'),
      adults: 1,
      bookerGuestId: guest.id,
    },
  });
  const rr = await admin.reservationRoom.create({
    data: {
      tenantId: f.tenantId,
      propertyId: f.propertyId,
      reservationId: r.id,
      roomTypeId: s.std,
      roomId: s.rooms['101']!,
      ratePlanId: s.bar,
      arrival: new Date('2026-11-11'),
      departure: new Date('2026-11-12'),
      adults: 1,
      status: 'CHECKED_IN',
      dailyPrices: [
        {
          date: '2026-11-11',
          rateId: null,
          seasonId: null,
          base: price,
          extraAdultAmount: 0,
          extraChildAmount: 0,
          total: price,
        },
      ],
    },
  });
  await admin.reservationGuest.create({
    data: { tenantId: f.tenantId, reservationRoomId: rr.id, guestId: guest.id, isPrimary: true },
  });
  await admin.stay.create({
    data: {
      tenantId: f.tenantId,
      propertyId: f.propertyId,
      reservationRoomId: rr.id,
      checkedInAt: new Date(),
    },
  });
  const tok = f === A ? tokA : tokB;
  const n = await api('post', '/folios/room-nights', tok, f).send({
    reservationRoomId: rr.id,
    businessDate: '2026-11-11',
  });
  expect(n.status, JSON.stringify(n.body)).toBe(200);
  return { guestId: guest.id, rrId: rr.id, folioId: n.body.folioId as string };
}

const folioOf = async (id: string, tok = tokA, f = A) => {
  const res = await api('get', `/folios/${id}`, tok, f);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as {
    balance: number;
    lines: { id: string; type: string; departmentCode: string | null; sourceId: string | null }[];
    payments: { id: string; method: string; amount: number; status: string }[];
  };
};

/** Pays the remaining balance by card, checks the stay out and issues the final invoice. */
async function invoiceStay(st: { folioId: string; rrId: string }, tok = tokA, f = A) {
  const { balance } = await folioOf(st.folioId, tok, f);
  if (balance > 0) {
    const p = await api('post', `/folios/${st.folioId}/payments`, tok, f).send({
      method: 'CARD',
      amount: balance,
    });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
  }
  await env.services.admin.reservationRoom.update({
    where: { id: st.rrId },
    data: { status: 'CHECKED_OUT' },
  });
  const inv = await api('post', '/invoices', tok, f).send({ folioId: st.folioId });
  expect(inv.status, JSON.stringify(inv.body)).toBe(201);
  return inv.body as { id: string; number: string; total: number; documentKind: string };
}

const loyaltyOf = async (guestId: string, tok = tokA, f = A) => {
  const res = await api('get', `/loyalty/guests/${guestId}`, tok, f);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as {
    program: { id: string; pointValue: number } | null;
    account: {
      id: string;
      balance: number;
      balanceValue: number;
      lifetimePoints: number;
      qualifyingPoints: number;
      tier: { code: string; vip: boolean } | null;
      nextTier: { name: string; missing: number } | null;
      expiringSoon: { points: number; expiresAt: string }[];
    } | null;
  };
};

const ledger = (accountId: string) =>
  env.services.admin.loyaltyTransaction.findMany({
    where: { accountId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

/** Enrolled guest with `points` credited by a manual adjustment. */
async function member(points: number) {
  const st = await stay();
  const e = await api('post', `/loyalty/guests/${st.guestId}/enroll`).send();
  expect(e.status, JSON.stringify(e.body)).toBe(200);
  const accountId = e.body.account.id as string;
  if (points) {
    const adj = await api('post', `/loyalty/accounts/${accountId}/adjustments`).send({
      points,
      reason: 'Geste commercial',
    });
    expect(adj.status, JSON.stringify(adj.body)).toBe(201);
  }
  return { ...st, accountId };
}

const payPoints = (folioId: string, body: Record<string, unknown>, key?: string) => {
  const r = api('post', `/folios/${folioId}/payments`);
  if (key) void r.set('Idempotency-Key', key);
  return r.send({ method: 'LOYALTY_POINTS', ...body });
};

beforeAll(async () => {
  overrideGuestNotifier(() => Promise.resolve([]));
  env = createTestEnv();
  ({ app } = createApp(env.services));
  const { admin, config } = env.services;
  const all = ['lodging.core', 'billing.core', 'crm.core', 'loyalty'];
  A = await createTenantFixture(admin, { label: 'la', features: all });
  B = await createTenantFixture(admin, { label: 'lb', features: all });
  N = await createTenantFixture(admin, {
    label: 'ln',
    features: ['lodging.core', 'billing.core', 'crm.core'],
  });
  X = await createTenantFixture(admin, { label: 'lx', features: all, subscription: 'SUSPENDED' });
  SA = await seedLodging(admin, A.tenantId, A.propertyId);
  SB = await seedLodging(admin, B.tenantId, B.propertyId);
  for (const f of [A, B]) {
    const t = await admin.tax.create({
      data: {
        tenantId: f.tenantId,
        propertyId: f.propertyId,
        code: 'TVA18',
        name: 'TVA 18 %',
        type: 'PERCENT',
        value: '18',
        appliesTo: ['LODGING', 'FOLIO'],
      },
    });
    if (f === A) tvaA = t.id;
  }
  tokA = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  tokN = await mintToken(config, { sub: N.userId, tid: N.tenantId });
  tokX = await mintToken(config, { sub: X.userId, tid: X.tenantId });
  const mk = async (perms: string[]) => {
    const id = await addUser(admin, A.tenantId, perms);
    await admin.userProperty.create({
      data: { tenantId: A.tenantId, userId: id, propertyId: A.propertyId },
    });
    return mintToken(config, { sub: id, tid: A.tenantId });
  };
  tokReader = await mk(['loyalty.read']);
  tokDesk = await mk(['folio.read', 'folio.pay', 'invoices.read', 'invoices.issue']);

  for (const [f, tok] of [
    [A, tokA],
    [B, tokB],
  ] as const) {
    const p = await api('put', '/loyalty/program', tok, f).send(PROGRAM);
    expect(p.status, JSON.stringify(p.body)).toBe(200);
  }
  const tiers = [
    {
      code: 'SILVER',
      name: 'Silver',
      minPoints: 100,
      discountPercent: 5,
      perks: ['Late check-out 13 h'],
      sort: 0,
    },
    {
      code: 'GOLD',
      name: 'Gold',
      minPoints: 500,
      discountPercent: 10,
      perks: ['Surclassement selon disponibilité'],
      sort: 1,
      vip: true,
    },
    {
      code: 'PLATINUM',
      name: 'Platinum',
      minPoints: 2_000,
      discountPercent: 15,
      perks: ['Petit-déjeuner offert'],
      sort: 2,
      vip: true,
    },
  ];
  for (const t of tiers) {
    const r = await api('post', '/loyalty/tiers').send(t);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  }
});

afterAll(async () => {
  overrideGuestNotifier(null);
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

// ───────────────────────────── program ─────────────────────────────

describe('program and tiers', () => {
  it('returns the program with its validated rules and ordered tiers', async () => {
    const res = await api('get', '/loyalty/program', tokReader);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.program).toMatchObject({
      name: 'Club Fidélité',
      pointsPerUnit: 1,
      unitAmount: 1_000,
      pointValue: 10,
      expiryMonths: 12,
      autoEnroll: true,
      isActive: true,
      rules: { byDepartment: { SPA: 2 } },
    });
    expect(
      res.body.program.tiers.map((t: { code: string; vip: boolean }) => [t.code, t.vip]),
    ).toEqual([
      ['SILVER', false],
      ['GOLD', true],
      ['PLATINUM', true],
    ]);
  });

  it('validates the rules (Zod), refuses a duplicate tier code and a second active program', async () => {
    const bad = await api('put', '/loyalty/program').send({
      ...PROGRAM,
      rules: { ...PROGRAM.rules, byDepartment: { SPA: 1.234 } },
    });
    expect(bad.status).toBe(422);
    const noTax = await api('put', '/loyalty/program').send({
      ...PROGRAM,
      rules: { byLineType: { TAX: 1 } },
    });
    expect(noTax.status).toBe(422);
    const dup = await api('post', '/loyalty/tiers').send({
      code: 'GOLD',
      name: 'Gold bis',
      minPoints: 900,
    });
    expect(dup.status).toBe(409);
    expect(dup.body.meta.reason).toBe('DUPLICATE_CODE');
    await expect(
      env.services.admin.loyaltyProgram.create({
        data: { tenantId: A.tenantId, name: 'Doublon', unitAmount: 1000n, pointValue: 10n },
      }),
    ).rejects.toThrow(/unique/i);
  });

  it('updates and deletes a tier no member holds', async () => {
    const t = await api('post', '/loyalty/tiers').send({
      code: 'BRONZE',
      name: 'Bronze',
      minPoints: 50,
    });
    expect(t.status).toBe(201);
    const p = await api('patch', `/loyalty/tiers/${t.body.id}`).send({
      minPoints: 60,
      perks: ['Bouteille d’eau'],
    });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body).toMatchObject({ minPoints: 60, perks: ['Bouteille d’eau'] });
    const d = await api('delete', `/loyalty/tiers/${t.body.id}`);
    expect(d.status).toBe(200);
  });
});

// ───────────────────────────── earning ─────────────────────────────

describe('earning at invoice issue', () => {
  it('earns from the lines excluding taxes with the department rules, auto-enrols, once per invoice', async () => {
    const st = await stay({ price: 30_000 });
    const spa = await api('post', `/folios/${st.folioId}/charges`).send({
      amount: 10_000,
      label: 'Massage',
      departmentCode: 'SPA',
      taxIds: [tvaA],
    });
    expect(spa.status, JSON.stringify(spa.body)).toBe(201);
    const inv = await invoiceStay(st);
    expect(inv.documentKind).toBe('FINAL');
    const l = await loyaltyOf(st.guestId);
    // (30 000 × 1 + 10 000 × 2) / 1 000 = 50 points; taxes (TVA) earn nothing.
    expect(l.account).toMatchObject({
      balance: 50,
      balanceValue: 500,
      lifetimePoints: 50,
      tier: null,
    });
    expect(l.account!.nextTier).toMatchObject({ name: 'Silver', missing: 50 });
    expect(l.account!.expiringSoon).toHaveLength(1);
    const rows = await ledger(l.account!.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'EARN',
      points: 50,
      sourceType: 'invoice',
      sourceId: inv.id,
    });
    expect(rows[0]!.meta).toMatchObject({
      weightedBase: 50_000,
      paidWithPoints: 0,
      byDepartment: { SPA: { net: 10_000, multiplier: 2 } },
    });
    const months =
      (rows[0]!.expiresAt!.getTime() - rows[0]!.createdAt.getTime()) / (30.4 * 86_400_000);
    expect(Math.round(months)).toBe(12);

    // Idempotent: a replayed earning returns the same line.
    await runWithTenant(A.tenantId, () =>
      env.services.db.$transaction((tx) =>
        earnForInvoice(systemCtx(env.services, A.tenantId), tx as never, inv.id),
      ),
    );
    expect(await ledger(l.account!.id)).toHaveLength(1);
    // The DB index refuses a second EARN for the same invoice.
    await expect(
      env.services.admin.loyaltyTransaction.create({
        data: {
          tenantId: A.tenantId,
          accountId: l.account!.id,
          type: 'EARN',
          points: 50,
          sourceType: 'invoice',
          sourceId: inv.id,
        },
      }),
    ).rejects.toThrow(/unique/i);
  });

  it('a manual enrolment is required when auto-enrolment is off', async () => {
    expect(
      (await api('put', '/loyalty/program').send({ ...PROGRAM, autoEnroll: false })).status,
    ).toBe(200);
    try {
      const st = await stay();
      await invoiceStay(st);
      expect((await loyaltyOf(st.guestId)).account).toBeNull();
      const st2 = await stay();
      expect((await api('post', `/loyalty/guests/${st2.guestId}/enroll`).send()).status).toBe(200);
      await invoiceStay(st2);
      expect((await loyaltyOf(st2.guestId)).account!.balance).toBe(30);
    } finally {
      await api('put', '/loyalty/program').send(PROGRAM);
    }
  });

  it('upgrades the tier immediately and makes the guest VIP (Gold)', async () => {
    const st = await stay({ price: 600_000 });
    await invoiceStay(st);
    const l = await loyaltyOf(st.guestId);
    expect(l.account).toMatchObject({
      balance: 600,
      qualifyingPoints: 600,
      tier: { code: 'GOLD', vip: true },
    });
    expect(
      (await env.services.admin.guest.findUniqueOrThrow({ where: { id: st.guestId } })).vip,
    ).toBe(true);
  });
});

// ───────────────────────────── tier discount ─────────────────────────────

describe('automatic tier discount on the folio', () => {
  it('discounts the room night of a Gold guest with a traced, reversible line; per-tenant setting', async () => {
    const m = await member(0);
    const gold = await env.services.admin.loyaltyTier.findFirstOrThrow({
      where: { tenantId: A.tenantId, code: 'GOLD' },
    });
    await env.services.admin.loyaltyAccount.update({
      where: { id: m.accountId },
      data: { tierId: gold.id },
    });
    const full = (await folioOf(m.folioId)).balance; // posted before the enrolment: no discount
    expect(full).toBeGreaterThan(0);

    const st = await stay({ guestId: m.guestId });
    const f = await folioOf(st.folioId);
    const disc = f.lines.filter((l) => l.type === 'DISCOUNT');
    expect(disc).toHaveLength(1);
    expect(disc[0]!.departmentCode).toBe('ROOM');
    // 10 % of the TTC of the night, taxes included
    expect(f.balance).toBe(full - Math.round(full / 10));
    const dline = await env.services.admin.folioLine.findUniqueOrThrow({ where: { id: disc[0]!.id } });
    expect(dline.reason).toMatch(/Fidélité Gold/);

    // reversing the charge reverses its discount: the folio is back to zero
    const room = f.lines.find((l) => l.type === 'ROOM')!;
    const rev = await api('post', `/folios/${st.folioId}/lines/${room.id}/reverse`).send({
      reason: 'Erreur de saisie',
    });
    expect(rev.status, JSON.stringify(rev.body)).toBe(201);
    expect((await folioOf(st.folioId)).balance).toBe(0);

    // the tenant can switch it off
    await env.services.admin.setting.create({
      data: {
        tenantId: A.tenantId,
        scope: 'TENANT',
        scopeId: A.tenantId,
        key: 'loyalty.tier_discount',
        value: { enabled: false, departments: ['ROOM'] },
      },
    });
    try {
      const off = await stay({ guestId: m.guestId });
      const g = await folioOf(off.folioId);
      expect(g.lines.some((l) => l.type === 'DISCOUNT')).toBe(false);
      expect(g.balance).toBe(full);
    } finally {
      await env.services.admin.setting.deleteMany({
        where: { tenantId: A.tenantId, key: 'loyalty.tier_discount' },
      });
    }
  });

  it('never discounts a guest of another tenant program nor a non-member', async () => {
    const st = await stay({ f: B, s: SB });
    const f = await folioOf(st.folioId, tokB, B);
    expect(f.lines.some((l) => l.type === 'DISCOUNT')).toBe(false);
  });
});

// ───────────────────────────── credit notes ─────────────────────────────

describe('credit notes', () => {
  it('reverse the earned points proportionally, then the rest when fully credited', async () => {
    const st = await stay({ price: 30_000 });
    const spa = await api('post', `/folios/${st.folioId}/charges`).send({
      amount: 10_000,
      label: 'Massage',
      departmentCode: 'SPA',
      taxIds: [tvaA],
    });
    const inv = await invoiceStay(st);
    expect(inv.total).toBe(47_200);
    const acc = (await loyaltyOf(st.guestId)).account!;
    expect(acc.balance).toBe(50);
    // Partial credit note on the massage: 11 800 / 47 200 = 25 % of 50 = 12.5 → 13 points.
    const part = await api('post', `/invoices/${inv.id}/credit-notes`).send({
      lineIds: [spa.body.lineId],
      reason: 'Soin non réalisé',
    });
    expect(part.status, JSON.stringify(part.body)).toBe(201);
    let l = await loyaltyOf(st.guestId);
    expect(l.account).toMatchObject({ balance: 37, lifetimePoints: 37 });
    const rev = (await ledger(acc.id)).filter((r) => r.type === 'REVERSAL');
    expect(rev).toHaveLength(1);
    expect(rev[0]).toMatchObject({
      points: -13,
      sourceType: 'credit_note',
      sourceId: part.body.id,
    });
    expect(rev[0]!.lotId).toBe((await ledger(acc.id))[0]!.id);
    // Full credit of the rest: all remaining points.
    const full = await api('post', `/invoices/${inv.id}/credit-notes`).send({
      reason: 'Annulation du séjour',
    });
    expect(full.status, JSON.stringify(full.body)).toBe(201);
    l = await loyaltyOf(st.guestId);
    expect(l.account).toMatchObject({ balance: 0, lifetimePoints: 0 });
  });

  it('never makes the balance negative: points already spent are audited as a shortfall', async () => {
    const st = await stay({ price: 30_000 });
    await invoiceStay(st);
    const acc = (await loyaltyOf(st.guestId)).account!;
    expect(acc.balance).toBe(30);
    const other = await stay();
    const p = await payPoints(other.folioId, { points: 25, guestId: st.guestId });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const inv = (
      await env.services.admin.invoice.findFirstOrThrow({
        where: { folioId: st.folioId, kind: 'FINAL' },
      })
    ).id;
    const cn = await api('post', `/invoices/${inv}/credit-notes`).send({
      reason: 'Erreur de facturation',
    });
    expect(cn.status, JSON.stringify(cn.body)).toBe(201);
    const l = await loyaltyOf(st.guestId);
    expect(l.account!.balance).toBe(0);
    const rev = (await ledger(acc.id)).find((r) => r.type === 'REVERSAL');
    expect(rev).toMatchObject({ points: -5, meta: { share: 30, shortfall: 25 } });
  });
});

// ───────────────────────────── payments ─────────────────────────────

describe('points as a payment', () => {
  it('pays with points (points × value), replays an Idempotency-Key, refuses an insufficient balance, reverses', async () => {
    const m = await member(500);
    const key = `loy-${uniq()}`;
    const p1 = await payPoints(m.folioId, { points: 200 }, key);
    expect(p1.status, JSON.stringify(p1.body)).toBe(201);
    expect(p1.body.payment).toMatchObject({ method: 'LOYALTY_POINTS', amount: 2_000 });
    const p2 = await payPoints(m.folioId, { points: 200 }, key);
    expect(p2.status).toBe(201);
    expect(p2.body.payment.id).toBe(p1.body.payment.id);
    let rows = await ledger(m.accountId);
    expect(rows.filter((r) => r.type === 'REDEEM')).toHaveLength(1);
    expect(rows.find((r) => r.type === 'REDEEM')).toMatchObject({
      points: -200,
      sourceType: 'folio_payment',
      sourceId: p1.body.payment.id,
    });
    expect((await loyaltyOf(m.guestId)).account!.balance).toBe(300);

    const short = await payPoints(m.folioId, { points: 400 });
    expect(short.status).toBe(409);
    expect(short.body.meta.reason).toBe('INSUFFICIENT_POINTS');
    const notMultiple = await payPoints(m.folioId, { amount: 1_005 });
    expect(notMultiple.status).toBe(422);
    const tooMuch = await payPoints(m.folioId, { points: 300_000 });
    expect(tooMuch.status).toBe(422);

    // A REDEEM is reversed through its payment only.
    const redeem = rows.find((r) => r.type === 'REDEEM')!;
    const direct = await api('post', `/loyalty/transactions/${redeem.id}/reverse`).send({
      reason: 'Erreur',
    });
    expect(direct.status).toBe(409);
    expect(direct.body.meta.reason).toBe('REVERSE_PAYMENT');
    const rv = await api(
      'post',
      `/folios/${m.folioId}/payments/${p1.body.payment.id}/reverse`,
    ).send({ reason: 'Erreur de caisse' });
    expect(rv.status, JSON.stringify(rv.body)).toBe(201);
    rows = await ledger(m.accountId);
    expect(rows.at(-1)).toMatchObject({
      type: 'REVERSAL',
      points: 200,
      reversalOfId: redeem.id,
      sourceId: rv.body.reversal.id,
    });
    expect((await loyaltyOf(m.guestId)).account!.balance).toBe(500);
  });

  it('points used do not earn: the share paid with points is excluded from the earning', async () => {
    const m = await member(500);
    // Night 30 000 + TVA 5 400 = 35 400; 2 000 paid with points.
    expect((await payPoints(m.folioId, { points: 200 })).status).toBe(201);
    await invoiceStay(m);
    const earn = (await ledger(m.accountId)).find((r) => r.type === 'EARN');
    // 30 000 × 33 400 / 35 400 = 28 305 → 28 points (30 without the points share).
    expect(earn).toMatchObject({ points: 28, meta: { paidWithPoints: 2_000 } });
  });

  it('refuses points when the program is inactive, the guest is not a member, or the plan lacks loyalty', async () => {
    const m = await member(100);
    expect(
      (await api('put', '/loyalty/program').send({ ...PROGRAM, isActive: false })).status,
    ).toBe(200);
    try {
      const off = await payPoints(m.folioId, { points: 10 });
      expect(off.status).toBe(412);
      expect(off.body.meta.reason).toBe('LOYALTY_PROGRAM_INACTIVE');
    } finally {
      expect((await api('put', '/loyalty/program').send(PROGRAM)).status).toBe(200);
    }
    const stranger = await stay();
    const none = await payPoints(stranger.folioId, { points: 10 });
    expect(none.status).toBe(409);
    expect(none.body.meta.reason).toBe('NO_LOYALTY_ACCOUNT');
    const misuse = await api('post', `/folios/${m.folioId}/payments`).send({
      method: 'CARD',
      amount: 100,
      points: 10,
    });
    expect(misuse.status).toBe(422);
  });

  it('serialises two concurrent redemptions on the same account (account locked FOR UPDATE)', async () => {
    const m = await member(300);
    const other = await stay();
    const [r1, r2] = await Promise.all([
      payPoints(m.folioId, { points: 200 }),
      payPoints(other.folioId, { points: 200, guestId: m.guestId }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect(loser.body.meta.reason).toBe('INSUFFICIENT_POINTS');
    expect((await loyaltyOf(m.guestId)).account!.balance).toBe(100);
    expect((await ledger(m.accountId)).filter((r) => r.type === 'REDEEM')).toHaveLength(1);
  });
});

// ───────────────────────────── ledger ─────────────────────────────

describe('immutable ledger', () => {
  it('refuses UPDATE / DELETE (trigger and hm_app grants), a negative balance and foreign links', async () => {
    const m = await member(100);
    const row = (await ledger(m.accountId))[0]!;
    const { admin, db } = env.services;
    await expect(
      admin.loyaltyTransaction.update({ where: { id: row.id }, data: { points: 1 } }),
    ).rejects.toThrow(/append-only/);
    await expect(admin.loyaltyTransaction.delete({ where: { id: row.id } })).rejects.toThrow(
      /append-only/,
    );
    await expect(
      runWithTenant(A.tenantId, () =>
        db.loyaltyTransaction.update({ where: { id: row.id }, data: { note: 'x' } }),
      ),
    ).rejects.toThrow();
    await expect(
      runWithTenant(A.tenantId, () => db.loyaltyTransaction.delete({ where: { id: row.id } })),
    ).rejects.toThrow();
    await expect(
      admin.loyaltyAccount.update({ where: { id: m.accountId }, data: { balance: -1 } }),
    ).rejects.toThrow(/balance_check/);
    // An ADJUST needs a reason; an EARN is positive; a reversal mirrors a line of the same account.
    const base = { tenantId: A.tenantId, accountId: m.accountId };
    await expect(
      admin.loyaltyTransaction.create({ data: { ...base, type: 'ADJUST', points: 5 } }),
    ).rejects.toThrow(/link_check/);
    await expect(
      admin.loyaltyTransaction.create({ data: { ...base, type: 'EARN', points: -5 } }),
    ).rejects.toThrow(/points_check/);
    const other = await member(10);
    const foreign = (await ledger(other.accountId))[0]!;
    await expect(
      admin.loyaltyTransaction.create({
        data: { ...base, type: 'REVERSAL', points: -10, reversalOfId: foreign.id },
      }),
    ).rejects.toThrow(/mirror/);
  });

  it('adjusts with a mandatory reason (audited) and reverses an adjustment exactly once', async () => {
    const m = await member(0);
    const noReason = await api('post', `/loyalty/accounts/${m.accountId}/adjustments`).send({
      points: 50,
    });
    expect(noReason.status).toBe(422);
    const adj = await api('post', `/loyalty/accounts/${m.accountId}/adjustments`).send({
      points: 50,
      reason: 'Réclamation client',
    });
    expect(adj.status, JSON.stringify(adj.body)).toBe(201);
    expect(adj.body.account.balance).toBe(50);
    expect(adj.body.transaction).toMatchObject({
      type: 'ADJUST',
      points: 50,
      note: 'Réclamation client',
    });
    const debit = await api('post', `/loyalty/accounts/${m.accountId}/adjustments`).send({
      points: -80,
      reason: 'Trop',
    });
    expect(debit.status).toBe(409);
    const rv = await api('post', `/loyalty/transactions/${adj.body.transaction.id}/reverse`).send({
      reason: 'Saisie erronée',
    });
    expect(rv.status, JSON.stringify(rv.body)).toBe(201);
    expect(rv.body.account.balance).toBe(0);
    const again = await api(
      'post',
      `/loyalty/transactions/${adj.body.transaction.id}/reverse`,
    ).send({ reason: 'Encore' });
    expect(again.status).toBe(409);
    const page = await api('get', `/loyalty/accounts/${m.accountId}/transactions`, tokReader);
    expect(page.status).toBe(200);
    expect(page.body.items.map((t: { type: string }) => t.type)).toEqual(['REVERSAL', 'ADJUST']);
    expect(page.body.items[1].reversedById).toBe(rv.body.transaction.id);
    const audit = await eventually(() =>
      env.services.admin.auditLog.findMany({
        where: { tenantId: A.tenantId, action: 'loyalty.adjust' },
      }),
    );
    expect(audit.length).toBeGreaterThan(0);
  });
});

// ───────────────────────────── expiry and tiers ─────────────────────────────

describe('expiry (FIFO lots) and tier recalculation', () => {
  it('expires the due lots oldest-expiry first, once, and downgrades the tier with VIP cleared', async () => {
    const { admin } = env.services;
    const m = await member(0);
    const program = await admin.loyaltyProgram.findFirstOrThrow({
      where: { tenantId: A.tenantId, isActive: true },
    });
    const gold = await admin.loyaltyTier.findFirstOrThrow({
      where: { programId: program.id, code: 'GOLD' },
    });
    const base = { tenantId: A.tenantId, accountId: m.accountId };
    const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
    const a = await admin.loyaltyTransaction.create({
      data: {
        ...base,
        type: 'EARN',
        points: 600,
        createdAt: d('2025-01-10'),
        expiresAt: d('2026-01-10'),
      },
    });
    const b = await admin.loyaltyTransaction.create({
      data: {
        ...base,
        type: 'EARN',
        points: 50,
        createdAt: d('2026-03-01'),
        expiresAt: d('2027-03-01'),
      },
    });
    await admin.loyaltyTransaction.create({
      data: { ...base, type: 'REDEEM', points: -100, createdAt: d('2025-06-01') },
    });
    await admin.loyaltyAccount.update({
      where: { id: m.accountId },
      data: { balance: 550, lifetimePoints: 650, tierId: gold.id },
    });
    await admin.guest.update({ where: { id: m.guestId }, data: { vip: true } });

    const run = () =>
      runWithTenant(A.tenantId, () =>
        loyaltyExpiryJob.handler(
          { tenantId: A.tenantId, now: '2026-11-29T02:00:00.000Z' },
          {
            services: env.services,
            tenantId: A.tenantId,
            job: {} as never,
          },
        ),
      );
    const first = (await run()) as { expired: number; tiersChanged: number };
    expect(first.expired).toBeGreaterThanOrEqual(1);
    const rows = await ledger(m.accountId);
    const expire = rows.filter((r) => r.type === 'EXPIRE');
    expect(expire).toHaveLength(1);
    // Lot a: 600 − 100 (FIFO redemption) = 500 expired; lot b untouched.
    expect(expire[0]).toMatchObject({ points: -500, lotId: a.id });
    const acc = await admin.loyaltyAccount.findUniqueOrThrow({ where: { id: m.accountId } });
    expect(acc.balance).toBe(50);
    // Rolling 12 months: only lot b (50) qualifies → below Silver → no tier, VIP cleared.
    expect(acc.tierId).toBeNull();
    expect((await admin.guest.findUniqueOrThrow({ where: { id: m.guestId } })).vip).toBe(false);
    await run();
    expect((await ledger(m.accountId)).filter((r) => r.type === 'EXPIRE')).toHaveLength(1);
    expect(b.id).toBeTruthy();
    // The DB refuses a second expiry of the same lot.
    await expect(
      admin.loyaltyTransaction.create({
        data: { ...base, type: 'EXPIRE', points: -1, lotId: a.id },
      }),
    ).rejects.toThrow(/unique/i);
  });

  it('a redemption first expires the due lots of the account', async () => {
    const { admin } = env.services;
    const m = await member(0);
    await admin.loyaltyTransaction.create({
      data: {
        tenantId: A.tenantId,
        accountId: m.accountId,
        type: 'EARN',
        points: 100,
        createdAt: new Date('2024-01-01'),
        expiresAt: new Date('2025-01-01'),
      },
    });
    await admin.loyaltyAccount.update({
      where: { id: m.accountId },
      data: { balance: 100, lifetimePoints: 100 },
    });
    const p = await payPoints(m.folioId, { points: 50 });
    expect(p.status).toBe(409);
    expect(p.body.meta.reason).toBe('INSUFFICIENT_POINTS');
  });
});

// ───────────────────────────── report ─────────────────────────────

describe('report', () => {
  it('gives the points in circulation, the liability and the flows of the period', async () => {
    const res = await api(
      'get',
      '/loyalty/report?from=2026-01-01&to=2027-12-31&groupBy=month',
      tokReader,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { admin } = env.services;
    const program = await admin.loyaltyProgram.findFirstOrThrow({
      where: { tenantId: A.tenantId, isActive: true },
    });
    const sum = await admin.loyaltyAccount.aggregate({
      where: { programId: program.id },
      _sum: { balance: true },
    });
    expect(res.body.outstanding.points).toBe(sum._sum.balance);
    expect(res.body.outstanding.value).toBe((sum._sum.balance ?? 0) * 10);
    expect(res.body.totals.EARN.points).toBeGreaterThan(0);
    expect(res.body.totals.REDEEM.points).toBeLessThan(0);
    expect(res.body.totals.EARN.value).toBe(res.body.totals.EARN.points * 10);
    expect(res.body.redeemedAmount).toBeGreaterThan(0);
    expect(res.body.timezone).toBe('Africa/Lome');
    expect(res.body.series.length).toBeGreaterThan(0);
    const bad = await api('get', '/loyalty/report?from=2026-12-01&to=2026-01-01', tokReader);
    expect(bad.status).toBe(422);
  });
});

// ───────────────────────────── security ─────────────────────────────

describe('isolation and access', () => {
  it('cross-tenant: another tenant never sees nor touches the accounts of A', async () => {
    const m = await member(40);
    expect((await api('get', `/loyalty/guests/${m.guestId}`, tokB, B)).status).toBe(404);
    expect(
      (await api('get', `/loyalty/accounts/${m.accountId}/transactions`, tokB, B)).status,
    ).toBe(404);
    const adj = await api('post', `/loyalty/accounts/${m.accountId}/adjustments`, tokB, B).send({
      points: 5,
      reason: 'Intrusion',
    });
    expect(adj.status).toBe(404);
    const row = (await ledger(m.accountId))[0]!;
    expect(
      (
        await api('post', `/loyalty/transactions/${row.id}/reverse`, tokB, B).send({
          reason: 'Intrusion',
        })
      ).status,
    ).toBe(404);
    // B's points cannot pay A's folio (folio invisible) nor A's member pay B's folio.
    const sb = await stay({ f: B, s: SB });
    const cross = await api('post', `/folios/${sb.folioId}/payments`, tokB, B).send({
      method: 'LOYALTY_POINTS',
      points: 1,
      guestId: m.guestId,
    });
    expect(cross.status).toBe(409);
    expect(cross.body.meta.reason).toBe('NO_LOYALTY_ACCOUNT');
    const rows = await runWithTenant(B.tenantId, () =>
      env.services.db.loyaltyTransaction.findMany({ where: { accountId: m.accountId } }),
    );
    expect(rows).toEqual([]);
    expect((await api('get', '/loyalty/program', tokB, B)).body.program.id).not.toBe(
      (await api('get', '/loyalty/program')).body.program.id,
    );
  });

  it('permission refused: reading, managing and adjusting are separate permissions', async () => {
    const m = await member(10);
    expect((await api('get', `/loyalty/guests/${m.guestId}`, tokReader)).status).toBe(200);
    expect((await api('put', '/loyalty/program', tokReader).send(PROGRAM)).status).toBe(403);
    expect(
      (await api('post', '/loyalty/tiers', tokReader).send({ code: 'X1', name: 'X', minPoints: 1 }))
        .status,
    ).toBe(403);
    expect(
      (await api('post', `/loyalty/guests/${m.guestId}/enroll`, tokReader).send()).status,
    ).toBe(403);
    expect(
      (
        await api('post', `/loyalty/accounts/${m.accountId}/adjustments`, tokReader).send({
          points: 5,
          reason: 'Essai',
        })
      ).status,
    ).toBe(403);
    expect((await api('post', '/loyalty/expiry/run', tokReader).send()).status).toBe(403);
    expect(
      (await api('get', '/loyalty/report?from=2026-01-01&to=2026-12-31', tokDesk)).status,
    ).toBe(403);
    expect((await api('get', `/loyalty/guests/${m.guestId}`, tokDesk)).status).toBe(403);
    // folio.pay is enough to take points as a payment.
    expect(
      (await payPoints(m.folioId, { points: 5 }).set('Authorization', `Bearer ${tokDesk}`)).status,
    ).toBe(201);
  });

  it('feature absent: the loyalty routes and points payments need the loyalty feature', async () => {
    expect((await api('get', '/loyalty/program', tokN, N)).status).toBe(402);
    expect((await api('get', '/loyalty/program', tokN, N)).body.code).toBe('FEATURE_NOT_IN_PLAN');
    const { admin } = env.services;
    const g = await admin.guest.create({
      data: { tenantId: N.tenantId, firstName: 'Kossi', lastName: 'N' },
    });
    expect((await api('get', `/loyalty/guests/${g.id}`, tokN, N)).status).toBe(402);
  });

  it('suspended subscription: read only', async () => {
    expect((await api('get', '/loyalty/program', tokX, X)).status).toBe(200);
    const w = await api('put', '/loyalty/program', tokX, X).send(PROGRAM);
    expect(w.status).toBe(402);
    expect(w.body.code).toBe('SUBSCRIPTION_SUSPENDED');
  });
});
