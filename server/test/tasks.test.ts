import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { closeReservationQueues, setReservationsClock } from '../src/modules/reservations/index.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;
let B: TenantFixture;
let SUSP: TenantFixture;
let tokB: string;
let tokSusp: string;
let tokManager: string; // tasks.* incl. assign
let tokAgent: string; // tasks.read + tasks.update_own
let tokAgent2: string;
let tokReader: string; // tasks.read only
let tokNone: string;
let agent: string;
let agent2: string;
let manager: string;
let hk: string; // housekeeping department
let rec: string; // reception department

const T = '/api/v1/t';
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (method: Method, f: TenantFixture, tok: string, path: string) =>
  request(app)[method](`${T}${path}`).set('Host', f.host).set('Authorization', `Bearer ${tok}`);
const tasks = (method: Method, path: string, tok = tokManager) =>
  call(method, A, tok, `/tasks${path}`);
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

const newTask = (extra: Record<string, unknown> = {}, tok = tokManager) =>
  tasks('post', '', tok).send({ propertyId: A.propertyId, title: 'Réparer le store', ...extra });

beforeAll(async () => {
  env = createTestEnv();
  ({ app } = createApp(env.services));
  const { admin, config } = env.services;
  A = await createTenantFixture(admin, { label: 'ta', features: ['lodging.core'] });
  B = await createTenantFixture(admin, { label: 'tb', features: ['lodging.core'] });
  SUSP = await createTenantFixture(admin, {
    label: 'ts',
    features: ['lodging.core'],
    subscription: 'SUSPENDED',
  });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  tokSusp = await mintToken(config, { sub: SUSP.userId, tid: SUSP.tenantId });
  const m = await staff(A, ['tasks.read', 'tasks.create', 'tasks.update', 'tasks.assign']);
  manager = m.id;
  tokManager = m.token;
  const a = await staff(A, ['tasks.read', 'tasks.update_own']);
  agent = a.id;
  tokAgent = a.token;
  const a2 = await staff(A, ['tasks.read', 'tasks.update_own']);
  agent2 = a2.id;
  tokAgent2 = a2.token;
  tokReader = (await staff(A, ['tasks.read'])).token;
  tokNone = (await staff(A, ['reservations.read'])).token;
  hk = (
    await admin.department.create({
      data: { tenantId: A.tenantId, propertyId: A.propertyId, code: 'HK', name: 'Ménage' },
    })
  ).id;
  rec = (
    await admin.department.create({
      data: { tenantId: A.tenantId, propertyId: A.propertyId, code: 'HEB', name: 'Réception' },
    })
  ).id;
  await admin.employee.create({
    data: {
      tenantId: A.tenantId,
      userId: agent,
      firstName: 'Kossi',
      lastName: 'Ayité',
      departmentId: hk,
    },
  });
  await admin.employee.create({
    data: {
      tenantId: A.tenantId,
      userId: agent2,
      firstName: 'Ama',
      lastName: 'Lawson',
      departmentId: rec,
    },
  });
});

afterAll(async () => {
  setReservationsClock(null);
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

describe('tasks (OP-43)', () => {
  it('creates and assigns a task to a person, who is notified', async () => {
    const t = ok(
      await newTask({
        assignedToId: agent,
        priority: 'HIGH',
        dueAt: '2027-03-20T10:00:00Z',
        description: 'Store de la chambre 12',
      }),
      201,
    ).body;
    expect(t.status).toBe('TODO');
    expect(t.priority).toBe('HIGH');
    expect(t.assignedToId).toBe(agent);
    const notif = await env.services.admin.notification.findMany({
      where: { tenantId: A.tenantId, userId: agent, type: 'tasks.assigned' },
    });
    expect(notif).toHaveLength(1);
    const events = await env.services.admin.outboxEvent.findMany({
      where: { tenantId: A.tenantId, type: 'tasks.assigned' },
    });
    expect(events.length).toBeGreaterThan(0);
  });

  it('lists « Mes tâches » for the assignee only', async () => {
    const mine = ok(await tasks('get', '', tokAgent).query({ scope: 'mine' })).body.items;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((x: { assignedToId: string }) => x.assignedToId === agent)).toBe(true);
    const other = ok(await tasks('get', '', tokAgent2).query({ scope: 'mine' })).body.items;
    expect(other).toHaveLength(0);
  });

  it('assigns a task to a department, claimed by a member of that department only', async () => {
    const t = ok(await newTask({ departmentId: hk, title: 'Linge à compter' }), 201).body;
    const dept = ok(await tasks('get', '', tokAgent).query({ scope: 'department' })).body.items;
    expect(dept.some((x: { id: string }) => x.id === t.id)).toBe(true);
    // A reception employee does not even see a housekeeping task.
    expect((await tasks('post', `/${t.id}/claim`, tokAgent2)).status).toBe(404);
    const claimed = ok(await tasks('post', `/${t.id}/claim`, tokAgent)).body;
    expect(claimed.assignedToId).toBe(agent);
    expect(claimed.status).toBe('IN_PROGRESS');
    expect((await tasks('post', `/${t.id}/claim`, tokAgent)).status).toBe(409);
  });

  it('lets the assignee move their own task with tasks.update_own, not somebody else’s', async () => {
    const t = ok(await newTask({ assignedToId: agent, title: 'Vérifier extincteurs' }), 201).body;
    ok(await tasks('post', `/${t.id}/status`, tokAgent).send({ status: 'IN_PROGRESS' }));
    const done = ok(await tasks('post', `/${t.id}/status`, tokAgent).send({ status: 'DONE' })).body;
    expect(done.status).toBe('DONE');
    expect(done.completedAt).toBeTruthy();
    // The creator is notified of the completion.
    const n = await env.services.admin.notification.findMany({
      where: { tenantId: A.tenantId, userId: manager, type: 'tasks.status_changed' },
    });
    expect(n.length).toBeGreaterThan(0);
    // Another employee does not see it; a reader sees it but cannot move it.
    expect(
      (await tasks('post', `/${t.id}/status`, tokAgent2).send({ status: 'TODO' })).status,
    ).toBe(404);
    expect(
      (await tasks('post', `/${t.id}/status`, tokReader).send({ status: 'TODO' })).status,
    ).toBe(403);
    // A finished task is re-opened by a manager only.
    expect((await tasks('post', `/${t.id}/status`, tokAgent).send({ status: 'TODO' })).status).toBe(
      403,
    );
    ok(await tasks('post', `/${t.id}/status`).send({ status: 'TODO' }));
  });

  it('refuses to cancel a task for an assignee and an unknown transition', async () => {
    const t = ok(await newTask({ assignedToId: agent, title: 'Peinture hall' }), 201).body;
    expect(
      (await tasks('post', `/${t.id}/status`, tokAgent).send({ status: 'CANCELLED' })).status,
    ).toBe(403);
    ok(await tasks('post', `/${t.id}/status`).send({ status: 'CANCELLED' }));
    expect((await tasks('post', `/${t.id}/status`).send({ status: 'DONE' })).status).toBe(409);
  });

  it('needs tasks.assign to assign somebody else, tasks.update to edit', async () => {
    const withoutAssign = await staff(A, ['tasks.read', 'tasks.create', 'tasks.update_own']);
    const r = await newTask({ assignedToId: agent2 }, withoutAssign.token);
    expect(r.status).toBe(403);
    // Self-assignment is allowed.
    ok(
      await newTask({ assignedToId: withoutAssign.id, title: 'Pour moi' }, withoutAssign.token),
      201,
    );
    const t = ok(await newTask({ title: 'À éditer' }), 201).body;
    expect((await tasks('patch', `/${t.id}`, tokAgent).send({ title: 'Piraté' })).status).toBe(403);
    const edited = ok(
      await tasks('patch', `/${t.id}`).send({ title: 'Édité', assignedToId: agent2 }),
    ).body;
    expect(edited.title).toBe('Édité');
    expect(edited.assignedToId).toBe(agent2);
  });

  it('comments a task and notifies the other party', async () => {
    const t = ok(await newTask({ assignedToId: agent, title: 'Commenter' }), 201).body;
    const c = ok(
      await tasks('post', `/${t.id}/comments`, tokAgent).send({ body: 'Pièce commandée' }),
      201,
    ).body;
    expect(c.body).toBe('Pièce commandée');
    const one = ok(await tasks('get', `/${t.id}`, tokManager)).body;
    expect(one.comments).toHaveLength(1);
    const n = await env.services.admin.notification.findMany({
      where: { tenantId: A.tenantId, userId: manager, type: 'tasks.commented' },
    });
    expect(n).toHaveLength(1);
    expect((await tasks('post', `/${t.id}/comments`, tokAgent).send({ body: '  ' })).status).toBe(
      422,
    );
  });

  it('filters by status, priority and overdue', async () => {
    setReservationsClock(() => new Date('2027-03-25T00:00:00Z'));
    try {
      const late = ok(
        await newTask({
          assignedToId: agent,
          title: 'En retard',
          dueAt: '2027-03-01T00:00:00Z',
          priority: 'URGENT',
        }),
        201,
      ).body;
      const overdue = ok(await tasks('get', '').query({ overdue: 'true' })).body.items;
      expect(overdue.some((x: { id: string }) => x.id === late.id)).toBe(true);
      const urgent = ok(await tasks('get', '').query({ priority: 'URGENT' })).body.items;
      expect(urgent.every((x: { priority: string }) => x.priority === 'URGENT')).toBe(true);
    } finally {
      setReservationsClock(null);
    }
  });

  it('is isolated per tenant and permission-checked', async () => {
    const t = ok(await newTask({ title: 'Secret' }), 201).body;
    expect((await call('get', B, tokB, `/tasks/${t.id}`)).status).toBe(404);
    expect(
      (await call('post', B, tokB, `/tasks/${t.id}/status`).send({ status: 'DONE' })).status,
    ).toBe(404);
    expect(
      (await call('post', B, tokB, `/tasks/${t.id}/comments`).send({ body: 'x' })).status,
    ).toBe(404);
    expect((await call('get', B, tokB, '/tasks')).body.items).toHaveLength(0);
    // Assigning to a user of another tenant is refused.
    const cross = await newTask({ assignedToId: B.userId });
    expect([404, 422]).toContain(cross.status);
    expect((await tasks('get', '', tokNone)).status).toBe(403);
    expect((await newTask({}, tokReader)).status).toBe(403);
  });

  it('reads but never writes on a suspended subscription', async () => {
    expect((await call('get', SUSP, tokSusp, '/tasks')).status).toBe(200);
    const w = await call('post', SUSP, tokSusp, '/tasks').send({
      propertyId: SUSP.propertyId,
      title: 'Nope',
    });
    expect(w.status).toBe(402);
    expect(JSON.stringify(w.body)).toContain('SUBSCRIPTION_SUSPENDED');
  });
});
