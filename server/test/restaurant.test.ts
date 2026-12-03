import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { QueueFactory, relayOutbox } from '../src/jobs/index.js';
import { remainingCovers } from '../src/modules/restaurant/table-reservations.js';
import { kitchenTicket, TICKET_WIDTH } from '../src/modules/restaurant/kitchen.js';
import { setMenuAvailabilityProvider } from '../src/modules/restaurant/index.js';
import {
  ManualPaymentProvider,
  NoneFiscalInvoiceProvider,
  ProviderRegistry,
} from '../src/lib/providers/index.js';
import { closeReservationQueues } from '../src/modules/reservations/index.js';
import { overrideNotificationDeps } from '../src/modules/notifications/index.js';
import { departmentsFromPermissions, type RealtimeEmitter } from '../src/realtime/socket.js';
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
let tokWaiter: string;
let tokManager: string;
let tokCashier: string;
let tokChef: string;
let tvaA: string;
let outletId: string;
let barId: string;
const tables: Record<string, string> = {};
const items: Record<string, string> = {};
let categoryId: string;

const T = '/api/v1/t/restaurant';
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (method: Method, f: TenantFixture, tok: string, path: string) =>
  request(app)[method](`${T}${path}`).set('Host', f.host).set('Authorization', `Bearer ${tok}`);
const asA = (method: Method, path: string, tok = tokA) => call(method, A, tok, path);
const waiter = (method: Method, path: string) => asA(method, path, tokWaiter);
const manager = (method: Method, path: string) => asA(method, path, tokManager);

const ok = <R extends { status: number; body: unknown }>(r: R, status = 200): R => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r;
};

async function staff(tenant: TenantFixture, permissions: string[]) {
  const id = await addUser(env.services.admin, tenant.tenantId, permissions);
  await env.services.admin.userProperty.create({
    data: { tenantId: tenant.tenantId, userId: id, propertyId: tenant.propertyId },
  });
  return { id, token: await mintToken(env.services.config, { sub: id, tid: tenant.tenantId }) };
}

let seq = 0;
/** A stay written directly: in-house guest of room 101. */
async function inHouse(opts: { allergies?: string } = {}) {
  const { admin } = env.services;
  const guest = await admin.guest.create({
    data: {
      tenantId: A.tenantId,
      firstName: 'Kofi',
      lastName: `Agbeko${seq++}`,
      email: `k${seq}@x.test`,
    },
  });
  if (opts.allergies) {
    const pref = await admin.guestPreference.create({
      data: { tenantId: A.tenantId, guestId: guest.id, key: 'allergies', value: opts.allergies },
    });
    void pref;
  }
  const r = await admin.reservation.create({
    data: {
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      number: `RES-R${Date.now()}${seq}`,
      status: 'CHECKED_IN',
      arrival: new Date('2026-11-10'),
      departure: new Date('2026-11-20'),
      adults: 1,
      children: 0,
      bookerGuestId: guest.id,
    },
  });
  const roomNo = ['101', '102', '103'][seq % 3]!;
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
    data: { tenantId: A.tenantId, reservationRoomId: rr.id, guestId: guest.id, isPrimary: true },
  });
  const stay = await admin.stay.create({
    data: {
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      reservationRoomId: rr.id,
      checkedInAt: new Date(),
    },
  });
  return { guestId: guest.id, stayId: stay.id, roomId: SA.rooms[roomNo]!, rrId: rr.id };
}

const mkTable = async (number: string, capacity = 4) => {
  const r = ok(
    await manager('post', `/outlets/${outletId}/tables`).send({ number, capacity }),
    201,
  );
  tables[number] = r.body.id as string;
  return r.body.id as string;
};

const newOrder = async (tableNumber: string, extra: Record<string, unknown> = {}) =>
  ok(
    await waiter('post', '/orders').send({
      outletId,
      type: 'DINE_IN',
      tableId: tables[tableNumber],
      covers: 2,
      ...extra,
    }),
    201,
  ).body;

const addLines = (orderId: string, lines: { menuItemId: string; qty: number }[], ack = false) =>
  waiter('post', `/orders/${orderId}/items`).send({ items: lines, acknowledgeAllergies: ack });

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
  const features = ['lodging.core', 'billing.core', 'restaurant'];
  A = await createTenantFixture(admin, { label: 'ra', features });
  B = await createTenantFixture(admin, { label: 'rb', features });
  NOFEAT = await createTenantFixture(admin, {
    label: 'rn',
    features: ['lodging.core', 'billing.core'],
  });
  SUSP = await createTenantFixture(admin, { label: 'rs', features, subscription: 'SUSPENDED' });
  SA = await seedLodging(admin, A.tenantId, A.propertyId);
  const tva = await admin.tax.create({
    data: {
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      code: 'TVA18',
      name: 'TVA 18 %',
      type: 'PERCENT',
      value: '18',
      appliesTo: ['FOLIO'],
      inclusive: true,
    },
  });
  tvaA = tva.id;
  tokA = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  tokNoFeat = await mintToken(config, { sub: NOFEAT.userId, tid: NOFEAT.tenantId });
  tokSusp = await mintToken(config, { sub: SUSP.userId, tid: SUSP.tenantId });
  tokWaiter = (
    await staff(A, ['restaurant.orders.*', 'restaurant.tables.*', 'restaurant.reservations.*'])
  ).token;
  tokManager = (
    await staff(A, [
      'restaurant.*',
      'restaurant.discounts.apply',
      'restaurant.comps.apply',
      'pos.pay',
      'pos.void',
      'folio.charge_room',
      'folio.read',
      'cash.session',
      'invoices.issue',
    ])
  ).token;
  tokCashier = (
    await staff(A, [
      'restaurant.orders.read',
      'restaurant.orders.update',
      'pos.pay',
      'folio.charge_room',
      'cash.session',
    ])
  ).token;
  tokChef = (await staff(A, ['restaurant.orders.read', 'restaurant.orders.update'])).token;

  // Outlet, stations, menu.
  const o = ok(
    await manager('post', '/outlets').send({
      propertyId: A.propertyId,
      type: 'RESTAURANT',
      name: 'Restaurant Le Palmier',
      openingHours: { all: '00:00-23:59' },
      kitchenConfig: {
        stations: [
          { code: 'GRILL', name: 'Grill' },
          { code: 'COLD', name: 'Froid' },
        ],
        screen: true,
      },
      reservationConfig: {
        slotMinutes: 60,
        maxCoversPerSlot: 10,
        residentPriority: { mode: 'NONE' },
      },
    }),
    201,
  );
  outletId = o.body.id;
  const bar = ok(
    await manager('post', '/outlets').send({
      propertyId: A.propertyId,
      type: 'BAR',
      name: 'Bar Piscine',
    }),
    201,
  );
  barId = bar.body.id;
  for (const n of ['T1', 'T2', 'T3', 'T4', 'T5']) await mkTable(n);
  const cat = ok(
    await manager('post', `/outlets/${outletId}/menu/categories`).send({
      name: { fr: 'Plats', en: 'Mains' },
    }),
    201,
  );
  categoryId = cat.body.id;
  const mk = async (key: string, body: Record<string, unknown>) => {
    const r = ok(
      await manager('post', `/outlets/${outletId}/menu/items`).send({
        categoryId,
        taxId: tvaA,
        departmentCode: 'RES',
        ...body,
      }),
      201,
    );
    items[key] = r.body.id as string;
  };
  await mk('poisson', {
    name: { fr: 'Poisson braisé', en: 'Grilled fish' },
    price: 5_000,
    station: 'GRILL',
    allergens: ['FISH'],
    modifierGroups: [
      {
        code: 'sauce',
        name: 'Sauce',
        required: false,
        multiple: false,
        options: [
          { code: 'piment', name: 'Piment', priceDelta: 0 },
          { code: 'tomate', name: 'Sauce tomate', priceDelta: 500 },
        ],
      },
    ],
  });
  await mk('arachide', {
    name: { fr: 'Sauce arachide', en: 'Peanut stew' },
    price: 4_000,
    station: 'GRILL',
    allergens: ['PEANUTS'],
  });
  await mk('salade', {
    name: { fr: 'Salade verte', en: 'Green salad' },
    price: 2_000,
    station: 'COLD',
    dietaryTags: ['VEGAN'],
  });
  await mk('eau', { name: { fr: 'Eau minérale', en: 'Water' }, price: 1_000 });
});

afterAll(async () => {
  setMenuAvailabilityProvider(null);
  overrideNotificationDeps({});
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

// ───────────────────────────── pure logic ─────────────────────────────

describe('restaurant pure logic', () => {
  it('lays a kitchen ticket out in 42 columns with allergy alerts', () => {
    const t = kitchenTicket(
      {
        number: 'CMD-2026-000001',
        type: 'DINE_IN',
        covers: 2,
        notes: null,
        outlet: { name: 'Le Palmier' },
        table: { number: 'T1' },
        room: null,
        waiter: { name: 'Ama' },
      },
      [
        {
          qty: 2,
          label:
            'Poisson braisé avec une très longue description qui doit passer à la ligne suivante',
          modifiers: [{ name: 'Piment' }],
          note: 'bien cuit',
          allergyAlerts: [{ allergen: 'FISH', allergy: 'poisson' }],
        } as never,
      ],
      'GRILL',
      new Date('2026-11-12T12:30:00Z'),
    );
    expect(TICKET_WIDTH).toBe(42);
    expect(t.lines.every((l) => l.length <= TICKET_WIDTH)).toBe(true);
    expect(t.text).toContain('POSTE GRILL');
    expect(t.text).toContain('TABLE T1');
    expect(t.text).toContain('!! ALLERGIE');
    expect(t.hasAllergyAlert).toBe(true);
  });

  it('keeps a share of the covers for residents until the release time (quota)', () => {
    const cfg = {
      mode: 'QUOTA' as const,
      residentAdvanceDays: 30,
      publicAdvanceDays: 7,
      quotaPercent: 30,
      quotaReleaseMinutes: 120,
    };
    const start = new Date('2026-11-12T19:00:00Z');
    const early = remainingCovers(
      10,
      { total: 0, residents: 0 },
      cfg,
      start,
      new Date('2026-11-12T12:00:00Z'),
    );
    expect(early).toEqual({ resident: 10, public: 7, keptForResidents: 3 });
    const late = remainingCovers(
      10,
      { total: 0, residents: 0 },
      cfg,
      start,
      new Date('2026-11-12T18:00:00Z'),
    );
    expect(late.public).toBe(10);
    const taken = remainingCovers(
      10,
      { total: 3, residents: 3 },
      cfg,
      start,
      new Date('2026-11-12T12:00:00Z'),
    );
    expect(taken).toEqual({ resident: 7, public: 7, keptForResidents: 0 });
  });

  it('joins the restaurant room from restaurant.orders.read', () => {
    expect(departmentsFromPermissions(['restaurant.orders.read'])).toContain('RESTAURANT');
    expect(departmentsFromPermissions(['restaurant.orders.*'])).toContain('RESTAURANT');
    expect(departmentsFromPermissions(['maintenance.read'])).not.toContain('RESTAURANT');
  });
});

// ───────────────────────────── outlets, floor, menu ─────────────────────────────

describe('outlets, floor plan and menu', () => {
  it('lists outlets and refuses a duplicate table number', async () => {
    const l = ok(await waiter('get', '/outlets').query({ propertyId: A.propertyId }));
    const rows = (Array.isArray(l.body) ? l.body : l.body.items) as { id: string; name: string }[];
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining([outletId, barId]));
    const dup = await manager('post', `/outlets/${outletId}/tables`).send({
      number: 'T1',
      capacity: 2,
    });
    expect(dup.status).toBe(409);
  });

  it('saves the layout and shows the service view', async () => {
    ok(
      await manager('put', `/outlets/${outletId}/layout`).send({
        tables: [{ id: tables['T1']!, posX: 40, posY: 60, zone: 'Terrasse' }],
      }),
    );
    const f = ok(await waiter('get', `/outlets/${outletId}/floor`));
    const rows = (f.body.tables ?? f.body) as { number: string; status: string; zone?: string }[];
    const t1 = rows.find((t) => t.number === 'T1')!;
    expect(t1.status).toBe('FREE');
    expect(t1.zone).toBe('Terrasse');
  });

  it('serves the menu with allergens and respects the manual sold-out switch', async () => {
    const m = ok(await waiter('get', `/outlets/${outletId}/menu`));
    const flat = JSON.stringify(m.body);
    expect(flat).toContain('Poisson braisé');
    expect(flat).toContain('FISH');
    ok(
      await waiter('put', `/outlets/${outletId}/menu/items/${items['eau']}/availability`).send({
        isAvailable: false,
      }),
    );
    const o = await newOrder('T5');
    const r = await addLines(o.id, [{ menuItemId: items['eau']!, qty: 1 }]);
    expect(r.status).toBe(409);
    ok(
      await waiter('put', `/outlets/${outletId}/menu/items/${items['eau']}/availability`).send({
        isAvailable: true,
      }),
    );
    ok(await addLines(o.id, [{ menuItemId: items['eau']!, qty: 1 }]), 201);
    ok(
      await waiter(
        'post',
        `/orders/${o.id}/items/${(await waiter('get', `/orders/${o.id}`)).body.items[0].id}/void`,
      ).send({ reason: 'Erreur de saisie' }),
    );
  });

  it('uses the stock hook for L12', async () => {
    const recipe = await env.services.admin.recipe.create({
      data: { tenantId: A.tenantId, name: 'Salade', kind: 'MENU_ITEM' },
    });
    await env.services.admin.menuItem.update({
      where: { id: items['salade']! },
      data: { recipeId: recipe.id },
    });
    setMenuAvailabilityProvider(() => Promise.resolve(new Map([[items['salade']!, false]])));
    try {
      const menu = ok(await waiter('get', `/outlets/${outletId}/menu`));
      expect(JSON.stringify(menu.body)).toContain('Salade verte');
      const o = await newOrder('T4');
      const r = await addLines(o.id, [{ menuItemId: items['salade']!, qty: 1 }]);
      expect(r.status).toBe(409);
    } finally {
      setMenuAvailabilityProvider(null);
    }
  });

  it('refuses menu edits without restaurant.menu.manage and tables without tables.manage', async () => {
    const r = await asA('post', `/outlets/${outletId}/menu/categories`, tokChef).send({
      name: { fr: 'X' },
    });
    expect(r.status).toBe(403);
    const t = await asA('post', `/outlets/${outletId}/tables`, tokChef).send({
      number: 'Z9',
      capacity: 2,
    });
    expect(t.status).toBe(403);
  });
});

// ───────────────────────────── orders and kitchen ─────────────────────────────

describe('orders and kitchen', () => {
  it('sends one ticket per station, follows the item statuses and emits department events', async () => {
    const o = await newOrder('T1');
    const added = ok(
      await addLines(o.id, [
        { menuItemId: items['poisson']!, qty: 2 },
        { menuItemId: items['salade']!, qty: 1 },
      ]),
      201,
    );
    // 2 × 5 000 + 2 000 = 12 000 TTC (prices are tax-inclusive)
    expect(added.body.total).toBe(12_000);
    const sent = ok(await waiter('post', `/orders/${o.id}/send`).send({}));
    expect(sent.body.tickets.map((t: { station: string }) => t.station).sort()).toEqual([
      'COLD',
      'GRILL',
    ]);
    expect(sent.body.tickets[0].text).toContain(o.number);

    const board = ok(await asA('get', '/kitchen', tokChef).query({ outletId, station: 'GRILL' }));
    expect(board.body.tickets).toHaveLength(1);
    expect(
      board.body.tickets[0].items.every((i: { station: string }) => i.station === 'GRILL'),
    ).toBe(true);

    const fish = sent.body.order.items.find((i: { label: string }) => i.label.includes('Poisson'));
    ok(
      await asA('post', `/orders/${o.id}/items/${fish.id}/status`, tokChef).send({
        status: 'PREPARING',
      }),
    );
    ok(
      await asA('post', `/orders/${o.id}/items/${fish.id}/status`, tokChef).send({
        status: 'READY',
      }),
    );
    const back = await asA('post', `/orders/${o.id}/items/${fish.id}/status`, tokChef).send({
      status: 'PREPARING',
    });
    expect(back.status).toBe(409);
    const served = ok(await waiter('post', `/orders/${o.id}/serve`).send({}));
    expect(served.body.status).toBe('SERVED');

    const floor = ok(await waiter('get', `/outlets/${outletId}/floor`));
    const rows = (floor.body.tables ?? floor.body) as { number: string; status: string }[];
    expect(rows.find((t) => t.number === 'T1')!.status).toBe('OCCUPIED');

    const events = await env.services.admin.outboxEvent.findMany({
      where: { tenantId: A.tenantId, type: { startsWith: 'restaurant.' } },
    });
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining([
        'restaurant.kitchen_ticket',
        'restaurant.item_status',
        'restaurant.order_updated',
      ]),
    );
    const depts = events.flatMap(
      (e) => (e.payload as { departments?: string[] }).departments ?? [],
    );
    expect(depts).toContain('RESTAURANT');
    ok(await waiter('post', `/orders/${o.id}/bill`).send({}));
    const billed = ok(await waiter('get', `/outlets/${outletId}/floor`));
    const rows2 = (billed.body.tables ?? billed.body) as { number: string; status: string }[];
    expect(rows2.find((t) => t.number === 'T1')!.status).toBe('BILL_REQUESTED');
  });

  it('delivers kitchen events to the restaurant and outlet department rooms only, per tenant', async () => {
    const emitted: { tenantId: string; dept: string; type: string }[] = [];
    const emitter: RealtimeEmitter = {
      emitToTenant: () => undefined,
      emitToUser: () => undefined,
      emitToGuest: () => undefined,
      emitToProperty: () => undefined,
      emitToDepartment: (tenantId, dept, _e, data) =>
        void emitted.push({ tenantId, dept, type: (data as { type: string }).type }),
    };
    const queues = new QueueFactory(env.services.config.REDIS_URL, `hmrest${Date.now()}`);
    try {
      for (let i = 0; i < 30; i++)
        if ((await relayOutbox(env.services, queues, { emitter, batch: 500 })).relayed === 0) break;
    } finally {
      await queues.close();
    }
    const tickets = emitted.filter((e) => e.type === 'restaurant.kitchen_ticket');
    expect(tickets.length).toBeGreaterThan(0);
    expect(tickets.every((e) => e.tenantId === A.tenantId)).toBe(true);
    expect(tickets.map((e) => e.dept)).toContain('RESTAURANT');
  });

  it('transfers a table and splits the bill', async () => {
    const o = await newOrder('T2');
    const r = ok(
      await addLines(o.id, [
        { menuItemId: items['poisson']!, qty: 1 },
        { menuItemId: items['salade']!, qty: 1 },
      ]),
      201,
    );
    ok(await waiter('post', `/orders/${o.id}/transfer`).send({ tableId: tables['T3'] }));
    const busy = await waiter('post', `/orders/${o.id}/transfer`).send({ tableId: tables['T1'] });
    expect(busy.status).toBe(409);
    const salad = r.body.items.find((i: { label: string }) => i.label.includes('Salade'));
    const split = ok(
      await waiter('post', `/orders/${o.id}/split`).send({ lines: [{ itemId: salad.id, qty: 1 }] }),
      201,
    );
    const child = split.body.split as { total: number; parentOrderId: string };
    expect(child.total).toBe(2_000);
    expect(child.parentOrderId).toBe(o.id);
    const parent = ok(await waiter('get', `/orders/${o.id}`));
    expect(parent.body.total).toBe(5_000);
  });

  it('refuses a second open order on the same table', async () => {
    const r = await waiter('post', '/orders').send({
      outletId,
      type: 'DINE_IN',
      tableId: tables['T3'],
    });
    expect(r.status).toBe(409);
  });
});

// ───────────────────────────── allergies (EX-44) ─────────────────────────────

describe('allergy alert (EX-44)', () => {
  it('blocks an item containing the guest allergen until the waiter acknowledges, then flags the ticket', async () => {
    const stay = await inHouse({ allergies: 'arachides, poisson' });
    await mkTable('T6');
    const o = await newOrder('T6', { guestId: stay.guestId });
    expect(o.guestAlerts).toBeTruthy();
    const blocked = await addLines(o.id, [{ menuItemId: items['arachide']!, qty: 1 }]);
    expect(blocked.status).toBe(409);
    expect(blocked.body.meta.reason).toBe('ALLERGY_CONFLICT');
    expect(JSON.stringify(blocked.body.meta)).toContain('PEANUTS');
    expect((await waiter('get', `/orders/${o.id}`)).body.items).toHaveLength(0);

    const acked = ok(await addLines(o.id, [{ menuItemId: items['arachide']!, qty: 1 }], true), 201);
    expect(acked.body.items[0].allergyAlerts[0].allergen).toBe('PEANUTS');
    const sent = ok(await waiter('post', `/orders/${o.id}/send`).send({}));
    expect(sent.body.tickets[0].hasAllergyAlert).toBe(true);
    expect(sent.body.tickets[0].text).toContain('!! ALLERGIE');
    const audit = await env.services.admin.auditLog.findMany({
      where: { tenantId: A.tenantId, action: 'restaurant.order.allergy_override', entityId: o.id },
    });
    expect(audit).toHaveLength(1);
    const safe = ok(await addLines(o.id, [{ menuItemId: items['salade']!, qty: 1 }]), 201);
    expect(safe.body.items.at(-1).allergyAlerts).toEqual([]);
  });
});

// ───────────────────────────── discounts, comps, voids (OP-54) ─────────────────────────────

describe('discounts, offered items and cancellations', () => {
  it('needs the dedicated permission and a reason, and leaves an adjustment trail', async () => {
    await mkTable('T7');
    const o = await newOrder('T7');
    const r = ok(await addLines(o.id, [{ menuItemId: items['poisson']!, qty: 2 }]), 201);
    expect(r.body.total).toBe(10_000);

    const denied = await waiter('post', `/orders/${o.id}/discount`).send({
      percent: 10,
      reason: 'Fidélité',
    });
    expect(denied.status).toBe(403);
    const noReason = await manager('post', `/orders/${o.id}/discount`).send({ percent: 10 });
    expect(noReason.status).toBe(422);
    const both = await manager('post', `/orders/${o.id}/discount`).send({
      percent: 10,
      amount: 100,
      reason: 'Double',
    });
    expect(both.status).toBe(422);

    const d = ok(
      await manager('post', `/orders/${o.id}/discount`).send({
        percent: 10,
        reason: 'Client fidèle',
      }),
    );
    expect(d.body.total).toBe(9_000);
    expect(d.body.discountTotal).toBe(1_000);

    const line = d.body.items[0];
    const compDenied = await waiter('post', `/orders/${o.id}/items/${line.id}/comp`).send({
      reason: 'Geste',
    });
    expect(compDenied.status).toBe(403);
    const comp = ok(
      await manager('post', `/orders/${o.id}/items/${line.id}/comp`).send({
        reason: 'Geste commercial',
      }),
    );
    expect(comp.body.total).toBe(0);

    ok(
      await waiter('post', `/orders/${o.id}/items`).send({
        items: [{ menuItemId: items['salade']!, qty: 1 }],
      }),
      201,
    );
    const sentOrder = ok(await waiter('post', `/orders/${o.id}/send`).send({})).body.order;
    const salad = sentOrder.items.find((i: { label: string }) => i.label.includes('Salade'));
    const voidDenied = await waiter('post', `/orders/${o.id}/items/${salad.id}/void`).send({
      reason: 'Erreur',
    });
    expect(voidDenied.status).toBe(403);
    const voided = ok(
      await manager('post', `/orders/${o.id}/items/${salad.id}/void`).send({
        reason: 'Client parti',
      }),
    );
    expect(voided.body.items.find((i: { id: string }) => i.id === salad.id).status).toBe('VOID');

    const kinds = (
      await env.services.admin.orderAdjustment.findMany({ where: { orderId: o.id } })
    ).map((a) => a.kind);
    expect(kinds).toEqual(expect.arrayContaining(['DISCOUNT', 'COMP', 'VOID_ITEM']));
    // the adjustments are append-only
    await expect(
      env.services.admin.orderAdjustment.deleteMany({ where: { orderId: o.id } }),
    ).rejects.toThrow();

    const rep = ok(
      await asA('get', '/reports/adjustments', tokManager).query({
        propertyId: A.propertyId,
        from: '2026-11-01',
        to: '2026-11-30',
      }),
    );
    expect(rep.body.summary.DISCOUNT.count).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(rep.body.items)).toContain('Client fidèle');
  });
});

// ───────────────────────────── settlement ─────────────────────────────

describe('room charge', () => {
  it('needs an in-house stay, posts a department line on the folio, and is idempotent', async () => {
    const stay = await inHouse();
    // Room order without an in-house guest: refused.
    const empty = await waiter('post', '/orders').send({
      outletId,
      type: 'ROOM',
      roomId: SA.rooms['201'],
    });
    expect(empty.status).toBe(409);

    const o = ok(
      await waiter('post', '/orders').send({ outletId, type: 'ROOM', roomId: stay.roomId }),
      201,
    ).body;
    expect(o.stayId).toBe(stay.stayId);
    ok(await addLines(o.id, [{ menuItemId: items['salade']!, qty: 2 }]), 201);
    const early = await asA('post', `/orders/${o.id}/room-charge`, tokCashier).send({});
    expect(early.status).toBe(409); // still pending lines
    ok(await waiter('post', `/orders/${o.id}/send`).send({}));
    const denied = await waiter('post', `/orders/${o.id}/room-charge`).send({});
    expect(denied.status).toBe(403);

    const key = `rc-${Date.now()}`;
    const c1 = ok(
      await asA('post', `/orders/${o.id}/room-charge`, tokCashier)
        .set('Idempotency-Key', key)
        .send({}),
    );
    const c2 = await asA('post', `/orders/${o.id}/room-charge`, tokCashier)
      .set('Idempotency-Key', key)
      .send({});
    expect(c2.status).toBe(200);
    expect(c2.headers['idempotent-replayed']).toBe('true');
    expect(c1.body.order.status).toBe('CHARGED_TO_ROOM');
    // without a key the replay is still safe
    const c3 = ok(await asA('post', `/orders/${o.id}/room-charge`, tokCashier).send({}));
    expect(c3.body.order.status).toBe('CHARGED_TO_ROOM');

    const lines = await env.services.admin.folioLine.findMany({
      where: { orderId: o.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((l) => l.sourceType === 'pos_order')).toBe(true);
    expect(lines.some((l) => l.departmentCode === 'RES')).toBe(true);
    const sum = lines.reduce((s, l) => s + Number(l.amount), 0);
    expect(sum).toBe(4_000);

    // closed order = immutable (API and database)
    const edit = await waiter('patch', `/orders/${o.id}`).send({ notes: 'tard' });
    expect(edit.status).toBe(409);
    await expect(
      env.services.admin.order.update({ where: { id: o.id }, data: { notes: 'hack' } }),
    ).rejects.toThrow();

    // correction by traced cancellation → reversal lines, nothing deleted
    const noReason = await manager('post', `/orders/${o.id}/void`).send({});
    expect(noReason.status).toBe(422);
    const waiterVoid = await waiter('post', `/orders/${o.id}/void`).send({
      reason: 'Erreur de chambre',
    });
    expect(waiterVoid.status).toBe(403);
    const v = ok(
      await manager('post', `/orders/${o.id}/void`).send({ reason: 'Erreur de chambre' }),
    );
    expect(v.body.status).toBe('VOID');
    const after = await env.services.admin.folioLine.findMany({ where: { orderId: o.id } });
    expect(after.length).toBe(lines.length * 2);
    expect(after.reduce((s, l) => s + Number(l.amount), 0)).toBe(0);
  });

  it('refuses a charge when the guest has left (no active stay)', async () => {
    const stay = await inHouse();
    const o = ok(
      await waiter('post', '/orders').send({ outletId, type: 'ROOM', roomId: stay.roomId }),
      201,
    ).body;
    ok(await addLines(o.id, [{ menuItemId: items['eau']!, qty: 1 }]), 201);
    ok(await waiter('post', `/orders/${o.id}/send`).send({}));
    await env.services.admin.stay.update({
      where: { id: stay.stayId },
      data: { checkedOutAt: new Date() },
    });
    const r = await asA('post', `/orders/${o.id}/room-charge`, tokCashier).send({});
    expect(r.status).toBe(409);
    expect(r.body.meta.reason).toBe('NO_ACTIVE_STAY');
  });
});

describe('immediate payment through the cashier', () => {
  it('takes payments, closes the order, is idempotent and feeds the sales report', async () => {
    await mkTable('T8');
    await mkTable('T9');
    const o = await newOrder('T8');
    ok(
      await addLines(o.id, [
        { menuItemId: items['poisson']!, qty: 1 },
        { menuItemId: items['eau']!, qty: 1 },
      ]),
      201,
    );
    ok(await waiter('post', `/orders/${o.id}/send`).send({}));
    const denied = await waiter('post', `/orders/${o.id}/pay`).send({
      payments: [{ method: 'CARD', amount: 6_000 }],
    });
    expect(denied.status).toBe(403);

    const partial = ok(
      await asA('post', `/orders/${o.id}/pay`, tokCashier).send({
        payments: [{ method: 'MIXX', amount: 2_000 }],
      }),
    );
    expect(partial.body.remaining).toBe(4_000);
    expect(partial.body.order.status).not.toBe('PAID');
    const key = `pay-${Date.now()}`;
    const paid = ok(
      await asA('post', `/orders/${o.id}/pay`, tokCashier)
        .set('Idempotency-Key', key)
        .send({ payments: [{ method: 'CARD', amount: 4_000 }] }),
    );
    expect(paid.body.order.status).toBe('PAID');
    const replay = await asA('post', `/orders/${o.id}/pay`, tokCashier)
      .set('Idempotency-Key', key)
      .send({ payments: [{ method: 'CARD', amount: 4_000 }] });
    expect(replay.headers['idempotent-replayed']).toBe('true');
    const again = await asA('post', `/orders/${o.id}/pay`, tokCashier).send({
      payments: [{ method: 'CARD', amount: 4_000 }],
    });
    expect(again.status).toBe(200);
    expect(again.body.alreadyPaid).toBe(true);

    const pays = await env.services.admin.folioPayment.findMany({
      where: { folioId: paid.body.folioId },
    });
    expect(pays.map((p) => Number(p.amount)).sort()).toEqual([2_000, 4_000]);

    const receipt = ok(await waiter('get', `/orders/${o.id}/receipt`));
    expect(receipt.body.url).toContain('https://files.test/');

    const sales = ok(
      await asA('get', '/reports/sales', tokManager).query({
        propertyId: A.propertyId,
        from: '2026-11-12',
        to: '2026-11-12',
      }),
    );
    expect(sales.body.totals.total).toBeGreaterThanOrEqual(6_000);
    expect(sales.body.byOutlet.map((x: { key: string }) => x.key)).toContain(outletId);
    expect(sales.body.byPaymentMode.map((x: { method: string }) => x.method)).toEqual(
      expect.arrayContaining(['CARD', 'MIXX']),
    );
    expect(sales.body.byCategory.length).toBeGreaterThan(0);
    expect(sales.body.byWaiter.length).toBeGreaterThan(0);
    const noPerm = await asA('get', '/reports/sales', tokWaiter).query({
      propertyId: A.propertyId,
      from: '2026-11-12',
      to: '2026-11-12',
    });
    expect(noPerm.status).toBe(403);

    // a paid order is immutable; cancelling reverses the payments
    const edit = await waiter('post', `/orders/${o.id}/items`).send({
      items: [{ menuItemId: items['eau']!, qty: 1 }],
    });
    expect(edit.status).toBe(409);
    const v = ok(
      await manager('post', `/orders/${o.id}/void`).send({ reason: 'Erreur de caisse' }),
    );
    expect(v.body.status).toBe('VOID');
    const reversed = await env.services.admin.folioPayment.findMany({
      where: { folioId: paid.body.folioId },
    });
    expect(reversed.reduce((s, p) => s + Number(p.amount), 0)).toBe(0);
  });
});

// ───────────────────────────── table reservations ─────────────────────────────

describe('table reservations', () => {
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  it('books within the slot capacity and refuses an overfull slot', async () => {
    const start = at(30);
    const a = ok(
      await waiter('post', '/table-reservations').send({
        outletId,
        partySize: 6,
        startAt: start,
        guestName: 'M. Kossi',
      }),
      201,
    );
    expect(a.body.isResident).toBe(false);
    const b = await waiter('post', '/table-reservations').send({
      outletId,
      partySize: 6,
      startAt: start,
      guestName: 'Mme Ama',
    });
    expect(b.status).toBe(409);
    expect(b.body.meta.reason).toBe('SLOT_FULL');
    const noName = await waiter('post', '/table-reservations').send({
      outletId,
      partySize: 2,
      startAt: start,
    });
    expect(noName.status).toBe(422);
    const day = start.slice(0, 10);
    const list = ok(await waiter('get', '/table-reservations').query({ outletId, date: day }));
    expect(list.body.items.map((r: { id: string }) => r.id)).toContain(a.body.id);
    expect(list.body.covers).toBeGreaterThanOrEqual(6);
    const av = ok(
      await waiter('get', '/table-reservations/availability').query({
        outletId,
        date: day,
        partySize: 2,
      }),
    );
    expect(av.body.slots.length).toBeGreaterThan(0);

    const denied = await asA('post', '/table-reservations', tokChef).send({
      outletId,
      partySize: 2,
      startAt: start,
      guestName: 'X',
    });
    expect(denied.status).toBe(403);
    const cancel = ok(
      await waiter('post', `/table-reservations/${a.body.id}/status`).send({ status: 'CANCELLED' }),
    );
    expect(cancel.body.reservation.status).toBe('CANCELLED');
    const back = await waiter('post', `/table-reservations/${a.body.id}/status`).send({
      status: 'SEATED',
    });
    expect(back.status).toBe(409);
  });

  it('gives residents priority (advance window) and links the booking to the stay', async () => {
    const today = new Date().toISOString().slice(0, 10);
    await env.services.admin.property.update({
      where: { id: A.propertyId },
      data: { businessDate: new Date(today) },
    });
    ok(
      await manager('patch', `/outlets/${outletId}`).send({
        reservationConfig: {
          slotMinutes: 60,
          maxCoversPerSlot: 10,
          residentPriority: {
            mode: 'ADVANCE_WINDOW',
            residentAdvanceDays: 30,
            publicAdvanceDays: 2,
          },
        },
      }),
    );
    try {
      const stay = await inHouse();
      const start = at(24 * 10);
      const pub = await waiter('post', '/table-reservations').send({
        outletId,
        partySize: 2,
        startAt: start,
        guestName: 'Passant',
      });
      expect(pub.status).toBe(409);
      expect(pub.body.meta.reason).toBe('BOOKING_WINDOW');
      const res = ok(
        await waiter('post', '/table-reservations').send({
          outletId,
          partySize: 2,
          startAt: start,
          stayId: stay.stayId,
        }),
        201,
      );
      expect(res.body.isResident).toBe(true);
      expect(res.body.stayId).toBe(stay.stayId);
      expect(res.body.guestId).toBe(stay.guestId);
      // a stay that has ended is not a resident
      const gone = await inHouse();
      await env.services.admin.stay.update({
        where: { id: gone.stayId },
        data: { checkedOutAt: new Date() },
      });
      const r = await waiter('post', '/table-reservations').send({
        outletId,
        partySize: 2,
        startAt: start,
        stayId: gone.stayId,
      });
      expect(r.status).toBe(409);
    } finally {
      ok(
        await manager('patch', `/outlets/${outletId}`).send({
          reservationConfig: {
            slotMinutes: 60,
            maxCoversPerSlot: 10,
            residentPriority: { mode: 'NONE' },
          },
        }),
      );
      await env.services.admin.property.update({
        where: { id: A.propertyId },
        data: { businessDate: new Date('2026-11-12') },
      });
    }
  });

  it('keeps a quota for residents until the release time', async () => {
    ok(
      await manager('patch', `/outlets/${outletId}`).send({
        reservationConfig: {
          slotMinutes: 60,
          maxCoversPerSlot: 10,
          residentPriority: { mode: 'QUOTA', quotaPercent: 50, quotaReleaseMinutes: 60 },
        },
      }),
    );
    try {
      const start = at(72);
      const stay = await inHouse();
      const pub = ok(
        await waiter('post', '/table-reservations').send({
          outletId,
          partySize: 5,
          startAt: start,
          guestName: 'Public',
        }),
        201,
      );
      expect(pub.body.isResident).toBe(false);
      const more = await waiter('post', '/table-reservations').send({
        outletId,
        partySize: 1,
        startAt: start,
        guestName: 'Public 2',
      });
      expect(more.status).toBe(409);
      expect(more.body.meta.reason).toBe('RESERVED_FOR_RESIDENTS');
      ok(
        await waiter('post', '/table-reservations').send({
          outletId,
          partySize: 5,
          startAt: start,
          stayId: stay.stayId,
        }),
        201,
      );
    } finally {
      ok(
        await manager('patch', `/outlets/${outletId}`).send({
          reservationConfig: {
            slotMinutes: 60,
            maxCoversPerSlot: 10,
            residentPriority: { mode: 'NONE' },
          },
        }),
      );
    }
  });

  it('seats a booking and opens its order', async () => {
    const start = at(1);
    const r = ok(
      await waiter('post', '/table-reservations').send({
        outletId,
        partySize: 3,
        startAt: start,
        guestName: 'Famille Dossou',
        tableId: tables['T9'],
      }),
      201,
    );
    const seated = ok(
      await waiter('post', `/table-reservations/${r.body.id}/status`).send({ status: 'SEATED' }),
    );
    expect(seated.body.order.tableId).toBe(tables['T9']);
    expect(seated.body.order.covers).toBe(3);
  });
});

// ───────────────────────────── isolation and gating ─────────────────────────────

describe('tenant isolation, features and suspension', () => {
  it('never exposes another tenant’s outlets, orders or menu', async () => {
    const o = await newOrder('T5').catch(() => null);
    const orderId =
      o?.id ??
      (await env.services.admin.order.findFirstOrThrow({ where: { tenantId: A.tenantId } })).id;
    const otherOutlets = ok(await call('get', B, tokB, '/outlets'));
    const rows = (
      Array.isArray(otherOutlets.body) ? otherOutlets.body : otherOutlets.body.items
    ) as unknown[];
    expect(rows).toHaveLength(0);
    expect((await call('get', B, tokB, `/orders/${orderId}`)).status).toBe(404);
    expect((await call('get', B, tokB, `/outlets/${outletId}/menu`)).status).toBe(404);
    expect(
      (await call('post', B, tokB, `/orders/${orderId}/void`).send({ reason: 'Intrus' })).status,
    ).toBe(404);
    expect(
      (await call('post', B, tokB, '/orders').send({ outletId, type: 'TAKEAWAY' })).status,
    ).toBe(404);
    const rls = await env.services.admin.order.findMany({ where: { tenantId: B.tenantId } });
    expect(rls).toHaveLength(0);
  });

  it('refuses everything when the restaurant feature is not in the plan', async () => {
    const r = await call('get', NOFEAT, tokNoFeat, '/outlets');
    expect(r.status).toBe(402);
    expect(r.body.code).toBe('FEATURE_NOT_IN_PLAN');
    const w = await call('post', NOFEAT, tokNoFeat, '/orders').send({ outletId, type: 'TAKEAWAY' });
    expect(w.status).toBe(402);
  });

  it('suspended subscription: reads work, writes are refused', async () => {
    const get = await call('get', SUSP, tokSusp, '/outlets');
    expect(get.status, JSON.stringify(get.body)).toBe(200);
    const post = await call('post', SUSP, tokSusp, '/orders').send({ outletId, type: 'TAKEAWAY' });
    expect(post.status).toBe(402);
    expect(post.body.code).toBe('SUBSCRIPTION_SUSPENDED');
  });

  it('refuses a user without restaurant permissions', async () => {
    const nobody = (await staff(A, ['reservations.read'])).token;
    expect((await asA('get', '/outlets', nobody)).status).toBe(403);
    expect((await asA('post', '/orders', nobody).send({ outletId, type: 'TAKEAWAY' })).status).toBe(
      403,
    );
    expect((await asA('get', '/kitchen', nobody).query({ outletId })).status).toBe(403);
  });
});
