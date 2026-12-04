import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { closeReservationQueues } from '../src/modules/reservations/index.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';
import { seedLodging } from './helpers/lodging-seed.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;
let tokA: string;
let agentOff: string; // on leave on the business date
let agentOn: string; // on a shift
let agentFree: string; // no employee file
let tech: string;

const TODAY = '2026-11-12'; // business date of the fixtures
const call = (method: 'get' | 'post', path: string) =>
  request(app)
    [method](`/api/v1/t${path}`)
    .set('Host', A.host)
    .set('Authorization', `Bearer ${tokA}`);

async function staff(permissions: string[]) {
  const id = await addUser(env.services.admin, A.tenantId, permissions);
  await env.services.admin.userProperty.create({
    data: { tenantId: A.tenantId, userId: id, propertyId: A.propertyId },
  });
  return id;
}

beforeAll(async () => {
  env = createTestEnv();
  ({ app } = createApp(env.services));
  const { admin, config } = env.services;
  A = await createTenantFixture(admin, {
    label: 'hi',
    features: ['lodging.core', 'housekeeping', 'maintenance.preventive', 'hr.shifts'],
  });
  await seedLodging(admin, A.tenantId, A.propertyId);
  tokA = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  agentOff = await staff(['housekeeping.update', 'housekeeping.read']);
  agentOn = await staff(['housekeeping.update', 'housekeeping.read']);
  agentFree = await staff(['housekeeping.update', 'housekeeping.read']);
  tech = await staff(['maintenance.read', 'maintenance.update']);
  const dept = await admin.department.create({
    data: { tenantId: A.tenantId, propertyId: A.propertyId, code: 'HK', name: 'Ménage' },
  });
  const mk = (userId: string, firstName: string) =>
    admin.employee.create({
      data: { tenantId: A.tenantId, userId, firstName, lastName: 'T', departmentId: dept.id },
    });
  const off = await mk(agentOff, 'Off');
  const on = await mk(agentOn, 'On');
  await mk(tech, 'Tech');
  await admin.leaveType.create({
    data: { tenantId: A.tenantId, code: 'ANNUAL', nameI18n: { fr: 'Congé' }, paid: true },
  });
  await admin.leave.create({
    data: {
      tenantId: A.tenantId,
      employeeId: off.id,
      type: 'ANNUAL',
      fromDate: new Date(TODAY),
      toDate: new Date(TODAY),
      days: 1,
      status: 'APPROVED',
    },
  });
  await admin.staffSchedule.create({
    data: {
      tenantId: A.tenantId,
      employeeId: on.id,
      departmentId: dept.id,
      date: new Date(TODAY),
      startAt: new Date(`${TODAY}T06:00:00Z`),
      endAt: new Date(`${TODAY}T14:00:00Z`),
      status: 'PUBLISHED',
    },
  });
});

afterAll(async () => {
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

describe('HR presence in the operational pick lists', () => {
  it('flags housekeeping agents on leave or on a published shift, leaves others neutral', async () => {
    const r = await call('get', '/housekeeping/agents').query({ propertyId: A.propertyId });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const by = (id: string) => r.body.items.find((x: { id: string }) => x.id === id);
    expect(by(agentOff).onLeave).toBe(true);
    expect(by(agentOn)).toMatchObject({ onLeave: false, scheduled: true });
    expect(by(agentOn).shift).toEqual({ start: '06:00', end: '14:00' });
    expect(by(agentFree).onLeave).toBeUndefined();
  });

  it('refuses to generate a plan for an agent on leave (AGENT_ON_LEAVE)', async () => {
    const r = await call('post', '/housekeeping/plan/generate').send({
      propertyId: A.propertyId,
      agentIds: [agentOff, agentOn],
    });
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body)).toContain('AGENT_ON_LEAVE');
    const ok = await call('post', '/housekeeping/plan/generate').send({
      propertyId: A.propertyId,
      agentIds: [agentOn, agentFree],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('shows the technician presence too', async () => {
    const r = await call('get', '/maintenance/technicians').query({ propertyId: A.propertyId });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const t = r.body.items.find((x: { id: string }) => x.id === tech);
    expect(t).toMatchObject({ onLeave: false, scheduled: false });
  });
});
