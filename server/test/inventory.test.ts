import { runWithTenant } from '@hm/database';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  ManualPaymentProvider,
  NoneFiscalInvoiceProvider,
  ProviderRegistry,
} from '../src/lib/providers/index.js';
import { computeSuggestion } from '../src/modules/inventory/reorder.js';
import { lineStockMilli } from '../src/modules/inventory/recipes.js';
import { mulDivRound, toMilli, weightedAverage } from '../src/modules/inventory/qty.js';
import { overrideNotificationDeps } from '../src/modules/notifications/index.js';
import { closeReservationQueues } from '../src/modules/reservations/index.js';
import { setMenuAvailabilityProvider } from '../src/modules/restaurant/index.js';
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
let tokHk: string;
let tokReader: string;
let tokTech: string;
let techId: string;

let outletId: string;
let menuPoisson: string;
let store: string;
let kitchen: string;
let hkStore: string;
let mtStore: string;
let minibarStore: string;
const it_: Record<string, string> = {};

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (method: Method, f: TenantFixture, tok: string, path: string) =>
  request(app)
    [method](`/api/v1/t${path}`)
    .set('Host', f.host)
    .set('Authorization', `Bearer ${tok}`);
const asA = (method: Method, path: string, tok = tokA) => call(method, A, tok, path);
const inv = (method: Method, path: string, tok = tokA) => asA(method, `/inventory${path}`, tok);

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

const mkItem = async (key: string, body: Record<string, unknown>) => {
  const r = ok(
    await inv('post', '/items').send({ sku: key.toUpperCase(), name: key, ...body }),
    201,
  );
  it_[key] = r.body.id as string;
  return r.body;
};
const level = async (itemId: string, warehouseId: string) => {
  const r = ok(
    await inv('get', '/levels').query({ propertyId: A.propertyId, itemId, warehouseId }),
  );
  return (r.body.items[0]?.qty ?? 0) as number;
};
const entry = (itemId: string, warehouseId: string, qty: number, unitCost: number) =>
  inv('post', '/movements/entry').send({ itemId, warehouseId, qty, unitCost });
const avgCost = async (itemId: string) =>
  ok(await inv('get', `/items/${itemId}`)).body.avgCost as number;
const movementsOf = (sourceType: string, itemId?: string) =>
  env.services.admin.stockMovement.findMany({
    where: { tenantId: A.tenantId, sourceType, ...(itemId ? { itemId } : {}) },
    orderBy: { createdAt: 'asc' },
  });

let seq = 0;
async function inHouse(roomNo: '101' | '102' | '103') {
  const { admin } = env.services;
  const guest = await admin.guest.create({
    data: {
      tenantId: A.tenantId,
      firstName: 'Ama',
      lastName: `Mensah${seq++}`,
      email: `a${seq}@x.test`,
    },
  });
  const r = await admin.reservation.create({
    data: {
      tenantId: A.tenantId,
      propertyId: A.propertyId,
      number: `RES-S${Date.now()}${seq}`,
      status: 'CHECKED_IN',
      arrival: new Date('2026-11-10'),
      departure: new Date('2026-11-20'),
      adults: 1,
      children: 0,
      bookerGuestId: guest.id,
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
  return { stayId: stay.id, roomId: SA.rooms[roomNo]! };
}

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
  const features = ['lodging.core', 'billing.core', 'restaurant', 'inventory', 'housekeeping'];
  A = await createTenantFixture(admin, { label: 'ia', features });
  B = await createTenantFixture(admin, { label: 'ib', features });
  NOFEAT = await createTenantFixture(admin, {
    label: 'in',
    features: ['lodging.core', 'billing.core', 'restaurant'],
  });
  SUSP = await createTenantFixture(admin, { label: 'is', features, subscription: 'SUSPENDED' });
  SA = await seedLodging(admin, A.tenantId, A.propertyId);
  tokA = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  tokNoFeat = await mintToken(config, { sub: NOFEAT.userId, tid: NOFEAT.tenantId });
  tokSusp = await mintToken(config, { sub: SUSP.userId, tid: SUSP.tenantId });
  tokHk = (await staff(A, ['inventory.consume', 'housekeeping.read'])).token;
  tokReader = (await staff(A, ['inventory.read'])).token;
  const t = await staff(A, ['maintenance.read', 'maintenance.update', 'inventory.consume']);
  [techId, tokTech] = [t.id, t.token];

  // Stores.
  const o = ok(
    await asA('post', '/restaurant/outlets').send({
      propertyId: A.propertyId,
      type: 'RESTAURANT',
      name: 'Le Palmier',
      openingHours: { all: '00:00-23:59' },
    }),
    201,
  );
  outletId = o.body.id;
  const wh = async (name: string, kind: string, extra: Record<string, unknown> = {}) =>
    ok(
      await inv('post', '/warehouses').send({ propertyId: A.propertyId, name, kind, ...extra }),
      201,
    ).body.id as string;
  store = await wh('Économat', 'STORE');
  kitchen = await wh('Cuisine', 'KITCHEN', { outletId });
  hkStore = await wh('Housekeeping', 'HOUSEKEEPING');
  mtStore = await wh('Maintenance', 'MAINTENANCE');
  minibarStore = await wh('Minibar', 'MINIBAR');

  // Menu: one dish with a recipe.
  const cat = ok(
    await asA('post', `/restaurant/outlets/${outletId}/menu/categories`).send({
      name: { fr: 'Plats', en: 'Mains' },
    }),
    201,
  );
  const mi = ok(
    await asA('post', `/restaurant/outlets/${outletId}/menu/items`).send({
      categoryId: cat.body.id,
      name: { fr: 'Poisson braisé', en: 'Grilled fish' },
      price: 5_000,
      departmentCode: 'RES',
    }),
    201,
  );
  menuPoisson = mi.body.id;
});

afterAll(async () => {
  setMenuAvailabilityProvider(null);
  overrideNotificationDeps({});
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

// ───────────────────────────── pure logic ─────────────────────────────

describe('inventory pure logic', () => {
  it('weighted average cost rounds half away from zero to a whole minor unit', () => {
    // 10 kg @ 1000 + 10 kg @ 1500 -> 1250
    expect(weightedAverage(10_000n, 1000n, 10_000n, 1500n)).toBe(1250n);
    // 3 @ 1000 + 2 @ 1001 = 5002 / 5 = 1000.4 -> 1000 ; 3 @ 1000 + 2 @ 1002 = 1000.8 -> 1001
    expect(weightedAverage(3_000n, 1000n, 2_000n, 1001n)).toBe(1000n);
    expect(weightedAverage(3_000n, 1000n, 2_000n, 1002n)).toBe(1001n);
    // exact half: 1 @ 1000 + 1 @ 1001 = 1000.5 -> 1001
    expect(weightedAverage(1_000n, 1000n, 1_000n, 1001n)).toBe(1001n);
    // empty store: the new cost wins
    expect(weightedAverage(0n, 0n, 5_000n, 700n)).toBe(700n);
    expect(mulDivRound(-5n, 1n, 2n)).toBe(-3n);
  });

  it('converts a recipe line (consumption unit) into stock units, per portion', () => {
    // 150 g of an item stocked in kg (factor 1000): 0.150 kg per portion, yield 1
    expect(lineStockMilli(toMilli(150), toMilli(1), 1000, 1)).toBe(150n);
    // 4 portions
    expect(lineStockMilli(toMilli(150), toMilli(1), 1000, 4)).toBe(600n);
    // 1 kg of sauce for 10 portions, 3 portions -> 0.3 kg
    expect(lineStockMilli(toMilli(1000), toMilli(10), 1000, 3)).toBe(300n);
  });

  it('computes a reorder suggestion: demand x lead time + safety - available - on order', () => {
    const base = {
      onHandMilli: toMilli(10),
      onOrderMilli: 0n,
      consumedMilli: toMilli(90),
      windowDays: 30,
      leadDays: 2,
      safetyMilli: toMilli(10),
      minMilli: 0n,
      reorderMilli: 0n,
      purchaseFactor: 1,
    };
    const r = computeSuggestion(base);
    expect(r.avgDailyMilli).toBe(toMilli(3));
    expect(r.suggestedMilli).toBe(toMilli(6)); // 3 x 2 + 10 - 10
    // on order covers the need
    expect(computeSuggestion({ ...base, onOrderMilli: toMilli(6) }).suggestedMilli).toBe(0n);
    // a purchase unit of 5: rounded up to whole purchase units
    expect(computeSuggestion({ ...base, purchaseFactor: 5 }).suggestedMilli).toBe(toMilli(10));
    // no consumption but under the minimum: reorder quantity
    const low = computeSuggestion({
      ...base,
      consumedMilli: 0n,
      safetyMilli: 0n,
      onHandMilli: toMilli(2),
      minMilli: toMilli(5),
      reorderMilli: toMilli(20),
    });
    expect(low.suggestedMilli).toBe(toMilli(20));
    expect(low.reason).toBe('BELOW_MIN');
  });

  it('inventory staff join the INVENTORY realtime room', () => {
    expect(departmentsFromPermissions(['inventory.read'])).toContain('INVENTORY');
    expect(departmentsFromPermissions(['housekeeping.read'])).not.toContain('INVENTORY');
  });
});

// ───────────────────────────── stock, CMP, concurrency ─────────────────────────────

describe('stock movements', () => {
  it('values the stock at the weighted average cost (integer XOF)', async () => {
    await mkItem('riz', {
      unit: 'kg',
      consumptionUnit: 'g',
      consumptionFactor: 1000,
      purchaseUnit: 'sac',
      purchaseFactor: 50,
    });
    ok(await entry(it_.riz!, store, 10, 1000), 201);
    ok(await entry(it_.riz!, store, 10, 1500), 201);
    expect(await avgCost(it_.riz!)).toBe(1250);
    expect(await level(it_.riz!, store)).toBe(20);
    const v = ok(await inv('get', '/reports/valuation').query({ propertyId: A.propertyId }));
    const row = v.body.items.find((r: { warehouseId: string }) => r.warehouseId === store);
    expect(row.value).toBe(25_000);
    expect(Number.isInteger(v.body.total)).toBe(true);
  });

  it('refuses a movement that would make the level negative', async () => {
    const r = await inv('post', '/movements/exit').send({
      itemId: it_.riz!,
      warehouseId: store,
      qty: 500,
      reason: 'Trop',
    });
    expect(r.status).toBe(409);
    expect(r.body.reason ?? r.body.extensions?.reason ?? JSON.stringify(r.body)).toContain(
      'INSUFFICIENT_STOCK',
    );
    expect(await level(it_.riz!, store)).toBe(20);
  });

  it('refuses a float cost and a quantity with more than 3 decimals', async () => {
    expect((await entry(it_.riz!, store, 1, 10.5)).status).toBe(422);
    expect((await entry(it_.riz!, store, 1.0001, 10)).status).toBe(422);
  });

  it('two concurrent outflows cannot both take the last stock', async () => {
    await mkItem('sucre', { unit: 'kg' });
    ok(await entry(it_.sucre!, store, 10, 600), 201);
    const send = () =>
      inv('post', '/movements/exit').send({
        itemId: it_.sucre!,
        warehouseId: store,
        qty: 7,
        reason: 'Cuisine',
      });
    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await level(it_.sucre!, store)).toBe(3);
  });

  it('movements are immutable at the database level and corrected by counter-entry', async () => {
    const m = await env.services.admin.stockMovement.findFirstOrThrow({
      where: { tenantId: A.tenantId, itemId: it_.sucre!, type: 'OUT' },
    });
    await expect(
      runWithTenant(
        A.tenantId,
        () =>
          env.services.db.$executeRaw`UPDATE stock_movements SET qty = -1 WHERE id = ${m.id}::uuid`,
      ),
    ).rejects.toThrow();
    await expect(
      runWithTenant(
        A.tenantId,
        () => env.services.db.$executeRaw`DELETE FROM stock_movements WHERE id = ${m.id}::uuid`,
      ),
    ).rejects.toThrow();
    const rev = ok(
      await inv('post', `/movements/${m.id}/reverse`).send({ reason: 'Erreur de saisie' }),
      201,
    );
    expect(rev.body.items).toHaveLength(1);
    expect(await level(it_.sucre!, store)).toBe(10);
    // a movement is cancelled once
    expect(
      (await inv('post', `/movements/${m.id}/reverse`).send({ reason: 'Encore' })).status,
    ).toBe(409);
  });

  it('transfers between stores keep the cost and both sides', async () => {
    const r = ok(
      await inv('post', '/movements/transfer').send({
        fromWarehouseId: store,
        toWarehouseId: hkStore,
        items: [{ itemId: it_.sucre!, qty: 4 }],
      }),
      201,
    );
    expect(r.body.movements).toHaveLength(2);
    expect(await level(it_.sucre!, store)).toBe(6);
    expect(await level(it_.sucre!, hkStore)).toBe(4);
    expect(await avgCost(it_.sucre!)).toBe(600);
  });

  it('a loss is listed in the losses report', async () => {
    ok(
      await inv('post', '/movements/loss').send({
        itemId: it_.sucre!,
        warehouseId: store,
        qty: 1,
        reason: 'Sac percé',
      }),
      201,
    );
    const today = new Date().toISOString().slice(0, 10);
    const r = ok(
      await inv('get', '/reports/losses').query({
        propertyId: A.propertyId,
        from: today,
        to: today,
      }),
    );
    expect(r.body.items.some((l: { reason: string }) => l.reason === 'Sac percé')).toBe(true);
    expect(r.body.total).toBe(600);
    const mv = ok(
      await inv('get', '/reports/movements').query({
        propertyId: A.propertyId,
        from: today,
        to: today,
      }),
    );
    expect(mv.body.movements).toBeGreaterThan(0);
  });

  it('raises a low stock alert once when the level crosses the minimum', async () => {
    await mkItem('lait', { unit: 'L', minQty: 5 });
    ok(await entry(it_.lait!, store, 8, 700), 201);
    ok(
      await inv('post', '/movements/exit').send({
        itemId: it_.lait!,
        warehouseId: store,
        qty: 4,
        reason: 'Petit-déj',
      }),
      201,
    );
    ok(
      await inv('post', '/movements/exit').send({
        itemId: it_.lait!,
        warehouseId: store,
        qty: 1,
        reason: 'Petit-déj',
      }),
      201,
    );
    const ev = await env.services.admin.outboxEvent.findMany({
      where: { tenantId: A.tenantId, type: 'inventory.low_stock' },
    });
    const mine = ev.filter((e) => (e.payload as { itemId: string }).itemId === it_.lait);
    expect(mine).toHaveLength(1);
    expect((mine[0]!.payload as { departments: string[] }).departments).toContain('INVENTORY');
    const alerts = ok(await inv('get', '/alerts').query({ propertyId: A.propertyId }));
    expect(JSON.stringify(alerts.body)).toContain(it_.lait!);
  });
});

// ───────────────────────────── restaurant ─────────────────────────────

describe('restaurant recipes and availability', () => {
  it('a recipe converts consumption units and is linked to a menu item', async () => {
    await mkItem('capitaine', { unit: 'kg', consumptionUnit: 'g', consumptionFactor: 1000 });
    ok(await entry(it_.capitaine!, kitchen, 3, 2000), 201);
    const r = ok(
      await inv('post', '/recipes').send({
        name: 'Poisson braisé',
        yieldQty: 1,
        lines: [{ itemId: it_.capitaine!, qty: 500 }],
        menuItemIds: [menuPoisson],
      }),
      201,
    );
    expect(r.body.portionCost).toBe(1000); // 0.5 kg x 2000
  });

  it('send to kitchen draws the recipe once; cancelling the line puts it back by counter-entry', async () => {
    const o = ok(
      await asA('post', '/restaurant/orders').send({ outletId, type: 'TAKEAWAY' }),
      201,
    ).body;
    const add = ok(
      await asA('post', `/restaurant/orders/${o.id}/items`).send({
        items: [{ menuItemId: menuPoisson, qty: 2 }],
      }),
      201,
    );
    expect(await level(it_.capitaine!, kitchen)).toBe(3); // nothing before the kitchen
    ok(await asA('post', `/restaurant/orders/${o.id}/send`).send({}));
    expect(await level(it_.capitaine!, kitchen)).toBe(2);
    // a second send is a no-op for the stock
    await asA('post', `/restaurant/orders/${o.id}/send`).send({});
    expect(await level(it_.capitaine!, kitchen)).toBe(2);
    const lineId = (add.body.items ??
      (await asA('get', `/restaurant/orders/${o.id}`)).body.items)[0].id;
    ok(
      await asA('post', `/restaurant/orders/${o.id}/items/${lineId}/void`).send({
        reason: 'Client parti',
      }),
    );
    expect(await level(it_.capitaine!, kitchen)).toBe(3);
    const moves = await movementsOf('pos_order_item', it_.capitaine);
    expect(moves.map((m) => Number(m.qty))).toEqual([-1, 1]);
    expect(moves[1]!.reversalOfId).toBe(moves[0]!.id);
  });

  it('a dish whose ingredient is out of stock becomes unavailable (setting-driven)', async () => {
    const menu = async () => {
      const r = ok(await asA('get', `/restaurant/outlets/${outletId}/menu`));
      const all = [
        ...r.body.categories.flatMap((c: { items: unknown[] }) => c.items),
        ...r.body.uncategorized,
      ];
      return all.find((i: { id: string }) => i.id === menuPoisson) as { available: boolean };
    };
    expect((await menu()).available).toBe(true);
    ok(
      await inv('post', '/movements/loss').send({
        itemId: it_.capitaine!,
        warehouseId: kitchen,
        qty: 2.7,
        reason: 'Rupture fournisseur',
      }),
      201,
    );
    expect((await menu()).available).toBe(false);
    ok(await entry(it_.capitaine!, kitchen, 5, 2000), 201);
    expect((await menu()).available).toBe(true);
  });

  it('send to kitchen is refused when the stock cannot cover the recipe', async () => {
    const o = ok(
      await asA('post', '/restaurant/orders').send({ outletId, type: 'TAKEAWAY' }),
      201,
    ).body;
    ok(
      await asA('post', `/restaurant/orders/${o.id}/items`).send({
        items: [{ menuItemId: menuPoisson, qty: 12 }],
      }),
      201,
    );
    const before = await level(it_.capitaine!, kitchen);
    const s = await asA('post', `/restaurant/orders/${o.id}/send`).send({});
    expect(s.status).toBe(409);
    expect(await level(it_.capitaine!, kitchen)).toBe(before);
  });
});

// ───────────────────────────── maintenance and housekeeping ─────────────────────────────

describe('maintenance parts and housekeeping amenities', () => {
  it('completing a work order draws its stock parts from the maintenance store (idempotent)', async () => {
    await mkItem('joint', { unit: 'piece' });
    ok(await entry(it_.joint!, mtStore, 10, 300), 201);
    const req = ok(
      await asA('post', '/maintenance/requests').send({
        propertyId: A.propertyId,
        roomId: SA.rooms['102'],
        title: 'Robinet qui fuit',
        priority: 'NORMAL',
      }),
      201,
    );
    ok(
      await asA('post', `/maintenance/requests/${req.body.id}/assign`).send({
        assignedToId: techId,
      }),
    );
    const wos = await asA('get', '/maintenance/work-orders').query({ propertyId: A.propertyId });
    const wo = wos.body.items.find((w: { requestId: string }) => w.requestId === req.body.id);
    ok(await asA('post', `/maintenance/work-orders/${wo.id}/start`, tokTech));
    ok(
      await asA('post', `/maintenance/work-orders/${wo.id}/complete`, tokTech).send({
        laborMinutes: 20,
        parts: [{ label: 'Joint', quantity: 3, unitCost: 300, stockItemId: it_.joint }],
        resolution: 'Joint changé',
      }),
    );
    expect(await level(it_.joint!, mtStore)).toBe(7);
    const moves = await movementsOf('work_order', it_.joint);
    expect(moves).toHaveLength(1);
    expect(moves[0]!.type).toBe('CONSUMPTION');
  });

  it('housekeeping records amenity consumption from the mobile view; refuses beyond the stock', async () => {
    await mkItem('shampooing', { unit: 'piece' });
    ok(await entry(it_.shampooing!, hkStore, 20, 150), 201);
    const view = ok(await inv('get', '/consumables', tokHk).query({ propertyId: A.propertyId }));
    const hk = view.body.items.find((s: { warehouseId: string }) => s.warehouseId === hkStore);
    expect(hk.items.map((i: { name: string }) => i.name)).toContain('shampooing');
    ok(
      await inv('post', '/movements/consume', tokHk).send({
        warehouseId: hkStore,
        items: [{ itemId: it_.shampooing!, qty: 6 }],
        roomId: SA.rooms['101'],
      }),
      201,
    );
    expect(await level(it_.shampooing!, hkStore)).toBe(14);
    const over = await inv('post', '/movements/consume', tokHk).send({
      warehouseId: hkStore,
      items: [{ itemId: it_.shampooing!, qty: 100 }],
    });
    expect(over.status).toBe(409);
  });
});

// ───────────────────────────── purchasing ─────────────────────────────

describe('suppliers and purchase orders', () => {
  let poId: string;
  let lineId: string;

  it('creates a draft, numbers it at creation without gaps, receives partially then fully', async () => {
    const sup = ok(
      await inv('post', '/suppliers').send({ name: 'Grossiste Lomé', leadTimeDays: 2 }),
      201,
    );
    const po = ok(
      await inv('post', '/purchase-orders').send({
        propertyId: A.propertyId,
        supplierId: sup.body.id,
        warehouseId: store,
        lines: [{ itemId: it_.riz, qty: 4, unitCost: 25_000 }],
      }),
      201,
    );
    poId = po.body.id;
    lineId = po.body.lines[0].id;
    expect(po.body.status).toBe('DRAFT');
    expect(po.body.total).toBe(100_000);
    const sent = ok(await inv('post', `/purchase-orders/${poId}/send`));
    expect(sent.body.status).toBe('SENT');
    expect(sent.body.number).toMatch(/^BC-\d{4}-\d{5}$/);
    // a sent order is no longer editable
    expect((await inv('patch', `/purchase-orders/${poId}`).send({ notes: 'x' })).status).toBe(409);

    const before = await level(it_.riz!, store);
    const p1 = ok(
      await inv('post', `/purchase-orders/${poId}/receive`).send({
        warehouseId: store,
        reference: 'BL-001',
        lines: [{ lineId, qty: 1 }],
      }),
      201,
    );
    expect(p1.body.status).toBe('PARTIAL');
    expect(await level(it_.riz!, store)).toBe(before + 50); // 1 sack = 50 kg
    // cost per stock unit: 25 000 / 50 = 500 -> average moves down
    expect(await avgCost(it_.riz!)).toBeLessThan(1250);
    // more than ordered: refused
    const over = await inv('post', `/purchase-orders/${poId}/receive`).send({
      warehouseId: store,
      lines: [{ lineId, qty: 4 }],
    });
    expect(over.status).toBe(409);
    const p2 = ok(
      await inv('post', `/purchase-orders/${poId}/receive`).send({
        warehouseId: store,
        lines: [{ lineId, qty: 3 }],
      }),
      201,
    );
    expect(p2.body.status).toBe('RECEIVED');
    expect(await level(it_.riz!, store)).toBe(before + 200);
    expect((await movementsOf('goods_receipt_line', it_.riz)).length).toBe(2);
  });

  it('numbers consecutive orders without gaps; a cancelled order keeps its number', async () => {
    const sup = (await inv('get', '/suppliers')).body.items[0].id as string;
    const mk = async () =>
      ok(
        await inv('post', '/purchase-orders').send({
          propertyId: A.propertyId,
          supplierId: sup,
          warehouseId: store,
          lines: [{ itemId: it_.sucre, qty: 2, unitCost: 5_000 }],
        }),
        201,
      ).body.id as string;
    const a = ok(await inv('post', `/purchase-orders/${await mk()}/send`)).body.number as string;
    const draft = await mk();
    const cancelled = ok(
      await inv('post', `/purchase-orders/${draft}/cancel`).send({ reason: 'Plus nécessaire' }),
    );
    expect(cancelled.body.status).toBe('CANCELLED');
    const b = ok(await inv('post', `/purchase-orders/${await mk()}/send`)).body.number as string;
    const n = (s: string) => Number(s.split('-')[2]);
    expect(n(cancelled.body.number)).toBe(n(a) + 1);
    expect(n(b)).toBe(n(a) + 2);
  });

  it('renders the purchase order PDF', async () => {
    const r = ok(await inv('get', `/purchase-orders/${poId}/pdf`));
    expect(r.body.url).toMatch(/^https:\/\/files\.test\//);
  });
});

// ───────────────────────────── suggestions ─────────────────────────────

describe('reorder suggestions', () => {
  it('derives the suggestion from the consumption, then drafts a purchase order', async () => {
    await mkItem('savon', { unit: 'piece', safetyQty: 10, leadTimeDays: 2 });
    ok(await entry(it_.savon!, hkStore, 100, 100), 201);
    ok(
      await inv('post', '/movements/consume', tokHk).send({
        warehouseId: hkStore,
        items: [{ itemId: it_.savon!, qty: 90 }],
      }),
      201,
    );
    const run = ok(await inv('post', '/suggestions/run').send({ propertyId: A.propertyId }));
    expect(run.body.created).toBeGreaterThan(0);
    const list = ok(await inv('get', '/suggestions').query({ propertyId: A.propertyId }));
    const s = list.body.items.find((x: { itemId: string }) => x.itemId === it_.savon);
    expect(s).toMatchObject({ currentQty: 10, avgDaily: 3, leadDays: 2, safetyQty: 10 });
    expect(s.suggestedQty).toBeGreaterThanOrEqual(6);
    // idempotent: a second run does not duplicate the open suggestion
    ok(await inv('post', '/suggestions/run').send({ propertyId: A.propertyId }));
    const again = ok(await inv('get', '/suggestions').query({ propertyId: A.propertyId }));
    expect(again.body.items.filter((x: { itemId: string }) => x.itemId === it_.savon)).toHaveLength(
      1,
    );

    const sup = (await inv('get', '/suppliers')).body.items[0].id as string;
    const po = ok(
      await inv('post', '/suggestions/purchase-order').send({
        suggestionIds: [s.id],
        supplierId: sup,
      }),
      201,
    );
    expect(po.body.orders).toHaveLength(1);
    const drafted = ok(await inv('get', `/purchase-orders/${po.body.orders[0].id}`));
    expect(drafted.body.status).toBe('DRAFT');
    expect(drafted.body.lines[0].itemId).toBe(it_.savon);
    const open = ok(await inv('get', '/suggestions').query({ propertyId: A.propertyId }));
    expect(open.body.items.find((x: { id: string }) => x.id === s.id)).toBeUndefined();
  });
});

// ───────────────────────────── physical inventory ─────────────────────────────

describe('physical inventory', () => {
  it('values the variances and validates them as adjustments (once)', async () => {
    const c = ok(await inv('post', '/counts').send({ warehouseId: hkStore }), 201).body;
    expect(c.status).toBe('DRAFT');
    expect((await inv('post', '/counts').send({ warehouseId: hkStore })).status).toBe(409); // one open session
    const shamp = c.lines.find((l: { itemId: string }) => l.itemId === it_.shampooing);
    expect(shamp.expectedQty).toBe(14);
    const saved = ok(
      await inv('put', `/counts/${c.id}/lines`).send({
        lines: [{ itemId: it_.shampooing, countedQty: 11 }],
      }),
    );
    const line = saved.body.lines.find((l: { itemId: string }) => l.itemId === it_.shampooing);
    expect(line).toMatchObject({ variance: -3, varianceValue: -450 });
    expect(saved.body.status).toBe('IN_PROGRESS');
    const done = ok(await inv('post', `/counts/${c.id}/validate`));
    expect(done.body.status).toBe('VALIDATED');
    expect(await level(it_.shampooing!, hkStore)).toBe(11);
    ok(await inv('post', `/counts/${c.id}/validate`)); // replay: no second adjustment
    expect(await level(it_.shampooing!, hkStore)).toBe(11);
    const adj = (await movementsOf('stock_count', it_.shampooing)).filter(
      (m) => m.type === 'ADJUST',
    );
    expect(adj).toHaveLength(1);
    expect(
      (
        await inv('put', `/counts/${c.id}/lines`).send({
          lines: [{ itemId: it_.shampooing, countedQty: 1 }],
        })
      ).status,
    ).toBe(409);
  });
});

// ───────────────────────────── minibar ─────────────────────────────

describe('minibar (EX-32)', () => {
  it('counts a room: folio re-invoicing and stock outflow, idempotent', async () => {
    await mkItem('cola', { unit: 'piece', salePrice: 1_500 });
    await mkItem('eau', { unit: 'piece', salePrice: 1_000 });
    ok(await entry(it_.cola!, minibarStore, 20, 400), 201);
    ok(await entry(it_.eau!, minibarStore, 20, 200), 201);
    const tpl = ok(
      await inv('post', '/minibar/templates').send({
        propertyId: A.propertyId,
        roomTypeId: SA.std,
        name: 'Standard',
        items: [
          { itemId: it_.cola, qty: 2 },
          { itemId: it_.eau, qty: 2, price: 1_200 },
        ],
      }),
      201,
    );
    // one composition per room type
    expect(
      (
        await inv('post', '/minibar/templates').send({
          propertyId: A.propertyId,
          roomTypeId: SA.std,
          name: 'Doublon',
          items: [{ itemId: it_.cola, qty: 1 }],
        })
      ).status,
    ).toBe(409);
    const stay = await inHouse('101');
    const rooms = ok(await inv('get', '/minibar/rooms', tokHk).query({ propertyId: A.propertyId }));
    const r101 = rooms.body.items.find((r: { roomId: string }) => r.roomId === stay.roomId);
    expect(r101).toMatchObject({ inHouse: true, stayId: stay.stayId });
    expect(r101.template.id).toBe(tpl.body.id);

    const count = ok(
      await inv('post', '/minibar/counts', tokHk).send({
        roomId: stay.roomId,
        lines: [
          { itemId: it_.cola, remaining: 0 }, // 2 consumed
          { itemId: it_.eau, remaining: 1 }, // 1 consumed
        ],
      }),
      201,
    ).body;
    expect(count.totalAmount).toBe(2 * 1_500 + 1_200);
    expect(count.postedAt).not.toBeNull();
    expect(count.refill).toHaveLength(2);
    expect(await level(it_.cola!, minibarStore)).toBe(18);
    expect(await level(it_.eau!, minibarStore)).toBe(19);
    const lines = await env.services.admin.folioLine.findMany({
      where: { tenantId: A.tenantId, sourceType: 'minibar_count', sourceId: count.id },
    });
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.departmentCode === 'MINIBAR')).toBe(true);

    // replay: nothing more is billed nor drawn
    const replay = ok(await inv('post', `/minibar/counts/${count.id}/post`, tokHk));
    expect(replay.body.replay).toBe(true);
    expect(await level(it_.cola!, minibarStore)).toBe(18);
    expect(
      await env.services.admin.folioLine.count({
        where: { tenantId: A.tenantId, sourceType: 'minibar_count', sourceId: count.id },
      }),
    ).toBe(2);
    // more left than the standard quantity is refused
    const bad = await inv('post', '/minibar/counts', tokHk).send({
      roomId: stay.roomId,
      lines: [{ itemId: it_.cola, remaining: 5 }],
    });
    expect(bad.status).toBe(422);
  });

  it('an empty room is counted for the stock only (nothing billed)', async () => {
    const r = ok(
      await inv('post', '/minibar/counts', tokHk).send({
        roomId: SA.rooms['103'],
        lines: [{ itemId: it_.cola, remaining: 1 }],
      }),
      201,
    ).body;
    expect(r.folioId).toBeNull();
    expect(await level(it_.cola!, minibarStore)).toBe(17);
  });
});

// ───────────────────────────── reports ─────────────────────────────

describe('reports', () => {
  it('consumption per department and restaurant food cost', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const q = { propertyId: A.propertyId, from: today, to: today };
    const c = ok(await inv('get', '/reports/consumption').query(q));
    expect(c.body.total).toBeGreaterThan(0);
    const f = ok(await inv('get', '/reports/food-cost').query({ ...q, outletId }));
    expect(Array.isArray(f.body.items)).toBe(true);
    expect(
      (await inv('get', '/reports/movements').query({ ...q, from: '2026-12-31', to: '2026-01-01' }))
        .status,
    ).toBe(422);
  });
});

// ───────────────────────────── security ─────────────────────────────

describe('access control', () => {
  it('isolates tenants (RLS) and hides foreign ids', async () => {
    const other = await call('get', B, tokB, '/inventory/items');
    expect(other.status).toBe(200);
    expect(other.body.items).toHaveLength(0);
    expect((await call('get', B, tokB, `/inventory/items/${it_.riz}`)).status).toBe(404);
    expect(
      (
        await call('post', B, tokB, '/inventory/movements/entry').send({
          itemId: it_.riz,
          warehouseId: store,
          qty: 1,
          unitCost: 1,
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    const pos = await call('get', B, tokB, `/inventory/purchase-orders`).query({
      propertyId: A.propertyId,
    });
    expect(pos.status !== 200 || pos.body.items.length === 0).toBe(true);
    expect(await env.services.admin.stockMovement.count({ where: { tenantId: B.tenantId } })).toBe(
      0,
    );
  });

  it('refuses without the permission', async () => {
    const r = await inv('post', '/movements/entry', tokReader).send({
      itemId: it_.riz,
      warehouseId: store,
      qty: 1,
      unitCost: 1,
    });
    expect(r.status).toBe(403);
    expect(
      (await inv('post', '/items', tokHk).send({ sku: 'X', name: 'x', unit: 'u' })).status,
    ).toBe(403);
    expect((await inv('get', '/items', tokHk)).status).toBe(403); // consume does not read the catalogue
    expect(
      (await inv('post', '/purchase-orders/' + crypto.randomUUID() + '/send', tokReader)).status,
    ).toBe(403);
    expect((await inv('get', '/items', tokReader)).status).toBe(200);
  });

  it('refuses everything when the inventory feature is not in the plan', async () => {
    const r = await call('get', NOFEAT, tokNoFeat, '/inventory/items');
    expect(r.status).toBe(402);
    expect(r.body.code).toBe('FEATURE_NOT_IN_PLAN');
  });

  it('suspended subscription: reads work, writes are refused', async () => {
    expect((await call('get', SUSP, tokSusp, '/inventory/items')).status).toBe(200);
    const w = await call('post', SUSP, tokSusp, '/inventory/items').send({
      sku: 'S1',
      name: 's',
      unit: 'kg',
    });
    expect(w.status).toBe(402);
    expect(w.body.code).toBe('SUBSCRIPTION_SUSPENDED');
  });

  it('stock logic stays off for a tenant without the feature (restaurant unaffected)', async () => {
    const out = await call('get', NOFEAT, tokNoFeat, '/restaurant/outlets').query({
      propertyId: NOFEAT.propertyId,
    });
    expect(out.status).toBe(200);
  });
});
