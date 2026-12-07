import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { QueueFactory, relayOutbox, runJob } from '../src/jobs/index.js';
import { balanceAssignments, roomPriority } from '../src/modules/housekeeping/plan.js';
import {
  advanceDue,
  generatePreventive,
  nextDueAfter,
  preventiveJobId,
  preventiveMaintenanceJob,
  preventiveTickJob,
  setOpsStorage,
  setPartsConsumer,
  type PartsConsumer,
} from '../src/modules/maintenance/index.js';
import { reviewLostFound, runLostFoundTick } from '../src/modules/lost-found/index.js';
import { closeReservationQueues, systemCtx } from '../src/modules/reservations/index.js';
import { queuesOf } from '../src/modules/reservations/context.js';
import type { RealtimeEmitter } from '../src/realtime/socket.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';
import { seedLodging, type LodgingSeed } from './helpers/lodging-seed.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;
let B: TenantFixture;
let SUSP: TenantFixture;
let S: LodgingSeed;
let tokA: string;
let tokB: string;
let tokSusp: string;
let tokAgent1: string;
let tokAgent2: string;
let tokTech: string;
let tokTech2: string;
let tokReader: string;
let agent1: string;
let agent2: string;
let tech: string;
let tech2: string;

const T = '/api/v1/t';
type Method = 'get' | 'post' | 'patch' | 'delete';
const call = (method: Method, f: TenantFixture, tok: string, path: string) =>
  request(app)[method](`${T}${path}`).set('Host', f.host).set('Authorization', `Bearer ${tok}`);
const asA = (method: Method, path: string) => call(method, A, tokA, path);
const as = (tok: string, method: Method, path: string) => call(method, A, tok, path);

const TODAY = '2026-11-12'; // business date of the fixtures

const book = (arrival: string, departure: string, roomId: string, roomTypeId: string, adults = 2) =>
  asA('post', '/reservations').send({
    propertyId: A.propertyId,
    arrival,
    departure,
    guest: { firstName: 'Ama', lastName: 'Mensah', email: 'ama@example.com' },
    rooms: [{ roomTypeId, ratePlanId: S.bar, roomId, adults }],
  });

const hk = (roomId: string) => env.services.admin.room.findUniqueOrThrow({ where: { id: roomId } });

async function staff(tenant: TenantFixture, permissions: string[]) {
  const id = await addUser(env.services.admin, tenant.tenantId, permissions);
  await env.services.admin.userProperty.create({
    data: { tenantId: tenant.tenantId, userId: id, propertyId: tenant.propertyId },
  });
  return { id, token: await mintToken(env.services.config, { sub: id, tid: tenant.tenantId }) };
}

beforeAll(async () => {
  env = createTestEnv();
  ({ app } = createApp(env.services));
  const { admin, config } = env.services;
  A = await createTenantFixture(admin, {
    label: 'ma',
    features: ['lodging.core', 'housekeeping', 'maintenance.preventive'],
  });
  // No housekeeping, no preventive maintenance in the plan.
  B = await createTenantFixture(admin, { label: 'mb', features: ['lodging.core'] });
  SUSP = await createTenantFixture(admin, {
    label: 'ms',
    features: ['lodging.core', 'housekeeping'],
    subscription: 'SUSPENDED',
  });
  S = await seedLodging(admin, A.tenantId, A.propertyId);
  await seedLodging(admin, B.tenantId, B.propertyId);
  tokA = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  tokSusp = await mintToken(config, { sub: SUSP.userId, tid: SUSP.tenantId });
  const a1 = await staff(A, [
    'housekeeping.update',
    'housekeeping.read',
    'maintenance.create',
    'lost_found.declare',
    'lost_found.read',
  ]);
  const a2 = await staff(A, ['housekeeping.update', 'housekeeping.read']);
  const t1 = await staff(A, ['maintenance.read', 'maintenance.update', 'assets.read']);
  const t2 = await staff(A, ['maintenance.read', 'maintenance.update']);
  const rd = await staff(A, ['reservations.read']);
  [agent1, tokAgent1] = [a1.id, a1.token];
  [agent2, tokAgent2] = [a2.id, a2.token];
  [tech, tokTech] = [t1.id, t1.token];
  [tech2, tokTech2] = [t2.id, t2.token];
  tokReader = rd.token;
  setOpsStorage(() => ({
    put: (i) => Promise.resolve({ key: `t/x/${i.key}`, size: 1 }),
    signedUrl: (k: string) => Promise.resolve(`https://files.test/${k}`),
    delete: () => Promise.resolve(),
  }));
});

afterAll(async () => {
  setOpsStorage(null);
  setPartsConsumer(null);
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

const outbox = (type: string) =>
  env.services.admin.outboxEvent.findMany({
    where: { tenantId: A.tenantId, type },
    orderBy: { createdAt: 'asc' },
  });

// ───────────────────────────── pure logic ─────────────────────────────

describe('housekeeping plan balancing (pure)', () => {
  it('spreads minutes evenly, keeps priorities first and reports overload', () => {
    const rooms = Array.from({ length: 8 }, (_, i) => ({
      roomId: `r${i}`,
      number: `${100 + i}`,
      floor: i < 4 ? '1' : '2',
      type: 'CHECKOUT' as const,
      minutes: i === 0 ? 60 : 30,
      rank: i === 3 ? 0 : 2,
    }));
    const r = balanceAssignments(
      rooms,
      [
        { id: 'a', load: 0, floors: [] },
        { id: 'b', load: 0, floors: [] },
      ],
      120,
    );
    expect(r.assignments).toHaveLength(8);
    expect(Math.abs((r.loads.a ?? 0) - (r.loads.b ?? 0))).toBeLessThanOrEqual(30);
    expect(r.overloaded).toEqual(expect.arrayContaining(['a']));
    const mine = r.assignments.filter(
      (x) => x.agentId === r.assignments.find((y) => y.roomId === 'r3')!.agentId,
    );
    expect(mine.find((x) => x.roomId === 'r3')!.sortOrder).toBe(0);
    expect(roomPriority({ departureToday: true, arrivalToday: true, needsCleaning: true })).toBe(
      'URGENT',
    );
    expect(roomPriority({ departureToday: false, arrivalToday: false, needsCleaning: false })).toBe(
      'LOW',
    );
  });

  it('computes the next preventive due date by days, weeks and months', () => {
    expect(advanceDue('2026-01-31', 'MONTHS', 1)).toBe('2026-02-28');
    expect(advanceDue('2026-11-12', 'WEEKS', 2)).toBe('2026-11-26');
    expect(nextDueAfter('2026-11-01', '2026-11-12', 'DAYS', 7)).toBe('2026-11-15');
  });
});

// ───────────────────────────── housekeeping ─────────────────────────────

describe('housekeeping transitions', () => {
  it('runs DIRTY → IN_PROGRESS → CLEAN → INSPECTED with history, refuses invalid and unauthorised moves', async () => {
    const room = S.rooms['101']!;
    await env.services.admin.room.update({ where: { id: room }, data: { hkStatus: 'DIRTY' } });
    const st = (status: string, tok = tokA) =>
      as(tok, 'post', `/housekeeping/rooms/${room}/status`).send({ status });

    expect((await st('IN_PROGRESS')).status).toBe(200);
    const bad = await st('INSPECTED');
    expect(bad.status).toBe(409);
    expect(bad.body.meta.reason).toBe('INVALID_TRANSITION');
    expect((await st('CLEAN')).status).toBe(200);

    // The agent has no inspect permission and the room is not theirs.
    expect((await st('INSPECTED', tokAgent2)).status).toBe(403);
    expect((await st('DIRTY', tokAgent2)).status).toBe(403);

    const inspected = await as(tokA, 'post', `/housekeeping/rooms/${room}/inspect`).send({
      passed: true,
    });
    expect(inspected.status, JSON.stringify(inspected.body)).toBe(200);
    expect((await hk(room)).hkStatus).toBe('INSPECTED');

    const history = await asA('get', `/housekeeping/rooms/${room}/history`);
    expect(history.status).toBe(200);
    expect(history.body.items.map((h: { to: string }) => h.to)).toEqual([
      'INSPECTED',
      'CLEAN',
      'IN_PROGRESS',
    ]);
    expect(history.body.items[0].userId).toBe(A.userId);

    // A failed inspection sends the room back to DIRTY.
    await st('DIRTY');
    await st('CLEAN');
    const failed = await asA('post', `/housekeeping/rooms/${room}/inspect`).send({
      passed: false,
      note: 'Dust',
    });
    expect(failed.body.to).toBe('DIRTY');
    expect(await outbox('housekeeping.room_status_changed')).not.toHaveLength(0);
  });

  it('front desk: check-in honours require_inspection, check-out puts the room DIRTY with a realtime event', async () => {
    const { admin } = env.services;
    const room = S.rooms['102']!;
    await admin.room.update({ where: { id: room }, data: { hkStatus: 'CLEAN' } });
    const b = await book(TODAY, '2026-11-13', room, S.std);
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    const rrId = b.body.reservation.rooms[0].id as string;
    const body = {
      reservationRoomId: rrId,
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
    };
    // Inspection required: a CLEAN room is refused, an INSPECTED one is accepted.
    await admin.setting.create({
      data: {
        tenantId: A.tenantId,
        scope: 'TENANT',
        scopeId: A.tenantId,
        key: 'housekeeping.require_inspection',
        value: true,
      },
    });
    const refused = await asA('post', '/front-desk/stays').send(body);
    expect(refused.status).toBe(409);
    expect(refused.body.meta.reason).toBe('ROOM_NOT_CLEAN');
    await admin.room.update({ where: { id: room }, data: { hkStatus: 'INSPECTED' } });
    const ci = await asA('post', '/front-desk/stays').send(body);
    expect(ci.status, JSON.stringify(ci.body)).toBe(201);
    await admin.setting.deleteMany({
      where: { tenantId: A.tenantId, key: 'housekeeping.require_inspection' },
    });

    const co = await asA('post', `/front-desk/stays/${ci.body.stayId}/checkout`).send({
      overrideReason: 'Test',
    });
    expect(co.status, JSON.stringify(co.body)).toBe(200);
    expect((await hk(room)).hkStatus).toBe('DIRTY');
    const evt = (await outbox('housekeeping.room_status_changed')).filter(
      (e) => (e.payload as { roomId?: string; to?: string }).roomId === room,
    );
    expect(evt.at(-1)!.payload).toMatchObject({
      to: 'DIRTY',
      departments: ['HOUSEKEEPING', 'FRONT_DESK'],
    });
    // Re-applying the service on a DIRTY room is a no-op; a room under an outage keeps its status.
    const { runWithTenant } = await import('@hm/database');
    const { markRoomsDirty } = await import('../src/modules/housekeeping/index.js');
    const blocked = S.rooms['103']!;
    await admin.room.update({ where: { id: blocked }, data: { hkStatus: 'OUT_OF_SERVICE' } });
    const changed = await runWithTenant(A.tenantId, () =>
      markRoomsDirty(systemCtx(env.services, A.tenantId), A.propertyId, [room, blocked]),
    );
    expect(changed).toEqual([]);
    await admin.room.update({ where: { id: blocked }, data: { hkStatus: 'CLEAN' } });
  });

  it('a direct /lodging room block is refused when a reservation is assigned (same 409)', async () => {
    const room = S.rooms['301']!;
    const r = await book('2026-12-15', '2026-12-17', room, S.sgl, 1);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const res = await asA('post', '/lodging/room-blocks').send({
      roomId: room,
      fromDate: '2026-12-16',
      toDate: '2026-12-18',
      reason: 'MAINTENANCE',
    });
    expect(res.status).toBe(409);
    expect(res.body.meta.reason).toBe('ROOM_HAS_RESERVATIONS');
    expect(res.body.meta.reservations[0].number).toBe(r.body.reservation.number);
    const ok = await asA('post', '/lodging/room-blocks').send({
      roomId: room,
      fromDate: '2026-12-17',
      toDate: '2026-12-18',
      reason: 'MAINTENANCE',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it('a room is ready for an arrival once CLEAN, or INSPECTED when the setting requires it', async () => {
    const room = S.rooms['201']!;
    await env.services.admin.room.update({ where: { id: room }, data: { hkStatus: 'CLEAN' } });
    const ready = async () =>
      (await asA('get', `/housekeeping/rooms/${room}/readiness`)).body.ready as boolean;
    expect(await ready()).toBe(true);
    await env.services.admin.setting.create({
      data: {
        tenantId: A.tenantId,
        scope: 'TENANT',
        scopeId: A.tenantId,
        key: 'housekeeping.require_inspection',
        value: true,
      },
    });
    expect(await ready()).toBe(false);
    await env.services.admin.room.update({ where: { id: room }, data: { hkStatus: 'INSPECTED' } });
    expect(await ready()).toBe(true);
    await env.services.admin.setting.deleteMany({
      where: { tenantId: A.tenantId, key: 'housekeeping.require_inspection' },
    });
  });

  it('board: occupancy, arrival/departure of the day, priority, readiness', async () => {
    const dirty = S.rooms['301']!;
    await env.services.admin.room.update({ where: { id: dirty }, data: { hkStatus: 'DIRTY' } });
    const arrival = await book(TODAY, '2026-11-14', dirty, S.sgl, 1);
    expect(arrival.status, JSON.stringify(arrival.body)).toBe(201);
    const res = await asA('get', '/housekeeping/board').query({ propertyId: A.propertyId });
    expect(res.status).toBe(200);
    const row = res.body.rooms.find((r: { number: string }) => r.number === '301');
    expect(row).toMatchObject({
      status: 'DIRTY',
      occupancy: 'VACANT',
      priority: 'HIGH',
      readyForArrival: false,
    });
    expect(row.arrival.reservationNumber).toMatch(/^RES-/);
    expect(res.body.summary.arrivalsNotReady).toBeGreaterThanOrEqual(1);
  });

  it('generates a balanced plan, idempotently, and the agent sees only their rooms', async () => {
    for (const n of ['101', '102', '103', '201', '301'])
      await env.services.admin.room.update({
        where: { id: S.rooms[n]! },
        data: { hkStatus: 'DIRTY' },
      });
    const gen = () =>
      asA('post', '/housekeeping/plan/generate').send({
        propertyId: A.propertyId,
        agentIds: [agent1, agent2],
      });
    const first = await gen();
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.created).toBe(5);
    const loads = Object.values(first.body.loads) as number[];
    expect(Math.abs(loads[0]! - loads[1]!)).toBeLessThanOrEqual(35);
    const second = await gen();
    expect(second.body.created).toBe(5);
    const plan = await asA('get', '/housekeeping/plan').query({ propertyId: A.propertyId });
    expect(plan.body.tasks).toHaveLength(5);

    const mine = await as(tokAgent1, 'get', '/housekeeping/my-rooms').query({
      propertyId: A.propertyId,
    });
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    const ids = mine.body.items.map((t: { assignedToId: string }) => t.assignedToId);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids)).toEqual(new Set([agent1]));

    // Their own room: allowed. A room of the other agent: refused.
    const own = mine.body.items[0].roomId as string;
    const other = plan.body.tasks.find((t: { assignedToId: string }) => t.assignedToId === agent2)
      .roomId as string;
    expect(
      (
        await as(tokAgent1, 'post', `/housekeeping/rooms/${own}/status`).send({
          status: 'IN_PROGRESS',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await as(tokAgent1, 'post', `/housekeeping/rooms/${other}/status`).send({
          status: 'IN_PROGRESS',
        })
      ).status,
    ).toBe(403);
    const task = (
      await asA('get', '/housekeeping/plan').query({ propertyId: A.propertyId })
    ).body.tasks.find((t: { roomId: string }) => t.roomId === own);
    expect(task.status).toBe('IN_PROGRESS');
    // An unknown agent is refused.
    const bad = await asA('post', '/housekeeping/plan/generate').send({
      propertyId: A.propertyId,
      agentIds: [tech],
    });
    expect(bad.status).toBe(422);
  });

  it('an agent reports a problem: a maintenance request is created for the room', async () => {
    const res = await as(tokAgent1, 'post', `/housekeeping/rooms/${S.rooms['101']}/issue`).send({
      title: 'Leaking tap',
      priority: 'HIGH',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ roomNumber: '101', source: 'STAFF', priority: 'HIGH' });
  });
});

// ───────────────────────────── maintenance ─────────────────────────────

describe('maintenance requests and work orders', () => {
  let requestId: string;

  it('creates a request with an SLA deadline; URGENT raises a realtime event and notifies technicians', async () => {
    const res = await as(tokAgent1, 'post', '/maintenance/requests').send({
      propertyId: A.propertyId,
      roomId: S.rooms['102'],
      title: 'No hot water',
      priority: 'URGENT',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    requestId = res.body.id;
    const due = new Date(res.body.dueAt).getTime() - new Date(res.body.createdAt).getTime();
    expect(Math.round(due / 3_600_000)).toBe(4);
    const urgent = (await outbox('maintenance.urgent')).at(-1)!;
    expect(urgent.payload).toMatchObject({
      requestId,
      departments: ['MAINTENANCE', 'FRONT_DESK'],
    });
    const notes = await env.services.admin.notification.findMany({
      where: { tenantId: A.tenantId, type: 'maintenance.urgent' },
    });
    expect(notes.map((n) => n.userId)).toEqual(expect.arrayContaining([tech, tech2]));
    expect(notes.map((n) => n.userId)).not.toContain(agent1);

    const list = await asA('get', '/maintenance/requests').query({
      propertyId: A.propertyId,
      scope: 'open',
    });
    expect(list.body.items[0].id).toBe(requestId); // URGENT first
  });

  it('a request needs a room, a zone or an equipment; a photo goes through the storage helper', async () => {
    const bad = await asA('post', '/maintenance/requests').send({
      propertyId: A.propertyId,
      title: 'Nothing targeted',
    });
    expect(bad.status).toBe(422);
    const photo = await as(tokAgent1, 'post', `/maintenance/requests/${requestId}/photos`).attach(
      'file',
      Buffer.from('fake-image'),
      { filename: 'leak.png', contentType: 'image/png' },
    );
    expect(photo.status, JSON.stringify(photo.body)).toBe(201);
    expect(photo.body.url).toMatch(/^https:\/\/files\.test\//);
    const detail = await asA('get', `/maintenance/requests/${requestId}`);
    expect(detail.body.photos).toHaveLength(1);
    const text = await as(tokAgent1, 'post', `/maintenance/requests/${requestId}/photos`).attach(
      'file',
      Buffer.from('x'),
      { filename: 'a.txt', contentType: 'text/plain' },
    );
    expect(text.status).toBe(422);
  });

  it('assign → start → complete: labour, parts in whole XOF, request resolved, stock hook called', async () => {
    const hooked: unknown[] = [];
    const consumer: PartsConsumer = (_c, _tx, wo, parts) => {
      hooked.push({ wo: wo.id, parts });
      return Promise.resolve();
    };
    setPartsConsumer(consumer);
    const assigned = await asA('post', `/maintenance/requests/${requestId}/assign`).send({
      assignedToId: tech,
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    expect(assigned.body.status).toBe('ASSIGNED');
    const wos = await asA('get', '/maintenance/work-orders').query({ propertyId: A.propertyId });
    const wo = wos.body.items.find((w: { requestId: string }) => w.requestId === requestId);
    expect(wo).toMatchObject({ status: 'OPEN', assignedToId: tech });

    // Another technician cannot work on it; the assignee can.
    expect((await as(tokTech2, 'post', `/maintenance/work-orders/${wo.id}/start`)).status).toBe(
      403,
    );
    const started = await as(tokTech, 'post', `/maintenance/work-orders/${wo.id}/start`);
    expect(started.body.status).toBe('IN_PROGRESS');
    expect((await asA('get', `/maintenance/requests/${requestId}`)).body.status).toBe(
      'IN_PROGRESS',
    );

    // Cannot resolve with an open work order.
    const early = await asA('patch', `/maintenance/requests/${requestId}`).send({
      status: 'RESOLVED',
    });
    expect(early.status).toBe(409);

    const stockItemId = crypto.randomUUID();
    const done = await as(tokTech, 'post', `/maintenance/work-orders/${wo.id}/complete`).send({
      laborMinutes: 45,
      parts: [
        { label: 'Mixer', quantity: 1, unitCost: 12_500, stockItemId },
        { label: 'Gasket', quantity: 3, unitCost: 750 },
      ],
      resolution: 'Mixer replaced',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: 'DONE', laborMinutes: 45, partsCost: 14_750 });
    expect(Number.isInteger(done.body.partsCost)).toBe(true);
    expect(hooked).toHaveLength(1);
    expect((hooked[0] as { parts: unknown[] }).parts).toHaveLength(1);
    const req = await asA('get', `/maintenance/requests/${requestId}`);
    expect(req.body.status).toBe('RESOLVED');
    expect(req.body.resolvedAt).toBeTruthy();
    setPartsConsumer(null);

    const hist = await asA('get', '/maintenance/history').query({
      propertyId: A.propertyId,
      roomId: S.rooms['102'],
    });
    expect(hist.body.requests[0].workOrders[0].partsCost).toBe(14_750);
  });

  it('a float cost is refused', async () => {
    const r = await asA('post', '/maintenance/requests').send({
      propertyId: A.propertyId,
      location: 'Lobby',
      title: 'Door closer',
    });
    const wo = await asA('post', `/maintenance/requests/${r.body.id}/work-orders`).send({});
    const bad = await asA('post', `/maintenance/work-orders/${wo.body.id}/complete`).send({
      laborMinutes: 10,
      parts: [{ label: 'x', quantity: 1, unitCost: 10.5 }],
    });
    expect(bad.status).toBe(422);
  });

  it('a guest MAINTENANCE request is linked to a maintenance request and follows its status', async () => {
    const { admin } = env.services;
    const guest = await admin.guest.create({
      data: { tenantId: A.tenantId, firstName: 'Kofi', lastName: 'Agbo' },
    });
    const resv = await book('2026-11-20', '2026-11-22', S.rooms['103']!, S.std);
    const rr = resv.body.reservation.rooms[0].id as string;
    const stay = await admin.stay.create({
      data: {
        tenantId: A.tenantId,
        propertyId: A.propertyId,
        reservationRoomId: rr,
        checkedInAt: new Date(),
      },
    });
    const gr = await admin.guestRequest.create({
      data: {
        tenantId: A.tenantId,
        propertyId: A.propertyId,
        stayId: stay.id,
        guestId: guest.id,
        type: 'MAINTENANCE',
        details: 'The air conditioning is noisy',
      },
    });
    const linked = await asA('post', `/maintenance/guest-requests/${gr.id}/maintenance`);
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    expect(linked.body).toMatchObject({ source: 'GUEST', roomNumber: '103' });
    const again = await asA('post', `/maintenance/guest-requests/${gr.id}/maintenance`);
    expect(again.body.id).toBe(linked.body.id);
    const wo = await asA('post', `/maintenance/requests/${linked.body.id}/work-orders`).send({});
    await asA('post', `/maintenance/work-orders/${wo.body.id}/complete`).send({ laborMinutes: 5 });
    const after = await admin.guestRequest.findUniqueOrThrow({ where: { id: gr.id } });
    expect(after.status).toBe('DONE');
  });
});

// ───────────────────────────── out of service ─────────────────────────────

describe('out of service vs reservations and availability', () => {
  const free = async (arrival: string, departure: string) => {
    const res = await asA('get', '/availability').query({
      propertyId: A.propertyId,
      arrival,
      departure,
      adults: 1,
      roomTypeId: S.dlx,
    });
    return res.body.roomTypes[0].freeByNight.map((n: { free: number }) => n.free) as number[];
  };

  it('refuses when a reservation is assigned, listing the reservations to move', async () => {
    const room = S.rooms['201']!;
    const r = await book('2026-12-05', '2026-12-08', room, S.dlx);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const res = await asA('post', `/maintenance/rooms/${room}/out-of-service`).send({
      fromDate: '2026-12-06',
      toDate: '2026-12-10',
      title: 'Repaint',
    });
    expect(res.status).toBe(409);
    expect(res.body.meta.reason).toBe('ROOM_HAS_RESERVATIONS');
    expect(res.body.meta.reservations).toHaveLength(1);
    expect(res.body.meta.reservations[0]).toMatchObject({
      number: r.body.reservation.number,
      arrival: '2026-12-05',
      departure: '2026-12-08',
      guestName: 'Ama Mensah',
    });
    expect(res.body.detail).toContain(r.body.reservation.number);
    expect(await env.services.admin.roomBlock.count({ where: { roomId: room } })).toBe(0);
    expect(await free('2026-12-06', '2026-12-08')).toEqual([0, 0]);
  });

  it('blocks the sale on the period, keeps the nights outside, and the booking engine refuses the room', async () => {
    const room = S.rooms['201']!;
    const res = await asA('post', `/maintenance/rooms/${room}/out-of-service`).send({
      fromDate: '2026-12-20',
      toDate: '2026-12-23',
      reason: 'MAINTENANCE',
      title: 'AC replacement',
      priority: 'NORMAL',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ roomNumber: '201', active: false });
    expect(await free('2026-12-19', '2026-12-24')).toEqual([1, 0, 0, 0, 1]);
    const clash = await book('2026-12-21', '2026-12-22', room, S.dlx);
    expect(clash.status).toBe(409);
    const req = await asA('get', `/maintenance/requests/${res.body.requestId}`);
    expect(req.body).toMatchObject({ blocksRoom: true, roomNumber: '201' });
    // Overlapping outage refused.
    const overlap = await asA('post', `/maintenance/rooms/${room}/out-of-service`).send({
      fromDate: '2026-12-22',
      toDate: '2026-12-26',
      title: 'Again',
    });
    expect(overlap.status).toBe(409);

    // Back in service: the nights are sellable again.
    const back = await asA('post', `/maintenance/out-of-service/${res.body.id}/return`).send({
      resolveRequest: false,
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(await free('2026-12-19', '2026-12-24')).toEqual([1, 1, 1, 1, 1]);
    expect((await outbox('inventory.released')).at(-1)!.payload).toMatchObject({
      cause: 'return_to_service',
    });
  });

  it('a running outage sets OUT_OF_SERVICE, shows on the board, and returns to DIRTY', async () => {
    const room = S.rooms['103']!;
    await env.services.admin.room.update({ where: { id: room }, data: { hkStatus: 'CLEAN' } });
    const res = await asA('post', `/maintenance/rooms/${room}/out-of-service`).send({
      fromDate: TODAY,
      toDate: '2026-11-16',
      title: 'Flooding',
      priority: 'URGENT',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.active).toBe(true);
    expect((await hk(room)).hkStatus).toBe('OUT_OF_SERVICE');
    const board = await asA('get', '/housekeeping/board').query({ propertyId: A.propertyId });
    const row = board.body.rooms.find((r: { number: string }) => r.number === '103');
    expect(row).toMatchObject({ status: 'OUT_OF_SERVICE', blockedUntil: '2026-11-16' });
    // Housekeeping cannot touch it.
    const hkTry = await asA('post', `/housekeeping/rooms/${room}/status`).send({ status: 'CLEAN' });
    expect(hkTry.status).toBe(409);
    expect(hkTry.body.meta.reason).toBe('ROOM_OUT_OF_SERVICE');

    const back = await asA('post', `/maintenance/out-of-service/${res.body.id}/return`).send({
      resolveRequest: true,
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect((await hk(room)).hkStatus).toBe('DIRTY');
    expect((await asA('get', `/maintenance/requests/${res.body.requestId}`)).body.status).toBe(
      'RESOLVED',
    );
  });
});

// ───────────────────────────── preventive ─────────────────────────────

describe('preventive maintenance', () => {
  let planId: string;

  it('creates plans (feature maintenance.preventive) and refuses a tenant without it', async () => {
    const res = await asA('post', '/maintenance/plans').send({
      propertyId: A.propertyId,
      roomId: S.rooms['101'],
      title: 'AC filter cleaning',
      frequencyType: 'WEEKS',
      frequencyValue: 2,
      firstDueDate: TODAY,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    planId = res.body.id;
    expect(res.body.nextDueDate).toBe(TODAY);
    const noFeature = await call('get', B, tokB, '/maintenance/plans').query({
      propertyId: B.propertyId,
    });
    expect(noFeature.status).toBe(402);
    expect(noFeature.body.code).toBe('FEATURE_NOT_IN_PLAN');
  });

  it('generates one request + work order per due date, whatever the number of runs', async () => {
    const at = new Date('2026-11-12T08:00:00Z');
    const ctx = () => systemCtx(env.services, A.tenantId);
    const { runWithTenant } = await import('@hm/database');
    const run = (d: Date) => runWithTenant(A.tenantId, () => generatePreventive(ctx(), d));
    const first = await run(at);
    expect(first.created).toBe(1);
    const again = await run(at);
    expect(again.created).toBe(0);
    const reqs = await env.services.admin.maintenanceRequest.findMany({
      where: { preventivePlanId: planId },
      include: { workOrders: true },
    });
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ source: 'PREVENTIVE', roomId: S.rooms['101'] });
    expect(reqs[0]!.workOrders).toHaveLength(1);
    const plan = await env.services.admin.preventivePlan.findUniqueOrThrow({
      where: { id: planId },
    });
    expect(plan.nextDueAt?.toISOString().slice(0, 10)).toBe('2026-11-26');

    // Even if the plan is rewound (crash between insert and update), no duplicate for that date.
    await env.services.admin.preventivePlan.update({
      where: { id: planId },
      data: { nextDueAt: new Date('2026-11-12') },
    });
    expect((await run(at)).created).toBe(0);
    expect(
      await env.services.admin.maintenanceRequest.count({ where: { preventivePlanId: planId } }),
    ).toBe(1);
    // Two weeks later: the next one.
    expect((await run(new Date('2026-11-26T08:00:00Z'))).created).toBe(1);
  });

  it('the daily tick enqueues one job per tenant and day; the job skips a tenant without the feature', async () => {
    const q = queuesOf(env.services);
    {
      const at = new Date('2026-12-01T02:15:00Z');
      const job = {
        id: 'tick',
        name: preventiveTickJob.name,
        data: { now: at.toISOString() },
      };
      // The tick uses the services' own queue factory: check the dedup through the job id helper.
      const res = (await runJob(preventiveTickJob, job as never, env.services)) as {
        tenants: number;
      };
      expect(res.tenants).toBeGreaterThanOrEqual(1);
      await runJob(preventiveTickJob, job as never, env.services); // replayed tick
      const jobId = preventiveJobId(A.tenantId, at);
      const queued = await q.queue('maintenance').getJob(jobId);
      expect(queued?.data).toMatchObject({ tenantId: A.tenantId });
      const all = await q
        .queue('maintenance')
        .getJobs(['waiting', 'delayed', 'active', 'completed']);
      expect(all.filter((j) => j.id === jobId)).toHaveLength(1);
      await queued?.remove();
      const out = (await runJob(
        preventiveMaintenanceJob,
        {
          id: 'j',
          name: preventiveMaintenanceJob.name,
          data: { tenantId: A.tenantId, now: at.toISOString() },
        } as never,
        env.services,
      )) as { created: number };
      expect(out.created).toBe(0); // plan next due 2026-12-10
      const skipped = (await runJob(
        preventiveMaintenanceJob,
        {
          id: 'j2',
          name: preventiveMaintenanceJob.name,
          data: { tenantId: B.tenantId, now: at.toISOString() },
        } as never,
        env.services,
      )) as { skipped?: string };
      expect(skipped.skipped).toBe('FEATURE_NOT_IN_PLAN');
    }
  });
});

// ───────────────────────────── lost & found ─────────────────────────────

describe('lost & found', () => {
  it('declares, journals, returns to the guest and refuses an early disposal', async () => {
    const declared = await as(tokAgent1, 'post', '/lost-found').send({
      propertyId: A.propertyId,
      roomId: S.rooms['101'],
      description: 'Black umbrella',
      storageLocation: 'Reception safe',
    });
    expect(declared.status, JSON.stringify(declared.body)).toBe(201);
    expect(declared.body).toMatchObject({ status: 'FOUND', roomNumber: '101' });
    const id = declared.body.id as string;
    // 90 days by default.
    const day = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).getTime();
    expect((day(declared.body.disposalDueAt) - day(declared.body.foundAt)) / 86_400_000).toBe(90);

    // The housekeeping agent cannot give it back (no manage permission).
    expect(
      (await as(tokAgent1, 'post', `/lost-found/${id}/return`).send({ returnedTo: 'X Y' })).status,
    ).toBe(403);

    const guest = await env.services.admin.guest.create({
      data: { tenantId: A.tenantId, firstName: 'Esi', lastName: 'Adjei' },
    });
    const early = await asA('post', `/lost-found/${id}/dispose`).send({ kind: 'DONATED' });
    expect(early.status).toBe(409);
    expect(early.body.meta.reason).toBe('RETENTION_NOT_ELAPSED');

    const back = await asA('post', `/lost-found/${id}/return`).send({
      guestId: guest.id,
      returnedTo: 'Esi Adjei (ID 123)',
    });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body).toMatchObject({
      status: 'RETURNED',
      guestId: guest.id,
      guestName: 'Esi Adjei',
    });
    const detail = await asA('get', `/lost-found/${id}`);
    expect(detail.body.journal.map((j: { action: string }) => j.action)).toEqual([
      'DECLARED',
      'RETURNED',
    ]);
    const byGuest = await asA('get', '/lost-found').query({
      propertyId: A.propertyId,
      guestId: guest.id,
    });
    expect(byGuest.body.items).toHaveLength(1);
    // The journal is append-only.
    await expect(
      env.services.admin.lostFoundEvent.deleteMany({ where: { itemId: id } }),
    ).rejects.toThrow();
  });

  it('after the retention delay the item can be destroyed or donated; it is flagged as due', async () => {
    const d = await asA('post', '/lost-found').send({
      propertyId: A.propertyId,
      description: 'Old scarf',
      foundAt: '2026-01-01T10:00:00Z',
    });
    expect(d.body.dueForDisposal).toBe(true);
    const list = await asA('get', '/lost-found').query({ propertyId: A.propertyId, due: 'true' });
    expect(list.body.items.map((i: { id: string }) => i.id)).toContain(d.body.id);
    expect(list.body.dueCount).toBeGreaterThanOrEqual(1);
    const done = await asA('post', `/lost-found/${d.body.id}/dispose`).send({ kind: 'DONATED' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: 'DISPOSED', disposalKind: 'DONATED' });
    expect(
      (await asA('post', `/lost-found/${d.body.id}/return`).send({ returnedTo: 'Zed Zed' })).status,
    ).toBe(409);
  });
});

describe('lost & found daily review', () => {
  it('marks the items past their retention delay once, notifies the managers, destroys nothing', async () => {
    const { runWithTenant } = await import('@hm/database');
    const { admin } = env.services;
    const mk = (tenant: TenantFixture, description: string, foundAt: string, dueAt: string) =>
      admin.lostFoundItem.create({
        data: {
          tenantId: tenant.tenantId,
          propertyId: tenant.propertyId,
          description,
          foundAt: new Date(foundAt),
          disposalDueAt: new Date(`${dueAt}T00:00:00Z`),
        },
      });
    const old = await mk(A, 'Veste oubliée', '2026-01-02T10:00:00Z', '2026-02-01');
    const fresh = await mk(A, 'Lunettes', '2026-11-10T10:00:00Z', '2027-12-01');
    const otherTenant = await mk(B, 'Sac', '2026-01-02T10:00:00Z', '2026-02-01');
    const at = new Date('2026-11-12T08:00:00Z');
    expect((await runLostFoundTick(env.services, at)).tenants).toBeGreaterThanOrEqual(1);

    const run = () => runWithTenant(A.tenantId, () => reviewLostFound(systemCtx(env.services, A.tenantId), at));
    const first = await run();
    expect(first.marked).toBeGreaterThanOrEqual(1);
    const events = await admin.lostFoundEvent.findMany({ where: { action: 'DUE_FOR_DISPOSAL' } });
    expect(events.map((e) => e.itemId)).toContain(old.id);
    expect(events.map((e) => e.itemId)).not.toContain(fresh.id);
    // another tenant is not touched by A's review
    expect(events.map((e) => e.itemId)).not.toContain(otherTenant.id);
    // no destructive action
    expect((await admin.lostFoundItem.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('FOUND');
    // the owner (manager) got a notice
    const notes = await admin.notification.findMany({ where: { tenantId: A.tenantId, type: 'lost_found.due' } });
    expect(notes.length).toBeGreaterThanOrEqual(1);
    // idempotent
    expect((await run()).marked).toBe(0);
    expect(await admin.lostFoundEvent.count({ where: { itemId: old.id, action: 'DUE_FOR_DISPOSAL' } })).toBe(1);
  });
});

// ───────────────────────────── isolation, permissions, plan, suspension ─────────────────────────────

describe('cross-tenant, permissions, feature and suspended mode', () => {
  it('tenant B never sees tenant A rows (404) nor A properties', async () => {
    const r = await asA('post', '/maintenance/requests').send({
      propertyId: A.propertyId,
      location: 'Pool',
      title: 'Pool pump',
    });
    expect(r.status).toBe(201);
    expect((await call('get', B, tokB, `/maintenance/requests/${r.body.id}`)).status).toBe(404);
    expect(
      (
        await call('post', B, tokB, `/maintenance/rooms/${S.rooms['101']}/out-of-service`).send({
          fromDate: '2026-12-01',
          toDate: '2026-12-03',
          title: 'xx',
        })
      ).status,
    ).toBe(404);
    expect(
      (await call('get', B, tokB, '/maintenance/requests').query({ propertyId: A.propertyId }))
        .status,
    ).toBe(404);
    const item = await asA('post', '/lost-found').send({
      propertyId: A.propertyId,
      description: 'Phone charger',
    });
    expect((await call('get', B, tokB, `/lost-found/${item.body.id}`)).status).toBe(404);
  });

  it('refuses a user without the permission', async () => {
    expect(
      (await as(tokReader, 'get', '/housekeeping/board').query({ propertyId: A.propertyId }))
        .status,
    ).toBe(403);
    expect(
      (await as(tokReader, 'get', '/maintenance/requests').query({ propertyId: A.propertyId }))
        .status,
    ).toBe(403);
    expect(
      (await as(tokReader, 'get', '/lost-found').query({ propertyId: A.propertyId })).status,
    ).toBe(403);
    // Housekeeping agents cannot generate plans, technicians cannot inspect.
    expect(
      (
        await as(tokAgent1, 'post', '/housekeeping/plan/generate').send({
          propertyId: A.propertyId,
          agentIds: [agent1],
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await as(tokTech, 'post', `/housekeeping/rooms/${S.rooms['101']}/inspect`).send({
          passed: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await as(tokTech, 'post', '/maintenance/requests').send({
          propertyId: A.propertyId,
          location: 'x',
          title: 'No create permission',
        })
      ).status,
    ).toBe(403);
  });

  it('housekeeping needs the feature in the plan', async () => {
    const res = await call('get', B, tokB, '/housekeeping/board').query({
      propertyId: B.propertyId,
    });
    expect(res.status).toBe(402);
    expect(res.body.code).toBe('FEATURE_NOT_IN_PLAN');
  });

  it('suspended subscription: reads work, writes are refused', async () => {
    const get = await call('get', SUSP, tokSusp, '/housekeeping/board').query({
      propertyId: SUSP.propertyId,
    });
    expect(get.status, JSON.stringify(get.body)).toBe(200);
    const post = await call('post', SUSP, tokSusp, '/maintenance/requests').send({
      propertyId: SUSP.propertyId,
      location: 'Lobby',
      title: 'Bulb',
    });
    expect(post.status).toBe(402);
    expect(post.body.code).toBe('SUBSCRIPTION_SUSPENDED');
  });
});

// ───────────────────────────── realtime relay ─────────────────────────────

describe('realtime relay to departments', () => {
  it('relays housekeeping and urgent maintenance events to the department rooms', async () => {
    const emitted: { dept: string; tenantId: string; type: string }[] = [];
    const emitter: RealtimeEmitter = {
      emitToTenant: () => undefined,
      emitToUser: () => undefined,
      emitToGuest: () => undefined,
      emitToProperty: () => undefined,
      emitToDepartment: (tenantId, dept, _e, data) =>
        void emitted.push({ tenantId, dept, type: (data as { type: string }).type }),
    };
    const queues = new QueueFactory(env.services.config.REDIS_URL, `hmops${Date.now()}`);
    try {
      for (let i = 0; i < 30; i++)
        if ((await relayOutbox(env.services, queues, { emitter, batch: 500 })).relayed === 0) break;
    } finally {
      await queues.close();
    }
    const of = (type: string) =>
      emitted.filter((e) => e.type === type && e.tenantId === A.tenantId).map((e) => e.dept);
    expect(of('housekeeping.room_status_changed')).toEqual(
      expect.arrayContaining(['HOUSEKEEPING', 'FRONT_DESK']),
    );
    expect(of('maintenance.urgent')).toEqual(expect.arrayContaining(['MAINTENANCE', 'FRONT_DESK']));
    expect(emitted.every((e) => e.tenantId !== B.tenantId)).toBe(true);
  });
});
