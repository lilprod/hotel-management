import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { closeReservationQueues, setReservationsClock } from '../src/modules/reservations/index.js';
import { setHrStorage } from '../src/modules/hr/index.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;
let B: TenantFixture;
let NOFEAT: TenantFixture;
let NOCLOCK: TenantFixture;
let SUSP: TenantFixture;
let tokB: string;
let tokNoFeat: string;
let tokNoClock: string;
let tokSusp: string;
let tokA: string;
let tokAdmin: string; // hr.* incl. sensitive
let tokPlanner: string; // hr.read + hr.schedules.manage
let tokReader: string; // hr.read only
let tokEditor: string; // hr.timeclock.read + hr.timeclock.edit
let tokKiosk: string; // hr.timeclock.kiosk
let tokStaff1: string; // hr.self, linked to emp1
let tokStaff2: string; // hr.self, linked to emp2
let tokOther: string; // nothing HR
let reception: string;
let housekeeping: string;
let emp1: string;
let emp2: string;
let emp3: string;
let staff1: string;
let tmplMorning: string;
let tmplNight: string;

const T = '/api/v1/t';
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (method: Method, f: TenantFixture, tok: string, path: string) =>
  request(app)[method](`${T}${path}`).set('Host', f.host).set('Authorization', `Bearer ${tok}`);
const hr = (method: Method, path: string, tok = tokAdmin) => call(method, A, tok, `/hr${path}`);
const ok = <R extends { status: number; body: unknown }>(r: R, status = 200): R => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r;
};

const MON = '2027-03-15'; // Monday, Lomé = UTC
const day = (n: number) =>
  new Date(Date.parse(`${MON}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const clock = (iso: string) => setReservationsClock(() => new Date(iso));

const ALL_HR = [
  'hr.read',
  'hr.manage',
  'hr.schedules.manage',
  'hr.timeclock.read',
  'hr.leaves.manage',
  'hr.sensitive.read',
  'hr.self',
];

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
  const features = ['lodging.core', 'hr.shifts', 'hr.timeclock', 'spa'];
  A = await createTenantFixture(admin, { label: 'ha', features });
  B = await createTenantFixture(admin, { label: 'hb', features });
  NOFEAT = await createTenantFixture(admin, { label: 'hn', features: ['lodging.core'] });
  NOCLOCK = await createTenantFixture(admin, {
    label: 'hc',
    features: ['lodging.core', 'hr.shifts'],
  });
  SUSP = await createTenantFixture(admin, { label: 'hs', features, subscription: 'SUSPENDED' });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  tokNoFeat = await mintToken(config, { sub: NOFEAT.userId, tid: NOFEAT.tenantId });
  tokNoClock = await mintToken(config, { sub: NOCLOCK.userId, tid: NOCLOCK.tenantId });
  tokSusp = await mintToken(config, { sub: SUSP.userId, tid: SUSP.tenantId });
  tokA = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  tokAdmin = (await staff(A, ALL_HR)).token;
  tokPlanner = (await staff(A, ['hr.read', 'hr.schedules.manage'])).token;
  tokReader = (await staff(A, ['hr.read'])).token;
  tokEditor = (await staff(A, ['hr.timeclock.read', 'hr.timeclock.edit'])).token;
  tokKiosk = (await staff(A, ['hr.timeclock.kiosk'])).token;
  tokOther = (await staff(A, ['reservations.read'])).token;
  const s1 = await staff(A, ['hr.self']);
  const s2 = await staff(A, ['hr.self']);
  staff1 = s1.id;
  tokStaff1 = s1.token;
  tokStaff2 = s2.token;
  const mk = async (code: string, name: string) =>
    (
      await admin.department.create({
        data: { tenantId: A.tenantId, propertyId: A.propertyId, code, name },
      })
    ).id;
  reception = await mk('HEB', 'Réception');
  housekeeping = await mk('HK', 'Ménage');
  const mkEmp = async (firstName: string, lastName: string, extra: Record<string, unknown> = {}) =>
    ok(
      await hr('post', '/employees').send({
        firstName,
        lastName,
        departmentId: reception,
        ...extra,
      }),
      201,
    ).body.id as string;
  emp1 = await mkEmp('Kossi', 'Agbodjan', { userId: s1.id, matricule: 'R-001' });
  emp2 = await mkEmp('Afi', 'Mensah', {
    userId: (
      await admin.user.findFirstOrThrow({
        where: { email: { contains: 'extra' }, id: { not: s1.id } },
        orderBy: { createdAt: 'desc' },
      })
    ).id,
  });
  emp3 = await mkEmp('Yaovi', 'Dossou', { matricule: 'R-003' });
  tmplMorning = ok(
    await hr('post', '/shift-templates').send({
      departmentId: reception,
      name: 'Matin',
      startTime: '06:00',
      endTime: '14:00',
      breakMinutes: 30,
    }),
    201,
  ).body.id;
  tmplNight = ok(
    await hr('post', '/shift-templates').send({
      departmentId: reception,
      name: 'Nuit',
      startTime: '22:00',
      endTime: '06:00',
      breakMinutes: 0,
    }),
    201,
  ).body.id;
  setHrStorage(() => ({
    put: (i) => Promise.resolve({ key: `t/x/${i.key}`, size: 1 }),
    signedUrl: (k: string) => Promise.resolve(`https://files.test/${k}`),
    delete: () => Promise.resolve(),
  }));
});

afterAll(async () => {
  setReservationsClock(null);
  setHrStorage(null);
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

describe('employees (OP-40)', () => {
  it('hides and gates the sensitive block, encrypting the identity number', async () => {
    const created = ok(
      await hr('post', '/employees').send({
        firstName: 'Ama',
        lastName: 'Kpodar',
        departmentId: housekeeping,
        salaryAmount: 85_000,
        salaryCurrency: 'XOF',
        idNumber: 'TG-123456789',
      }),
      201,
    ).body;
    expect(created.sensitive.salaryAmount).toBe(85_000);
    expect(created.sensitive.idNumber).not.toBe('TG-123456789'); // masked
    const raw = await env.services.admin.employee.findUniqueOrThrow({ where: { id: created.id } });
    expect(raw.idNumberEnc).toBeTruthy();
    expect(raw.idNumberEnc).not.toContain('123456789');
    // A reader without hr.sensitive.read sees no sensitive block.
    const asReader = ok(await hr('get', `/employees/${created.id}`, tokReader)).body;
    expect(asReader.sensitive).toBeNull();
    // Writing sensitive fields without the permission is refused.
    const denied = await hr('patch', `/employees/${created.id}`, tokReader).send({
      salaryAmount: 1,
    });
    expect(denied.status).toBe(403);
    expect(
      (await hr('patch', `/employees/${created.id}`, tokAdmin).send({ position: 'Gouvernante' }))
        .status,
    ).toBe(200);
  });

  it('rejects floats for the salary and a duplicate staff number', async () => {
    const r = await hr('post', '/employees').send({
      firstName: 'X',
      lastName: 'Y',
      salaryAmount: 10.5,
    });
    expect(r.status).toBe(422);
    const dup = await hr('post', '/employees').send({
      firstName: 'X',
      lastName: 'Y',
      matricule: 'R-001',
    });
    expect(dup.status).toBe(409);
  });

  it('links one account to a single employee file', async () => {
    const r = await hr('post', '/employees').send({
      firstName: 'Dup',
      lastName: 'Link',
      userId: staff1,
    });
    expect(r.status).toBe(409);
  });

  it('deactivates logically and keeps the file readable', async () => {
    const e = ok(
      await hr('post', '/employees').send({ firstName: 'Old', lastName: 'Staff' }),
      201,
    ).body;
    ok(await hr('delete', `/employees/${e.id}`));
    const active = ok(await hr('get', '/employees').query({ active: 'true' })).body.items;
    expect(active.some((x: { id: string }) => x.id === e.id)).toBe(false);
    const one = ok(await hr('get', `/employees/${e.id}`)).body;
    expect(one.isActive).toBe(false);
    ok(await hr('post', `/employees/${e.id}/reactivate`));
  });

  it('stores documents through the storage seam, behind hr.sensitive.read', async () => {
    const up = await hr('post', `/employees/${emp1}/documents`)
      .field('kind', 'CONTRACT')
      .attach('file', Buffer.from('%PDF-1.4 contract'), {
        filename: 'contrat.pdf',
        contentType: 'application/pdf',
      });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const list = ok(await hr('get', `/employees/${emp1}/documents`)).body.items;
    expect(list).toHaveLength(1);
    expect((await hr('get', `/employees/${emp1}/documents`, tokReader)).status).toBe(403);
    const url = ok(await hr('get', `/employees/${emp1}/documents/${list[0].id}/url`)).body;
    expect(url.url).toContain('https://files.test/');
  });
});

describe('shift planning (OP-41)', () => {
  it('creates a shift from a template and exposes the weekly planning', async () => {
    const r = ok(
      await hr('post', '/schedule/shifts', tokPlanner).send({
        employeeId: emp1,
        date: MON,
        shiftTemplateId: tmplMorning,
      }),
      201,
    ).body;
    expect(r.shift.status).toBe('DRAFT');
    const week = ok(
      await hr('get', '/schedule', tokPlanner).query({
        departmentId: reception,
        from: MON,
        days: 7,
      }),
    ).body;
    expect(week.timezone).toBe('Africa/Lome');
    expect(week.shifts).toHaveLength(1);
    const line = week.employees.find((e: { id: string }) => e.id === emp1);
    expect(line.plannedMinutes).toBe(7.5 * 60);
  });

  it('refuses a double shift on the same day (409 SCHEDULE_CONFLICT)', async () => {
    const r = await hr('post', '/schedule/shifts', tokPlanner).send({
      employeeId: emp1,
      date: MON,
      startTime: '16:00',
      endTime: '22:00',
    });
    expect(r.status).toBe(409);
    expect(r.body.reason ?? r.body.meta?.reason).toBe('SCHEDULE_CONFLICT');
    expect(JSON.stringify(r.body)).toContain('DOUBLE_SHIFT');
  });

  it('enforces the configurable minimal rest unless acknowledged', async () => {
    ok(
      await hr('post', '/schedule/shifts', tokPlanner).send({
        employeeId: emp2,
        date: MON,
        shiftTemplateId: tmplNight,
      }),
      201,
    );
    // The night shift ends at 06:00 on Tuesday: a 08:00 start leaves only 2 hours of rest.
    const refused = await hr('post', '/schedule/shifts', tokPlanner).send({
      employeeId: emp2,
      date: day(1),
      startTime: '08:00',
      endTime: '16:00',
    });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('REST');
    const forced = await hr('post', '/schedule/shifts', tokPlanner).send({
      employeeId: emp2,
      date: day(1),
      startTime: '08:00',
      endTime: '16:00',
      acknowledgeRest: true,
    });
    expect(forced.status, JSON.stringify(forced.body)).toBe(201);
    // Lowering the minimal rest through the settings lets the same pair through.
    ok(await hr('delete', `/schedule/shifts/${forced.body.shift.id}`, tokPlanner));
    await env.services.admin.setting.create({
      data: {
        tenantId: A.tenantId,
        scope: 'PROPERTY',
        scopeId: A.propertyId,
        key: 'hr.min_rest_hours',
        value: 1,
      },
    });
    const relaxed = await hr('post', '/schedule/shifts', tokPlanner).send({
      employeeId: emp2,
      date: day(1),
      startTime: '08:00',
      endTime: '16:00',
    });
    expect(relaxed.status, JSON.stringify(relaxed.body)).toBe(201);
    ok(await hr('delete', `/schedule/shifts/${relaxed.body.shift.id}`, tokPlanner));
    await env.services.admin.setting.deleteMany({
      where: { tenantId: A.tenantId, key: 'hr.min_rest_hours' },
    });
  });

  it('copies a week, then publishes it and notifies the linked staff', async () => {
    const copied = ok(
      await hr('post', '/schedule/copy-week', tokPlanner).send({
        departmentId: reception,
        fromWeek: MON,
        toWeek: day(7),
      }),
    ).body;
    expect(copied.created ?? copied.copied).toBeGreaterThan(0);
    const pub = ok(
      await hr('post', '/schedule/publish', tokPlanner).send({
        departmentId: reception,
        from: MON,
        days: 7,
      }),
    ).body;
    expect(pub.published).toBeGreaterThanOrEqual(2);
    expect(pub.notified).toBeGreaterThanOrEqual(1);
    const notif = await env.services.admin.notification.findMany({
      where: { tenantId: A.tenantId, userId: staff1, type: 'hr.schedule_published' },
    });
    expect(notif).toHaveLength(1);
    const mine = ok(await hr('get', '/me/schedule', tokStaff1).query({ from: MON, days: 14 })).body;
    expect(JSON.stringify(mine)).toContain(MON);
    // A second employee does not see someone else's file through /me.
    expect((await hr('get', '/me/schedule', tokOther)).status).toBe(403);
  });

  it('blocks a shift during an approved leave and warns on a pending one', async () => {
    const leave = ok(
      await hr('post', '/leaves', tokStaff2).send({
        type: 'ANNUAL',
        fromDate: day(3),
        toDate: day(4),
      }),
      201,
    ).body;
    // Pending: warning only.
    const warn = ok(
      await hr('post', '/schedule/shifts', tokPlanner).send({
        employeeId: emp2,
        date: day(3),
        shiftTemplateId: tmplMorning,
      }),
      201,
    ).body;
    expect(JSON.stringify(warn.warnings)).toContain('LEAVE_PENDING');
    ok(await hr('delete', `/schedule/shifts/${warn.shift.id}`, tokPlanner));
    ok(await hr('post', `/leaves/${leave.id}/approve`).send({}));
    const blocked = await hr('post', '/schedule/shifts', tokPlanner).send({
      employeeId: emp2,
      date: day(4),
      shiftTemplateId: tmplMorning,
    });
    expect(blocked.status).toBe(409);
    expect(JSON.stringify(blocked.body)).toContain('LEAVE');
  });

  it('needs hr.schedules.manage to plan', async () => {
    const r = await hr('post', '/schedule/shifts', tokReader).send({
      employeeId: emp1,
      date: day(5),
      shiftTemplateId: tmplMorning,
    });
    expect(r.status).toBe(403);
  });
});

describe('timeclock (OP-42)', () => {
  it('clocks in late from the account, links the shift and computes in the property zone', async () => {
    clock(`${MON}T06:20:00Z`);
    const inn = ok(await hr('post', '/me/clock-in', tokStaff1).send({}), 201).body;
    expect(inn.lateMinutes).toBe(20);
    expect(inn.workDate).toBe(MON);
    expect(inn.scheduleId ?? inn.shift?.id).toBeTruthy();
    expect((await hr('post', '/me/clock-in', tokStaff1).send({})).status).toBe(409);
    clock(`${MON}T15:00:00Z`);
    const out = ok(await hr('post', '/me/clock-out', tokStaff1).send({})).body;
    // 06:20 -> 15:00 = 520 min, 30 min break deducted, planned 450: 40 min of overtime.
    expect(out.workedMinutes).toBe(490);
    expect(out.overtimeMinutes).toBe(40);
    expect((await hr('post', '/me/clock-out', tokStaff1).send({})).status).toBe(409);
  });

  it('computes the day in the establishment zone, whatever it is', async () => {
    const admin = env.services.admin;
    await admin.property.update({
      where: { id: A.propertyId },
      data: { timezone: 'Asia/Kolkata' },
    });
    try {
      // 23:30 UTC on Tuesday is already Wednesday in India.
      clock(`${day(1)}T23:30:00Z`);
      const inn = ok(await hr('post', '/me/clock-in', tokStaff2).send({}), 201).body;
      expect(inn.workDate).toBe(day(2));
      clock(`${day(2)}T05:00:00Z`);
      ok(await hr('post', '/me/clock-out', tokStaff2).send({}));
    } finally {
      await admin.property.update({
        where: { id: A.propertyId },
        data: { timezone: 'Africa/Lome' },
      });
    }
  });

  it('hashes the PIN and refuses weak ones', async () => {
    expect((await hr('put', `/employees/${emp3}/pin`).send({ pin: '1234' })).status).toBe(422);
    expect((await hr('put', `/employees/${emp3}/pin`).send({ pin: '1111' })).status).toBe(422);
    ok(await hr('put', `/employees/${emp3}/pin`).send({ pin: '4827' }));
    const row = await env.services.admin.employee.findUniqueOrThrow({ where: { id: emp3 } });
    expect(row.pinHash).toBeTruthy();
    expect(row.pinHash).not.toContain('4827');
    const one = ok(await hr('get', `/employees/${emp3}`)).body;
    expect(one.hasPin).toBe(true);
    expect(JSON.stringify(one)).not.toContain('pinHash');
  });

  it('punches on the tablet and locks the PIN after the configured failures', async () => {
    clock(`${day(7)}T06:00:00Z`);
    const roster = ok(await hr('get', '/kiosk/roster', tokKiosk)).body;
    expect(roster.items.some((x: { id: string }) => x.id === emp3)).toBe(true);
    const inn = ok(
      await hr('post', '/kiosk/punch', tokKiosk).send({ matricule: 'R-003', pin: '4827' }),
    ).body;
    expect(inn.action).toBe('IN');
    clock(`${day(7)}T14:00:00Z`);
    const out = ok(
      await hr('post', '/kiosk/punch', tokKiosk).send({ employeeId: emp3, pin: '4827' }),
    ).body;
    expect(out.action).toBe('OUT');
    // Five wrong PINs lock the employee, even for the right PIN afterwards.
    for (let i = 0; i < 4; i++) {
      const bad = await hr('post', '/kiosk/punch', tokKiosk).send({
        employeeId: emp3,
        pin: '0001',
      });
      expect(bad.status).toBe(403);
    }
    const locking = await hr('post', '/kiosk/punch', tokKiosk).send({
      employeeId: emp3,
      pin: '0001',
    });
    expect(locking.status).toBe(423);
    const stillLocked = await hr('post', '/kiosk/punch', tokKiosk).send({
      employeeId: emp3,
      pin: '4827',
    });
    expect(stillLocked.status).toBe(423);
    // Lock expires with time; a manager can also unlock.
    ok(await hr('post', `/employees/${emp3}/pin/unlock`));
    ok(await hr('post', '/kiosk/punch', tokKiosk).send({ employeeId: emp3, pin: '4827' }));
    clock(`${day(7)}T15:00:00Z`);
    ok(await hr('post', '/kiosk/punch', tokKiosk).send({ employeeId: emp3, pin: '4827' }));
  });

  it('answers the same way for an unknown employee, and needs the kiosk permission', async () => {
    const unknown = await hr('post', '/kiosk/punch', tokKiosk).send({
      matricule: 'NOPE',
      pin: '4827',
    });
    expect(unknown.status).toBe(403);
    expect(
      (await hr('post', '/kiosk/punch', tokReader).send({ matricule: 'R-003', pin: '4827' }))
        .status,
    ).toBe(403);
  });

  it('corrects an entry only with hr.timeclock.edit, with a reason, keeping the original', async () => {
    const entries = ok(
      await hr('get', '/timeclock/entries', tokEditor).query({ from: MON, to: MON }),
    ).body.items;
    const e = entries.find((x: { employeeId: string }) => x.employeeId === emp1);
    expect(e).toBeTruthy();
    const original = e.clockInAt;
    // Without the permission.
    const denied = await hr('patch', `/timeclock/entries/${e.id}`, tokPlanner).send({
      clockInAt: `${MON}T06:00:00Z`,
      reason: 'Badge oublié ce matin',
    });
    expect(denied.status).toBe(403);
    // Without a reason.
    const noReason = await hr('patch', `/timeclock/entries/${e.id}`, tokEditor).send({
      clockInAt: `${MON}T06:00:00Z`,
    });
    expect(noReason.status).toBe(422);
    clock(`${day(7)}T16:00:00Z`);
    const fixed = ok(
      await hr('patch', `/timeclock/entries/${e.id}`, tokEditor).send({
        clockInAt: `${MON}T06:00:00Z`,
        reason: 'Badge oublié ce matin',
      }),
    ).body;
    expect(fixed.lateMinutes).toBe(0);
    expect(fixed.correctedAt ?? fixed.corrected).toBeTruthy();
    const history = ok(await hr('get', `/timeclock/entries/${e.id}/history`, tokEditor)).body;
    expect(JSON.stringify(history)).toContain(original);
    expect(JSON.stringify(history)).toContain('Badge oublié');
    const audit = await env.services.admin.auditLog.findMany({
      where: { tenantId: A.tenantId, entityId: e.id },
    });
    expect(audit.length).toBeGreaterThan(0);
    // The original value is kept in the database too.
    const corr = await env.services.admin.timeEntryCorrection.findMany({
      where: { timeEntryId: e.id },
    });
    expect(corr).toHaveLength(1);
    expect(corr[0]!.beforeClockInAt.toISOString()).toBe(original);
    expect(corr[0]!.reason).toBe('Badge oublié ce matin');
  });

  it('does not allow deleting time entries (immutable)', async () => {
    const rows = await env.services.admin.$queryRaw<{ del: boolean; upd: boolean }[]>`
      SELECT has_table_privilege('hm_app', 'time_entries', 'DELETE') AS del,
             has_table_privilege('hm_app', 'time_entries', 'UPDATE') AS upd`;
    expect(rows[0]).toEqual({ del: false, upd: true });
  });

  it('builds the timesheet and its CSV export', async () => {
    const sheet = ok(
      await hr('get', '/timeclock/timesheet', tokEditor).query({ from: MON, to: day(6) }),
    ).body;
    const row = sheet.rows.find((r: { employeeId: string }) => r.employeeId === emp1);
    expect(row.plannedMinutes).toBeGreaterThan(0);
    expect(row.workedMinutes).toBeGreaterThan(0);
    const csv = await hr('get', '/timeclock/timesheet.csv', tokEditor).query({
      from: MON,
      to: day(6),
    });
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.split('\n')[0]).toContain('matricule');
    expect(csv.text).toContain('R-001');
  });

  it('aggregates staff performance for the dashboards', async () => {
    const perf = ok(
      await hr('get', '/performance', tokEditor).query({ from: MON, to: day(8) }),
    ).body;
    expect(JSON.stringify(perf)).toContain(emp1);
  });
});

describe('leaves (OP-45)', () => {
  it('requests, approves with a balance and refuses an overlapping request', async () => {
    const r1 = ok(
      await hr('post', '/leaves', tokStaff1).send({
        type: 'ANNUAL',
        fromDate: day(10),
        toDate: day(14),
      }),
      201,
    ).body;
    expect(r1.status).toBe('REQUESTED');
    expect(r1.days).toBe(4); // Sunday is not counted (hr.leave_excluded_weekdays)
    const overlap = await hr('post', '/leaves', tokStaff1).send({
      type: 'ANNUAL',
      fromDate: day(12),
      toDate: day(13),
    });
    expect(overlap.status).toBe(409);
    ok(await hr('post', `/leaves/${r1.id}/approve`));
    const bal = ok(await hr('get', '/leave-balances', tokStaff1).query({ year: 2027 })).body;
    const annual = JSON.stringify(bal);
    expect(annual).toContain('ANNUAL');
    expect((await hr('post', `/leaves/${r1.id}/approve`)).status).toBe(409);
  });

  it('refuses a request that exceeds the annual allowance, and approval by a plain employee', async () => {
    const big = ok(
      await hr('post', '/leaves', tokStaff2).send({
        type: 'ANNUAL',
        fromDate: '2027-06-01',
        toDate: '2027-08-30',
      }),
      201,
    ).body;
    const approved = await hr('post', `/leaves/${big.id}/approve`);
    expect(approved.status).toBe(409);
    expect((await hr('post', `/leaves/${big.id}/approve`, tokStaff2)).status).toBe(403);
    ok(await hr('post', `/leaves/${big.id}/reject`).send({ note: 'Trop long' }));
  });

  it('keeps leave types configurable', async () => {
    const t = ok(
      await hr('post', '/leave-types').send({
        code: 'FAMILY',
        name: { fr: 'Événement familial', en: 'Family event' },
        paid: true,
        annualDays: 5,
      }),
      201,
    ).body;
    expect(t.code).toBe('FAMILY');
    expect(
      (await hr('post', '/leave-types', tokReader).send({ code: 'X1', name: { fr: 'x' } })).status,
    ).toBe(403);
  });
});

describe('spa availability follows HR (OP-41/45)', () => {
  const SPA_DAY = day(8); // second week, published by the copy above
  it('derives the hours of an HR-mode therapist from the published shifts, MANUAL unchanged', async () => {
    const admin = env.services.admin;
    const spaDept = await admin.department.create({
      data: { tenantId: A.tenantId, propertyId: A.propertyId, code: 'SPA', name: 'Spa' },
    });
    const e = ok(
      await hr('post', '/employees').send({
        firstName: 'Akossiwa',
        lastName: 'Spa',
        departmentId: spaDept.id,
      }),
      201,
    ).body;
    const th = ok(
      await call('post', A, tokA, '/spa/therapists').send({
        propertyId: A.propertyId,
        employeeId: e.id,
        hoursSource: 'HR',
      }),
      201,
    ).body;
    expect(th.hoursSource).toBe('HR');
    ok(
      await hr('post', '/schedule/shifts', tokAdmin).send({
        employeeId: e.id,
        date: SPA_DAY,
        startTime: '10:00',
        endTime: '15:00',
      }),
      201,
    );
    const planning = ok(
      await call('get', A, tokA, '/spa/planning').query({
        propertyId: A.propertyId,
        date: SPA_DAY,
      }),
    ).body;
    // Draft shifts do not open the agenda.
    const before = planning.therapists.find((t: { id: string }) => t.id === th.id);
    expect(before.hours).toEqual([]);
    ok(
      await hr('post', '/schedule/publish').send({
        departmentId: spaDept.id,
        from: SPA_DAY,
        days: 1,
      }),
    );
    const after = ok(
      await call('get', A, tokA, '/spa/planning').query({
        propertyId: A.propertyId,
        date: SPA_DAY,
      }),
    ).body.therapists.find((t: { id: string }) => t.id === th.id);
    expect(after.hours).toEqual([{ startMin: 600, endMin: 900 }]);
    // An approved leave closes the day for the therapist.
    const refused = await hr('post', '/leaves').send({
      employeeId: e.id,
      type: 'SICK',
      fromDate: SPA_DAY,
      toDate: SPA_DAY,
      approve: true,
    });
    expect(refused.status).toBe(409);
    expect(refused.body.meta.reason).toBe('PLANNING_CONFLICT');
    const leave = ok(
      await hr('post', '/leaves').send({
        employeeId: e.id,
        type: 'SICK',
        fromDate: SPA_DAY,
        toDate: SPA_DAY,
        approve: true,
        removeShifts: true,
      }),
      201,
    ).body;
    expect(leave.status).toBe('APPROVED');
    const leaveDay = ok(
      await call('get', A, tokA, '/spa/planning').query({
        propertyId: A.propertyId,
        date: SPA_DAY,
      }),
    ).body;
    expect(JSON.stringify(leaveDay.unavailabilities)).toContain('LEAVE');
  });
});

describe('isolation, permissions, features and suspension', () => {
  it('never shows another tenant its employees or lets it act on them', async () => {
    const list = ok(await call('get', B, tokB, '/hr/employees')).body.items;
    expect(list).toHaveLength(0);
    expect((await call('get', B, tokB, `/hr/employees/${emp1}`)).status).toBe(404);
    expect(
      (await call('patch', B, tokB, `/hr/employees/${emp1}`).send({ position: 'x' })).status,
    ).toBe(404);
    expect(
      (
        await call('post', B, tokB, '/hr/schedule/shifts').send({
          employeeId: emp1,
          date: MON,
          startTime: '08:00',
          endTime: '16:00',
        })
      ).status,
    ).toBe(404);
    expect((await call('post', B, tokB, `/hr/leaves/${emp1}/approve`)).status).toBe(404);
    expect(
      (await call('get', B, tokB, '/hr/schedule').query({ departmentId: reception, from: MON }))
        .status,
    ).toBe(404);
  });

  it('refuses a user without the HR permissions', async () => {
    expect((await hr('get', '/employees', tokOther)).status).toBe(403);
    expect(
      (await hr('get', '/timeclock/timesheet', tokReader).query({ from: MON, to: MON })).status,
    ).toBe(403);
    expect(
      (await hr('post', '/employees', tokReader).send({ firstName: 'a', lastName: 'b' })).status,
    ).toBe(403);
  });

  it('needs the plan features (hr.shifts / hr.timeclock) but not for the employee file', async () => {
    expect((await call('get', NOFEAT, tokNoFeat, '/hr/shift-templates')).status).toBe(402);
    expect(
      (await call('get', NOFEAT, tokNoFeat, '/hr/timeclock/entries').query({ from: MON, to: MON }))
        .status,
    ).toBe(402);
    expect((await call('get', NOFEAT, tokNoFeat, '/hr/employees')).status).toBe(200);
    // Shifts without the timeclock option.
    expect((await call('get', NOCLOCK, tokNoClock, '/hr/shift-templates')).status).toBe(200);
    const tc = await call('get', NOCLOCK, tokNoClock, '/hr/timeclock/entries').query({
      from: MON,
      to: MON,
    });
    expect(tc.status).toBe(402);
    expect(JSON.stringify(tc.body)).toContain('hr.timeclock');
  });

  it('reads on a suspended subscription but refuses every write', async () => {
    expect((await call('get', SUSP, tokSusp, '/hr/employees')).status).toBe(200);
    const w = await call('post', SUSP, tokSusp, '/hr/employees').send({
      firstName: 'a',
      lastName: 'b',
    });
    expect(w.status).toBe(402);
    expect(JSON.stringify(w.body)).toContain('SUBSCRIPTION_SUSPENDED');
  });
});
