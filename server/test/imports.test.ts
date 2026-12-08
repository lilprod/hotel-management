/**
 * L21 — Import assistant (EX-20), end to end on the HTTP surface with the job handler run inline:
 * guests (validation, L9 duplicates never merged, consents only when explicit), dry run writes
 * nothing, external_ref idempotence, companies / room types / rooms / rates / stock items,
 * future reservations (availability, folio, deposit as a payment with reference, closed period),
 * batch resume, saved mapping models, XLSX, error report CSV, immutable history, retention, limits,
 * cross-tenant isolation, denied permission, missing plan feature.
 */
import { runWithTenant } from '@hm/database';
import { SYSTEM_ROLE_PERMISSIONS } from '@hm/shared';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { PermissionService } from '../src/core/permissions.js';
import { importRunJob } from '../src/modules/imports/jobs.js';
import { ENTITIES, type ImportEntity } from '../src/modules/imports/fields.js';
import { runPass, type Phase } from '../src/modules/imports/runner.js';
import { purgeExpired } from '../src/modules/imports/service.js';
import { toCsv, toXlsx } from '../src/modules/imports/templates.js';
import { overrideNotificationDeps } from '../src/modules/notifications/index.js';
import { closeReservationQueues, overrideGuestNotifier, systemCtx } from '../src/modules/reservations/index.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';
import { seedLodging, type LodgingSeed } from './helpers/lodging-seed.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;
let B: TenantFixture;
let N: TenantFixture; // plan without crm.core / inventory
let SA: LodgingSeed;
let tokA: string;
let tokB: string;
let tokN: string;
let tokReader: string; // imports.read only
let tokDesk: string; // front desk: no import permission
let tokManager: string; // Manager system role grants

const T = '/api/v1/t/imports';
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const api = (method: Method, path: string, tok = tokA, f: TenantFixture = A) =>
  request(app)[method](`${T}${path}`).set('Host', f.host).set('Authorization', `Bearer ${tok}`);

let seq = 0;
const uniq = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;

type Row = Record<string, string>;
const label = (entity: ImportEntity, key: string) =>
  ENTITIES[entity].fields.find((f) => f.key === key)!.fr;

/** CSV file with the French headers of the entity; `rows` are keyed by field key. */
function csv(entity: ImportEntity, rows: Row[], keys?: string[]): Buffer {
  const cols = keys ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return toCsv([cols.map((k) => label(entity, k)), ...rows.map((r) => cols.map((k) => r[k] ?? ''))]);
}

interface Wizard {
  id: string;
  job: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Runs the queued pass of a job inline (the BullMQ worker is not started in tests). */
async function drain(f: TenantFixture, jobId: string, phase: Phase, userId = f.userId) {
  await runWithTenant(f.tenantId, () =>
    importRunJob.handler(
      { tenantId: f.tenantId, jobId, userId, phase },
      {
        services: env.services,
        tenantId: f.tenantId,
        job: { attemptsMade: 0, opts: { attempts: 3 } } as never,
      },
    ),
  );
}

async function upload(
  entity: ImportEntity,
  body: Buffer,
  o: { name?: string; tok?: string; f?: TenantFixture; propertyId?: string } = {},
) {
  const f = o.f ?? A;
  const req = api('post', '/jobs', o.tok ?? tokA, f)
    .field('entity', entity)
    .attach('file', body, { filename: o.name ?? 'import.csv', contentType: 'text/csv' });
  const needsProperty = ENTITIES[entity].needsProperty;
  if (needsProperty || o.propertyId) req.field('propertyId', o.propertyId ?? f.propertyId);
  return req;
}

/** Upload → mapping → validation of every row (job READY). */
async function prepare(
  entity: ImportEntity,
  body: Buffer,
  o: { f?: TenantFixture; tok?: string; options?: Record<string, unknown>; name?: string; save?: string } = {},
): Promise<Wizard & { suggested: Record<string, string> }> {
  const f = o.f ?? A;
  const tok = o.tok ?? (f === A ? tokA : tokB);
  const up = await upload(entity, body, { f, tok, ...(o.name ? { name: o.name } : {}) });
  expect(up.status, JSON.stringify(up.body)).toBe(201);
  const id = up.body.job.id as string;
  const pv = await api('post', `/jobs/${id}/preview`, tok, f).send({
    mapping: up.body.suggestedMapping,
    ...(o.options ? { options: o.options } : {}),
    ...(o.save ? { saveTemplate: o.save } : {}),
  });
  expect(pv.status, JSON.stringify(pv.body)).toBe(200);
  expect(pv.body.status).toBe('VALIDATING');
  await drain(f, id, 'VALIDATE');
  const j = await api('get', `/jobs/${id}`, tok, f);
  expect(j.body.job.status, JSON.stringify(j.body)).toBe('READY');
  return { id, job: j.body.job, suggested: up.body.suggestedMapping };
}

async function runLive(entity: ImportEntity, body: Buffer, o: Parameters<typeof prepare>[2] = {}) {
  const f = o.f ?? A;
  const tok = o.tok ?? (f === A ? tokA : tokB);
  const w = await prepare(entity, body, o);
  const go = await api('post', `/jobs/${w.id}/run`, tok, f).send({ dryRun: false });
  expect(go.status, JSON.stringify([go.body, go.status === 409 ? await rowsOf(w.id, 'ALL', f, tok) : null])).toBe(200);
  expect(go.body.status).toBe('RUNNING');
  await drain(f, w.id, 'LIVE');
  const j = await api('get', `/jobs/${w.id}`, tok, f);
  expect(j.body.job.status, JSON.stringify(j.body)).toBe('COMPLETED');
  return { ...w, totals: j.body.job.totals as Record<string, number> };
}

async function rowsOf(id: string, status = 'ALL', f = A, tok = tokA) {
  const r = await api('get', `/jobs/${id}/rows?status=${status}&limit=200`, tok, f);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.items as {
    rowNumber: number;
    status: string;
    result: string | null;
    action: string | null;
    errors: { field: string | null; code: string; message: string }[];
    warnings: { field: string | null; code: string; message: string }[];
    duplicates: { id: string; label: string }[];
    entityId: string | null;
  }[];
}

const guestCount = (f = A) => env.services.admin.guest.count({ where: { tenantId: f.tenantId } });
const codes = (r: { errors: { code: string }[] }) => r.errors.map((e) => e.code);

beforeAll(async () => {
  overrideGuestNotifier(() => Promise.resolve([]));
  overrideNotificationDeps({
    storage: {
      put: (i) => Promise.resolve({ key: `t/x/${i.key}`, size: 12 }),
      signedUrl: (k) => Promise.resolve(`https://files.test/${k}`),
    },
  });
  env = createTestEnv();
  ({ app } = createApp(env.services));
  const { admin, config } = env.services;
  const all = ['lodging.core', 'billing.core', 'crm.core', 'inventory'];
  A = await createTenantFixture(admin, { label: 'ma', features: all, quotas: { users: 20, units: null } });
  B = await createTenantFixture(admin, { label: 'mb', features: all, quotas: { users: 5, units: null } });
  N = await createTenantFixture(admin, { label: 'mn', features: ['lodging.core', 'billing.core'] });
  SA = await seedLodging(admin, A.tenantId, A.propertyId);
  tokA = await mintToken(config, { sub: A.userId, tid: A.tenantId });
  tokB = await mintToken(config, { sub: B.userId, tid: B.tenantId });
  tokN = await mintToken(config, { sub: N.userId, tid: N.tenantId });
  const mk = async (perms: string[]) => {
    const id = await addUser(admin, A.tenantId, perms);
    await admin.userProperty.create({ data: { tenantId: A.tenantId, userId: id, propertyId: A.propertyId } });
    return mintToken(config, { sub: id, tid: A.tenantId });
  };
  tokReader = await mk(['imports.read']);
  tokDesk = await mk(['guests.read', 'guests.write', 'reservations.read', 'reservations.create', 'folio.read']);
  tokManager = await mk(['imports.*']);
});

afterAll(async () => {
  overrideGuestNotifier(null);
  overrideNotificationDeps({});
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

// ───────────────────────────── permissions ─────────────────────────────

describe('permissions', () => {
  it('Admin, Owner and Manager may import; the front desk may not', () => {
    const allows = (role: keyof typeof SYSTEM_ROLE_PERMISSIONS, p: string) =>
      PermissionService.allows(
        { permissions: [...SYSTEM_ROLE_PERMISSIONS[role]] },
        p,
      );
    for (const role of ['OWNER', 'ADMIN', 'MANAGER'] as const) {
      expect(allows(role, 'imports.run'), role).toBe(true);
      expect(allows(role, 'imports.read'), role).toBe(true);
    }
    expect(allows('FRONT_DESK', 'imports.run')).toBe(false);
    expect(allows('FRONT_DESK', 'imports.read')).toBe(false);
  });

  it('denies every import route to a user without imports permission (403)', async () => {
    const buf = csv('guests', [{ lastName: 'Agbodjan', firstName: 'Kofi' }]);
    const calls = [
      api('get', '/catalogue', tokDesk),
      api('get', '/jobs', tokDesk),
      api('get', '/runs', tokDesk),
      api('get', '/models', tokDesk),
      api('get', '/templates/guests?format=csv', tokDesk),
      upload('guests', buf, { tok: tokDesk }),
      api('post', `/jobs/${crypto.randomUUID()}/run`, tokDesk).send({ dryRun: true }),
      api('post', `/jobs/${crypto.randomUUID()}/preview`, tokDesk).send({ mapping: { lastName: 'Nom' } }),
    ];
    for (const res of await Promise.all(calls)) expect(res.status, res.text).toBe(403);
    expect(await guestCount()).toBe(0);
  });

  it('imports.read sees the history but cannot upload, run, resume, cancel or save models', async () => {
    expect((await api('get', '/catalogue', tokReader)).status).toBe(200);
    expect((await api('get', '/runs', tokReader)).status).toBe(200);
    expect((await upload('guests', csv('guests', [{ lastName: 'A', firstName: 'B' }]), { tok: tokReader })).status).toBe(403);
    const id = crypto.randomUUID();
    for (const p of ['run', 'resume', 'cancel'])
      expect((await api('post', `/jobs/${id}/${p}`, tokReader).send({ dryRun: false })).status, p).toBe(403);
    expect(
      (await api('put', '/models', tokReader).send({ entity: 'guests', name: 'x', mapping: { lastName: 'Nom' } })).status,
    ).toBe(403);
  });

  it('the Manager grants are enough to run an import', async () => {
    const r = await upload('guests', csv('guests', [{ lastName: 'Manager', firstName: 'Test' }]), { tok: tokManager });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });

  it('requires an authenticated staff token', async () => {
    expect((await request(app).get(`${T}/catalogue`).set('Host', A.host)).status).toBe(401);
  });
});

// ───────────────────────────── guests ─────────────────────────────

describe('guests: validation, simulation, idempotence', () => {
  const rows: Row[] = [
    { externalRef: 'G-001', lastName: 'Agbodjan', firstName: 'Kofi', birthDate: '14/03/1985', phone: '90 12 34 56', email: 'kofi.agbodjan@exemple.tg', nationality: 'TG' },
    { externalRef: 'G-002', lastName: 'Mensah', firstName: 'Ama', birthDate: '31/04/1990', phone: '91 22 33 44' }, // impossible date
    { externalRef: 'G-003', lastName: 'Adjovi', firstName: 'Yawo', phone: '12345' }, // bad phone
    { externalRef: 'G-004', lastName: '', firstName: 'Sans', phone: '92 11 22 33' }, // missing last name
    { externalRef: 'G-005', lastName: 'Lawson', firstName: 'Efua', email: 'efua@exemple.tg', phone: '+228 93 44 55 66' },
    { externalRef: 'G-006', lastName: 'Doublon', firstName: 'Fichier', email: 'efua@exemple.tg' }, // same e-mail as row 5
    { externalRef: 'G-001', lastName: 'Repete', firstName: 'Ref' }, // same external ref as row 1
  ];
  let jobId: string;

  it('validates every row: located, translated errors; the file is never written by the preview', async () => {
    const w = await prepare('guests', csv('guests', rows));
    jobId = w.id;
    expect(w.job.totals).toMatchObject({ total: 7, valid: 3, invalid: 4 });
    const all = await rowsOf(w.id);
    const byRow = new Map(all.map((r) => [r.rowNumber, r]));
    expect(byRow.get(2)!.status).toBe('VALID');
    expect(codes(byRow.get(3)!)).toContain('DATE_INVALID');
    expect(codes(byRow.get(4)!)).toContain('PHONE_INVALID');
    expect(codes(byRow.get(5)!)).toContain('REQUIRED');
    expect(byRow.get(6)!.status).toBe('VALID');
    // Same e-mail twice in the file: the second one is a duplicate of the first (never merged).
    expect(byRow.get(7)!.status === 'INVALID' || byRow.get(7)!.duplicates.length > 0 || byRow.get(7)!.warnings.length > 0).toBe(true);
    expect(codes(byRow.get(8)!)).toContain('DUPLICATE_REF_IN_FILE');
    const fr = await api('get', `/jobs/${w.id}/rows?status=INVALID&locale=fr`);
    expect(fr.body.items.some((r: { errors: { message: string }[] }) => r.errors.some((e) => /inexistante/.test(e.message)))).toBe(true);
    const en = await api('get', `/jobs/${w.id}/rows?status=INVALID&locale=en`);
    expect(en.body.items.some((r: { errors: { message: string }[] }) => r.errors.some((e) => /does not exist/.test(e.message)))).toBe(true);
    expect(await guestCount()).toBe(0);
    expect(await env.services.admin.importRef.count({ where: { tenantId: A.tenantId } })).toBe(0);
  });

  it('dry run: the report says what would happen and nothing is written', async () => {
    const before = await guestCount();
    const go = await api('post', `/jobs/${jobId}/run`).send({ dryRun: true });
    expect(go.status, JSON.stringify(go.body)).toBe(200);
    await drain(A, jobId, 'DRY_RUN');
    const j = await api('get', `/jobs/${jobId}`);
    expect(j.body.job.status).toBe('READY');
    expect(j.body.job.totals).toMatchObject({ wouldCreate: 2, wouldSkip: 1, invalid: 4, created: 0 });
    expect(await guestCount()).toBe(before);
    expect(await env.services.admin.importRef.count({ where: { tenantId: A.tenantId } })).toBe(0);
    expect(await env.services.admin.consent.count({ where: { tenantId: A.tenantId } })).toBe(0);
    const runs = await api('get', '/runs');
    expect(runs.body.items.find((r: { jobId: string }) => r.jobId === jobId)).toMatchObject({ mode: 'DRY_RUN', status: 'COMPLETED' });
  });

  it('real run: valid rows are created through the guest service, invalid ones reported, progress published', async () => {
    const go = await api('post', `/jobs/${jobId}/run`).send({ dryRun: false });
    expect(go.status, JSON.stringify(go.body)).toBe(200);
    await drain(A, jobId, 'LIVE');
    const j = await api('get', `/jobs/${jobId}`);
    expect(j.body.job.status).toBe('COMPLETED');
    expect(j.body.job.totals).toMatchObject({ created: 2, skipped: 1, invalid: 4, failed: 0 });
    expect(await guestCount()).toBe(2);
    const kofi = await env.services.admin.guest.findFirstOrThrow({ where: { tenantId: A.tenantId, lastName: 'Agbodjan' } });
    expect(kofi.phone).toBe('+22890123456');
    expect(kofi.birthDate?.toISOString().slice(0, 10)).toBe('1985-03-14');
    expect(kofi.createdBy).toBe(A.userId);
    // The external keys are recorded.
    expect(await env.services.admin.importRef.count({ where: { tenantId: A.tenantId, entity: 'guests' } })).toBe(2);
    // Audited with the importing user.
    const audit = await env.services.admin.auditLog.findFirst({ where: { tenantId: A.tenantId, action: 'imports.run.live' } });
    expect(audit?.userId).toBe(A.userId);
    // Real-time progress for the importing user.
    const ev = await env.services.admin.outboxEvent.findMany({ where: { tenantId: A.tenantId, type: 'imports.progress' } });
    expect(ev.length).toBeGreaterThan(1);
    expect(ev.every((e) => (e.payload as { userId: string }).userId === A.userId)).toBe(true);
    expect(ev.some((e) => (e.payload as { status: string }).status === 'RUNNING')).toBe(true);
  });

  it('no consent is recorded unless a consent column says so', async () => {
    expect(await env.services.admin.consent.count({ where: { tenantId: A.tenantId } })).toBe(0);
    const g: Row[] = [
      { lastName: 'Consent', firstName: 'Oui', consentMarketing: 'oui' },
      { lastName: 'Consent', firstName: 'Non', consentMarketing: 'non' },
      { lastName: 'Consent', firstName: 'Vide' },
    ];
    const r = await runLive('guests', csv('guests', g, ['lastName', 'firstName', 'consentMarketing']));
    expect(r.totals.created).toBe(3);
    const consents = await env.services.admin.consent.findMany({ where: { tenantId: A.tenantId }, include: { guest: true } });
    const by = Object.fromEntries(consents.map((c) => [c.guest.firstName, c]));
    expect(by.Oui).toMatchObject({ purpose: 'MARKETING', granted: true });
    expect(by.Oui!.source).toMatch(/^import:/);
    expect(by.Non).toMatchObject({ granted: false });
    expect(by.Vide).toBeUndefined();
  });

  it('the error file keeps the original columns, adds line and reasons, and can be corrected and re-imported', async () => {
    const res = await api('get', `/jobs/${jobId}/errors.csv?locale=fr`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="erreurs-import-guests-/);
    const text = res.text.replace(/^\uFEFF/, '');
    const lines = text.trim().split(/\r?\n/);
    expect(lines[0]).toContain('_ligne');
    expect(lines[0]).toContain('_erreurs');
    expect(lines).toHaveLength(1 + 4);
    expect(text).toContain('Mensah');
    expect(text).toMatch(/inexistante/);
    // Correct the first error row and re-import the very file we downloaded.
    const fixed = text.replace('31/04/1990', '30/04/1990');
    const w = await runLive('guests', Buffer.from(fixed, 'utf8'));
    expect(w.totals.created).toBeGreaterThanOrEqual(1);
    expect(await env.services.admin.guest.count({ where: { tenantId: A.tenantId, lastName: 'Mensah' } })).toBe(1);
  });

  it('is idempotent with external_ref: a second import updates or skips, never duplicates', async () => {
    const before = await guestCount();
    const same = await runLive('guests', csv('guests', [rows[0]!]));
    expect(await guestCount()).toBe(before);
    expect(same.totals).toMatchObject({ created: 0, failed: 0 });
    expect((same.totals.skipped ?? 0) + (same.totals.updated ?? 0)).toBe(1);

    const changed = await runLive('guests', csv('guests', [{ ...rows[0]!, profession: 'Ingénieur' }]));
    expect(await guestCount()).toBe(before);
    expect(changed.totals.updated).toBe(1);
    const kofi = await env.services.admin.guest.findFirstOrThrow({ where: { tenantId: A.tenantId, lastName: 'Agbodjan' } });
    expect(kofi.profession).toBe('Ingénieur');
  });
});

describe('guests: duplicates (L9) are proposed, never merged automatically', () => {
  it('an existing guest with the same e-mail or phone is reported and skipped by default', async () => {
    const existing = await env.services.admin.guest.create({
      data: { tenantId: A.tenantId, firstName: 'Selom', lastName: 'Existant', email: 'selom@exemple.tg', phone: '+22899001122' },
    });
    const before = await guestCount();
    const w = await prepare(
      'guests',
      csv('guests', [
        { lastName: 'Existant', firstName: 'Selom', email: 'selom@exemple.tg' },
        { lastName: 'Autre', firstName: 'Nom', phone: '99 00 11 22' },
        { lastName: 'Nouveau', firstName: 'Client', phone: '98 00 11 22' },
      ]),
    );
    const r = await rowsOf(w.id);
    expect(r[0]!.duplicates.map((d) => d.id)).toContain(existing.id);
    expect(r[0]!.warnings.map((x) => x.code)).toContain('DUPLICATE_SKIPPED');
    expect(r[1]!.duplicates.map((d) => d.id)).toContain(existing.id);
    expect(r[2]!.duplicates).toHaveLength(0);
    const go = await api('post', `/jobs/${w.id}/run`).send({ dryRun: false });
    expect(go.status).toBe(200);
    await drain(A, w.id, 'LIVE');
    expect(await guestCount()).toBe(before + 1);
    // No merge happened.
    const g = await env.services.admin.guest.findUniqueOrThrow({ where: { id: existing.id } });
    expect(g.mergedIntoId).toBeNull();
    expect(g.deletedAt).toBeNull();
  });

  it('the duplicates option "CREATE" imports the row anyway (explicit choice)', async () => {
    const before = await guestCount();
    const r = await runLive('guests', csv('guests', [{ lastName: 'Existant', firstName: 'Selom', email: 'selom@exemple.tg' }]), {
      options: { duplicates: 'CREATE' },
    });
    expect(r.totals.created).toBe(1);
    expect(await guestCount()).toBe(before + 1);
  });
});

// ───────────────────────────── other types ─────────────────────────────

describe('companies, room types, rooms, rates, stock items', () => {
  it('imports companies (credit limit in whole XOF)', async () => {
    const r = await runLive(
      'companies',
      csv('companies', [
        { externalRef: 'C-1', name: 'Togo Négoce SARL', taxId: '1000123456', creditLimit: '2 000 000', paymentTermsDays: '30' },
        { externalRef: 'C-2', name: 'Lomé Services', creditLimit: '1500,50' },
      ]),
    );
    expect(r.totals).toMatchObject({ created: 1, invalid: 1 });
    const c = await env.services.admin.company.findFirstOrThrow({ where: { tenantId: A.tenantId, name: 'Togo Négoce SARL' } });
    expect(Number(c.creditLimit)).toBe(2_000_000);
    expect(codes((await rowsOf(r.id, 'INVALID'))[0]!)).toContain('AMOUNT_DECIMAL');
  });

  it('imports room types then rooms (floor, status, features) in the chosen property', async () => {
    const t = await runLive(
      'room_types',
      csv('room_types', [
        { code: 'DBL', name: 'Chambre double confort', maxAdults: '2', maxChildren: '1', baseOccupancy: '2', amenities: 'Climatisation|Wi-Fi' },
        { code: 'BAD', name: 'Sans capacité', maxAdults: 'deux' },
      ]),
    );
    expect(t.totals).toMatchObject({ created: 1, invalid: 1 });
    const dbl = await env.services.admin.roomType.findFirstOrThrow({ where: { tenantId: A.tenantId, code: 'DBL' } });
    expect(dbl.propertyId).toBe(A.propertyId);

    const r = await runLive(
      'rooms',
      csv('rooms', [
        { number: '401', roomType: 'DBL', floor: '4', status: 'actif', features: 'Balcon|Vue mer' },
        { number: '402', roomType: 'DBL', floor: '4', status: 'inactif' },
        { number: '403', roomType: 'XXX', floor: '4' },
      ]),
    );
    expect(r.totals).toMatchObject({ created: 2, invalid: 1 });
    const room = await env.services.admin.room.findFirstOrThrow({ where: { tenantId: A.tenantId, number: '401' } });
    expect(room.floor).toBe('4');
    expect(codes((await rowsOf(r.id, 'INVALID'))[0]!)).toContain('ROOM_TYPE_UNKNOWN');
  });

  it('imports rates per period and type in integer XOF and refuses decimals', async () => {
    const r = await runLive(
      'rates',
      csv('rates', [
        { planCode: 'CORP', planName: 'Tarif entreprise', roomType: 'STD', season: 'Haute saison', dateFrom: '01/12/2026', dateTo: '31/01/2027', price: '45 000', extraAdult: '10000' },
        { planCode: 'CORP', roomType: 'DLX', season: 'Haute saison', dateFrom: '01/12/2026', dateTo: '31/01/2027', price: '65000' },
        { planCode: 'CORP', roomType: 'SGL', season: 'Haute saison', dateFrom: '01/12/2026', dateTo: '31/01/2027', price: '19999,99' },
      ]),
    );
    expect(r.totals).toMatchObject({ created: 2, invalid: 1 });
    expect(codes((await rowsOf(r.id, 'INVALID'))[0]!)).toContain('AMOUNT_DECIMAL');
    const plan = await env.services.admin.ratePlan.findFirstOrThrow({ where: { tenantId: A.tenantId, code: 'CORP' } });
    const rates = await env.services.admin.rate.findMany({ where: { tenantId: A.tenantId, ratePlanId: plan.id }, orderBy: { price: 'asc' } });
    expect(rates.map((x) => Number(x.price))).toEqual([45_000, 65_000]);
  });

  it('imports stock items; the initial stock is an inventory movement, never a direct write', async () => {
    const wh = await env.services.admin.warehouse.create({
      data: { tenantId: A.tenantId, propertyId: A.propertyId, name: 'Économat' },
    });
    const r = await runLive(
      'items',
      csv('items', [
        { sku: 'RIZ-25', name: 'Riz parfumé 25 kg', unit: 'sac', category: 'Épicerie', unitCost: '18000', initialQty: '12', warehouse: 'Économat' },
        { sku: 'EAU-1', name: 'Eau minérale 1,5 L', unit: 'bouteille', initialQty: '24,5' },
      ]),
    );
    expect(r.totals.created).toBe(2);
    const item = await env.services.admin.inventoryItem.findFirstOrThrow({ where: { tenantId: A.tenantId, sku: 'RIZ-25' } });
    const moves = await env.services.admin.stockMovement.findMany({ where: { tenantId: A.tenantId, itemId: item.id } });
    expect(moves).toHaveLength(1);
    expect(moves[0]!.type).toBe('IN');
    expect(Number(moves[0]!.qty)).toBe(12);
    expect(moves[0]!.warehouseId).toBe(wh.id);
    // The stock movement ledger stays append-only.
    await expect(env.services.admin.stockMovement.update({ where: { id: moves[0]!.id }, data: { qty: 99 } })).rejects.toThrow();
    // Re-import: the existing item does not get its stock written again.
    const again = await runLive('items', csv('items', [{ sku: 'RIZ-25', name: 'Riz parfumé 25 kg', unit: 'sac', initialQty: '50' }]));
    expect(again.totals.created).toBe(0);
    expect(await env.services.admin.stockMovement.count({ where: { tenantId: A.tenantId, itemId: item.id } })).toBe(1);
  });
});

// ───────────────────────────── reservations ─────────────────────────────

describe('future reservations', () => {
  const res = (n: string, o: Row = {}): Row => ({
    externalRef: `RES-${n}`,
    guestLastName: `Client${n}`,
    guestFirstName: 'Test',
    guestPhone: '90 00 00 0' + (Number(n) % 10),
    arrival: `${String(2 * Number(n)).padStart(2, '0')}/02/2027`,
    departure: `${String(2 * Number(n) + 1).padStart(2, '0')}/02/2027`,
    roomType: 'STD',
    ratePlan: 'BAR',
    adults: '2',
    ...o,
  });

  it('creates CONFIRMED reservations with their folio, an optional room, and the deposit as a payment', async () => {
    const r = await runLive(
      'reservations',
      csv('reservations', [
        res('1', { room: '101', arrival: '15/01/2027', departure: '18/01/2027', depositAmount: '50 000', depositMethod: 'MIXX', depositReference: `MX-${uniq()}` }),
        res('2', { arrival: '15/01/2027', departure: '18/01/2027' }),
      ]),
    );
    expect(r.totals).toMatchObject({ created: 2, failed: 0, invalid: 0 });
    const rv = await env.services.admin.reservation.findFirstOrThrow({
      where: { tenantId: A.tenantId, bookerGuest: { lastName: 'Client1' } },
      include: { reservationRooms: true },
    });
    expect(rv.status).toBe('CONFIRMED');
    expect(rv.arrival.toISOString().slice(0, 10)).toBe('2027-01-15');
    expect(rv.departure.toISOString().slice(0, 10)).toBe('2027-01-18');
    expect(rv.reservationRooms[0]!.roomId).toBe(SA.rooms['101']);
    const folio = await env.services.admin.folio.findFirstOrThrow({ where: { tenantId: A.tenantId, reservationId: rv.id } });
    const pays = await env.services.admin.folioPayment.findMany({ where: { tenantId: A.tenantId, folioId: folio.id } });
    expect(pays).toHaveLength(1);
    expect(Number(pays[0]!.amount)).toBe(50_000);
    expect(pays[0]!.method).toBe('MIXX');
    expect(pays[0]!.reference).toMatch(/^MX-/);
    expect(pays[0]!.isDeposit).toBe(true);
    const rv2 = await env.services.admin.reservation.findFirstOrThrow({
      where: { tenantId: A.tenantId, bookerGuest: { lastName: 'Client2' } },
      include: { reservationRooms: true },
    });
    expect(rv2.reservationRooms[0]!.roomId).toBeNull();
  });

  it('refuses a room that is already taken on the dates (availability), and a past reservation', async () => {
    const w = await prepare(
      'reservations',
      csv('reservations', [
        res('3', { room: '101', arrival: '16/01/2027', departure: '17/01/2027' }), // 101 is held by RES-1
        res('4', { arrival: '01/01/2026', departure: '03/01/2026' }), // past
        res('5', { arrival: '15/01/2027', departure: '15/01/2027' }), // departure not after arrival
        res('6', { room: '102' }),
      ]),
    );
    const rows = await rowsOf(w.id);
    expect(codes(rows[0]!)).toContain('ROOM_UNAVAILABLE');
    expect(codes(rows[1]!)).toContain('RESERVATION_PAST');
    expect(codes(rows[2]!)).toContain('DEPARTURE_BEFORE_ARRIVAL');
    expect(rows[3]!.status).toBe('VALID');
    const before = await env.services.admin.reservation.count({ where: { tenantId: A.tenantId } });
    await api('post', `/jobs/${w.id}/run`).send({ dryRun: false });
    await drain(A, w.id, 'LIVE');
    expect(await env.services.admin.reservation.count({ where: { tenantId: A.tenantId } })).toBe(before + 1);
  });

  it('refuses two rows of the same file on the same room and dates', async () => {
    const w = await prepare(
      'reservations',
      csv('reservations', [
        res('7', { room: '103', arrival: '10/03/2027', departure: '12/03/2027' }),
        res('8', { room: '103', arrival: '11/03/2027', departure: '13/03/2027' }),
      ]),
    );
    const rows = await rowsOf(w.id);
    expect(rows[0]!.status).toBe('VALID');
    expect(codes(rows[1]!)).toContain('ROOM_CONFLICT_IN_FILE');
  });

  it('is idempotent with external_ref: re-importing a reservation does not create another one', async () => {
    const before = await env.services.admin.reservation.count({ where: { tenantId: A.tenantId } });
    const again = await runLive('reservations', csv('reservations', [res('2', { arrival: '15/01/2027', departure: '18/01/2027' })]));
    expect(await env.services.admin.reservation.count({ where: { tenantId: A.tenantId } })).toBe(before);
    expect(again.totals.created).toBe(0);
  });

  it('a deposit reference already recorded cannot be imported twice', async () => {
    const ref = `MX-${uniq()}`;
    await runLive('reservations', csv('reservations', [res('9', { depositAmount: '10000', depositMethod: 'MIXX', depositReference: ref })]));
    const w = await prepare('reservations', csv('reservations', [res('10', { depositAmount: '10000', depositMethod: 'MIXX', depositReference: ref })]));
    expect(codes((await rowsOf(w.id))[0]!)).toContain('DEPOSIT_REFERENCE_USED');
  });

  it('a deposit needs a method and a reference (mobile money)', async () => {
    const w = await prepare('reservations', csv('reservations', [res('11', { depositAmount: '10000', depositMethod: 'MIXX' })]));
    expect(codes((await rowsOf(w.id))[0]!)).toContain('REQUIRED');
  });

  it('a closed accounting period blocks the deposits dated within it (L22)', async () => {
    const { admin } = env.services;
    const business = (await admin.property.findUniqueOrThrow({ where: { id: A.propertyId } })).businessDate;
    expect(business.toISOString().slice(0, 7)).toBe('2026-11');
    // October 2026 is closed (the closing history is append-only: it stays closed).
    await admin.periodClosing.create({
      data: {
        tenantId: A.tenantId,
        propertyId: A.propertyId,
        periodStart: new Date('2026-10-01'),
        periodEnd: new Date('2026-10-31'),
        action: 'CLOSE',
        revision: 1,
      },
    });
    const w = await prepare(
      'reservations',
      csv('reservations', [
        res('12', { depositAmount: '20000', depositMethod: 'MIXX', depositReference: `MX-${uniq()}`, depositDate: '15/10/2026' }),
        res('13'), // no deposit: the reservation itself is not blocked
      ]),
    );
    const rows = await rowsOf(w.id);
    expect(codes(rows[0]!)).toContain('PERIOD_CLOSED');
    expect(rows[1]!.status).toBe('VALID');
  });
});

// ───────────────────────────── engine ─────────────────────────────

describe('batches and resume', () => {
  it('a crashed run resumes where it stopped: finished rows are not replayed', async () => {
    const surnames = ['Amegah', 'Bodjona', 'Czerny', 'Dovi', 'Egbeto', 'Fiatsi', 'Gnassingbe'];
    const people = surnames.map((lastName, i) => ({ externalRef: `B-${i + 1}`, lastName, firstName: `Prenom${i}` }));
    const w = await prepare('guests', csv('guests', people), { options: { batchSize: 3 } });
    expect(w.job.batchSize).toBe(3);
    await api('post', `/jobs/${w.id}/run`).send({ dryRun: false });
    const before = await guestCount();

    // The worker dies after the first batch (3 rows written).
    await runWithTenant(A.tenantId, () =>
      runPass(env.services, { tenantId: A.tenantId, jobId: w.id, userId: A.userId, phase: 'LIVE', stopAfterBatches: 1 }),
    );
    expect(await guestCount()).toBe(before + 3);
    let j = await api('get', `/jobs/${w.id}`);
    expect(j.body.job.status).toBe('RUNNING');
    expect(j.body.job.cursorRow).toBe(4);
    expect(j.body.job.totals).toMatchObject({ created: 3, valid: 4 });

    // Still running (recent activity): resume refused; once the failure is recorded it is allowed.
    expect((await api('post', `/jobs/${w.id}/resume`)).status).toBe(409);
    await env.services.admin.importJob.update({ where: { id: w.id }, data: { error: 'worker lost' } });
    const resume = await api('post', `/jobs/${w.id}/resume`);
    expect(resume.status, JSON.stringify(resume.body)).toBe(200);
    await drain(A, w.id, 'LIVE');
    j = await api('get', `/jobs/${w.id}`);
    expect(j.body.job.status).toBe('COMPLETED');
    expect(j.body.job.totals).toMatchObject({ created: 7, failed: 0 });
    expect(await guestCount()).toBe(before + 7);
    const lastNames = await env.services.admin.guest.findMany({ where: { tenantId: A.tenantId, lastName: { in: surnames } } });
    expect(new Set(lastNames.map((g) => g.lastName)).size).toBe(7);
    // One completed history line (the stopped pass was not completed).
    const runs = await env.services.admin.importRun.findMany({ where: { jobId: w.id, mode: 'LIVE' } });
    expect(runs.map((r) => r.status)).toEqual(['COMPLETED']);
  });

  it('a replayed pass (queue retry) never writes a row twice', async () => {
    const w = await prepare('guests', csv('guests', [{ externalRef: 'R-1', lastName: 'Hounkpati', firstName: 'Un' }, { externalRef: 'R-2', lastName: 'Ikpo', firstName: 'Deux' }]));
    await api('post', `/jobs/${w.id}/run`).send({ dryRun: false });
    const before = await guestCount();
    await drain(A, w.id, 'LIVE');
    await runWithTenant(A.tenantId, () => runPass(env.services, { tenantId: A.tenantId, jobId: w.id, userId: A.userId, phase: 'LIVE' }));
    expect(await guestCount()).toBe(before + 2);
  });

  it('a state change is atomic: a second run on a running job is refused', async () => {
    const w = await prepare('guests', csv('guests', [{ lastName: 'Atomique', firstName: 'Un' }]));
    const [a, b] = await Promise.all([
      api('post', `/jobs/${w.id}/run`).send({ dryRun: false }),
      api('post', `/jobs/${w.id}/run`).send({ dryRun: false }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it('refuses to run a job that was not validated, or with no valid row', async () => {
    const up = await upload('guests', csv('guests', [{ lastName: 'Zero', firstName: 'Un', birthDate: '99/99/9999' }]));
    const id = up.body.job.id as string;
    expect((await api('post', `/jobs/${id}/run`).send({ dryRun: false })).status).toBe(409);
    await api('post', `/jobs/${id}/preview`).send({ mapping: up.body.suggestedMapping });
    await drain(A, id, 'VALIDATE');
    const r = await api('post', `/jobs/${id}/run`).send({ dryRun: false });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toMatch(/NO_VALID_ROWS/);
  });

  it('a file flagged by the antivirus is never imported', async () => {
    const w = await prepare('guests', csv('guests', [{ lastName: 'Infecte', firstName: 'Un' }]));
    const job = await env.services.admin.importJob.findUniqueOrThrow({ where: { id: w.id } });
    await env.services.admin.file.update({ where: { id: job.fileId! }, data: { scanStatus: 'INFECTED' } });
    const r = await api('post', `/jobs/${w.id}/run`).send({ dryRun: false });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toMatch(/FILE_INFECTED/);
  });

  it('a running real import stops on request at the end of its batch; written rows are kept', async () => {
    const surnames = ['Kodjo', 'Lawson', 'Mensah', 'Nyaku', 'Olympio', 'Pedro', 'Quashie'];
    const people = surnames.map((lastName, i) => ({ externalRef: `S-${i + 1}`, lastName, firstName: `Arret${i}` }));
    const w = await prepare('guests', csv('guests', people), { options: { batchSize: 3 } });
    await api('post', `/jobs/${w.id}/run`).send({ dryRun: false });
    const before = await guestCount();
    // first batch written by the worker, the import is still running
    await runWithTenant(A.tenantId, () =>
      runPass(env.services, { tenantId: A.tenantId, jobId: w.id, userId: A.userId, phase: 'LIVE', stopAfterBatches: 1 }),
    );
    const c = await api('post', `/jobs/${w.id}/cancel`);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toMatchObject({ status: 'RUNNING', cancelRequested: true });
    // the worker picks the request up before its next batch
    await drain(A, w.id, 'LIVE');
    const j = await api('get', `/jobs/${w.id}`);
    expect(j.body.job.status).toBe('CANCELLED');
    expect(j.body.job.totals).toMatchObject({ created: 3 });
    expect(await guestCount()).toBe(before + 3);
    const runs = await env.services.admin.importRun.findMany({ where: { jobId: w.id, mode: 'LIVE' } });
    expect(runs.map((r) => r.status)).toEqual(['CANCELLED']);
    expect(await env.services.redis.get(`hm:import-cancel:${A.tenantId}:${w.id}`)).toBeNull();
    // closed: frozen like any finished import
    expect((await api('post', `/jobs/${w.id}/resume`)).status).toBe(409);
    expect((await api('post', `/jobs/${w.id}/cancel`)).status).toBe(409);
  });

  it('cancels a job that has not run; a cancelled job is frozen', async () => {
    const w = await prepare('guests', csv('guests', [{ lastName: 'Annule', firstName: 'Un' }]));
    const c = await api('post', `/jobs/${w.id}/cancel`);
    expect(c.status).toBe(200);
    expect(c.body.status).toBe('CANCELLED');
    expect((await api('post', `/jobs/${w.id}/run`).send({ dryRun: false })).status).toBe(409);
    expect((await api('post', `/jobs/${w.id}/cancel`)).status).toBe(409);
  });
});

describe('mapping, models and files', () => {
  it('rejects an incomplete or invalid mapping', async () => {
    const up = await upload('guests', csv('guests', [{ lastName: 'A', firstName: 'B' }]));
    const id = up.body.job.id as string;
    const miss = await api('post', `/jobs/${id}/preview`).send({ mapping: { lastName: label('guests', 'lastName') } });
    expect(miss.status).toBe(422);
    const twice = await api('post', `/jobs/${id}/preview`).send({
      mapping: { lastName: label('guests', 'lastName'), firstName: label('guests', 'lastName') },
    });
    expect(twice.status).toBe(422);
    const unknown = await api('post', `/jobs/${id}/preview`).send({
      mapping: { lastName: label('guests', 'lastName'), firstName: label('guests', 'firstName'), nope: label('guests', 'lastName') },
    });
    expect(unknown.status).toBe(422);
    const col = await api('post', `/jobs/${id}/preview`).send({
      mapping: { lastName: label('guests', 'lastName'), firstName: 'Colonne absente' },
    });
    expect(col.status).toBe(422);
  });

  it('saves a mapping model and proposes it for the next similar file', async () => {
    const custom = toCsv([
      ['Client', 'Prenoms', 'Mobile'],
      ['Gbedemah', 'Akosua', '90 55 44 33'],
    ]);
    const up = await upload('guests', custom);
    const mapping = { lastName: 'Client', firstName: 'Prenoms', phone: 'Mobile' };
    const pv = await api('post', `/jobs/${up.body.job.id}/preview`).send({ mapping, saveTemplate: 'Export ancien logiciel' });
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    await drain(A, up.body.job.id, 'VALIDATE');
    const models = await api('get', '/models?entity=guests');
    expect(models.body.items.map((m: { name: string }) => m.name)).toContain('Export ancien logiciel');

    const next = await upload('guests', toCsv([['Client', 'Prenoms', 'Mobile', 'Autre'], ['Kuma', 'Sena', '91 00 00 00', 'x']]));
    expect(next.body.suggestedFrom).toEqual({ kind: 'model', name: 'Export ancien logiciel' });
    expect(next.body.suggestedMapping).toEqual(mapping);

    const del = await api('delete', `/models/${models.body.items.find((m: { name: string }) => m.name === 'Export ancien logiciel').id}`);
    expect(del.status).toBe(200);
    // A model of tenant A is invisible to tenant B.
    expect((await api('get', '/models', tokB, B)).body.items).toHaveLength(0);
  });

  it('imports an XLSX file', async () => {
    const buf = await toXlsx(
      [
        [label('guests', 'lastName'), label('guests', 'firstName'), label('guests', 'phone')],
        ['Jeannot', 'Premier', '90 77 66 55'],
        ['Kpodar', 'Second', '91 77 66 55'],
      ],
      'Clients',
    );
    const r = await runLive('guests', buf, { name: 'clients.xlsx' });
    expect(r.totals.created).toBe(2);
  });

  it('serves CSV and XLSX templates with FR headers and a Togolese example', async () => {
    const c = await api('get', '/templates/guests?format=csv&locale=fr');
    expect(c.status).toBe(200);
    expect(c.headers['content-disposition']).toContain('modele-import-guests.csv');
    expect(c.text).toContain('Prénom');
    expect(c.text).toContain('90 12 34 56');
    const x = await api('get', '/templates/reservations?format=xlsx&locale=en').buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(x.status).toBe(200);
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((await api('get', '/templates/unknown')).status).toBe(422);
  });

  it('lists the importable types with the plan availability', async () => {
    const cat = await api('get', '/catalogue');
    expect(cat.body.entities.map((e: { key: string }) => e.key)).toEqual(Object.keys(ENTITIES));
    expect(cat.body.entities.every((e: { available: boolean }) => e.available)).toBe(true);
    const n = await api('get', '/catalogue', tokN, N);
    const by = Object.fromEntries(n.body.entities.map((e: { key: string; available: boolean }) => [e.key, e.available]));
    expect(by.guests).toBe(true);
    expect(by.items).toBe(false);
    expect(by.companies).toBe(false);
  });

  it('enforces the size, row and format limits', async () => {
    const big = `${label('guests', 'lastName')};${label('guests', 'firstName')}\n${Array.from({ length: 5001 }, (_, i) => `N${i};P`).join('\n')}\n`;
    const many = await upload('guests', Buffer.from(big));
    expect(many.status).toBe(422);
    expect(JSON.stringify(many.body)).toMatch(/TOO_MANY_ROWS/);
    const huge = await upload('guests', Buffer.alloc(5 * 1024 * 1024 + 10, 'a'));
    expect([413, 422]).toContain(huge.status);
    expect((await upload('guests', Buffer.alloc(0))).status).toBe(422);
    const noFile = await api('post', '/jobs').field('entity', 'guests');
    expect(noFile.status).toBe(422);
    const noProp = await api('post', '/jobs').field('entity', 'rooms').attach('file', csv('rooms', [{ number: '1', roomType: 'STD' }]), 'r.csv');
    expect(noProp.status).toBe(422);
  });

  it('the plan feature of the type is required (402 FEATURE_NOT_IN_PLAN)', async () => {
    const r = await upload('items', csv('items', [{ sku: 'X', name: 'Y', unit: 'u' }]), { f: N, tok: tokN });
    expect(r.status).toBe(402);
    expect(JSON.stringify(r.body)).toMatch(/FEATURE_NOT_IN_PLAN/);
    expect((await upload('guests', csv('guests', [{ lastName: 'A', firstName: 'B' }]), { f: N, tok: tokN })).status).toBe(201);
  });
});

// ───────────────────────────── history, immutability, retention ─────────────────────────────

describe('immutable history and retention', () => {
  it('lists runs with who/when/type/file and the report of each', async () => {
    const list = await api('get', '/runs?limit=100');
    expect(list.status).toBe(200);
    const live = list.body.items.find((r: { mode: string; entity: string }) => r.mode === 'LIVE' && r.entity === 'guests');
    expect(live).toMatchObject({ status: 'COMPLETED' });
    expect(live.fileName).toMatch(/\.(csv|xlsx)$/);
    expect(live.by).toBeTruthy();
    expect(live.fileHash).toMatch(/^[0-9a-f]{64}$/);
    const one = await api('get', `/runs/${live.id}?locale=fr`);
    expect(one.status).toBe(200);
    expect(one.body.run.report.errors.length).toBeGreaterThanOrEqual(0);
    const filtered = await api('get', '/runs?entity=items');
    expect(filtered.body.items.every((r: { entity: string }) => r.entity === 'items')).toBe(true);
  });

  it('the report holds located errors but no cell value (no personal data in the history)', async () => {
    const runs = await env.services.admin.importRun.findMany({ where: { tenantId: A.tenantId, entity: 'guests' } });
    const text = JSON.stringify(runs.map((r) => r.report));
    for (const secret of ['Mensah', 'Adjovi', '31/04/1990', '12345', 'efua@exemple.tg']) expect(text).not.toContain(secret);
  });

  it('history, external keys and finished imports cannot be altered or deleted', async () => {
    const { admin } = env.services;
    const run = await admin.importRun.findFirstOrThrow({ where: { tenantId: A.tenantId } });
    await expect(admin.importRun.update({ where: { id: run.id }, data: { status: 'FAILED' } })).rejects.toThrow();
    await expect(admin.importRun.delete({ where: { id: run.id } })).rejects.toThrow();
    const ref = await admin.importRef.findFirstOrThrow({ where: { tenantId: A.tenantId } });
    await expect(admin.importRef.update({ where: { id: ref.id }, data: { entityId: crypto.randomUUID() } })).rejects.toThrow();
    await expect(admin.importRef.delete({ where: { id: ref.id } })).rejects.toThrow();
    const done = await admin.importJob.findFirstOrThrow({ where: { tenantId: A.tenantId, status: 'COMPLETED' } });
    await expect(admin.importJob.update({ where: { id: done.id }, data: { status: 'PENDING' } })).rejects.toThrow();
    await expect(admin.importJob.update({ where: { id: done.id }, data: { totals: {} } })).rejects.toThrow();
    await expect(admin.importJob.delete({ where: { id: done.id } })).rejects.toThrow();
    const row = await admin.importRow.findFirstOrThrow({ where: { jobId: done.id } });
    await expect(admin.importRow.update({ where: { id: row.id }, data: { status: 'VALID' } })).rejects.toThrow();
    await expect(admin.importRow.delete({ where: { id: row.id } })).rejects.toThrow();
  });

  it('the retention purge erases the cell values of old finished imports and nothing else', async () => {
    const w = await runLive('guests', csv('guests', [{ lastName: 'Purge', firstName: 'Moi', email: 'purge@exemple.tg' }, { lastName: 'Purge', firstName: 'Err', birthDate: '40/40/2020' }]));
    const fresh = await runWithTenant(A.tenantId, () => purgeExpired(systemCtx(env.services, A.tenantId), new Date()));
    expect(fresh.purged).toBe(0);
    const later = new Date(Date.now() + 40 * 86_400_000);
    const out = await runWithTenant(A.tenantId, () => purgeExpired(systemCtx(env.services, A.tenantId), later));
    expect(out.purged).toBeGreaterThanOrEqual(2);
    const rows = await env.services.admin.importRow.findMany({ where: { jobId: w.id }, orderBy: { rowNumber: 'asc' } });
    expect(rows.map((r) => r.status)).toEqual(['IMPORTED', 'INVALID']);
    expect(JSON.stringify(rows.map((r) => r.payload))).not.toContain('purge@exemple.tg');
    const csvRes = await api('get', `/jobs/${w.id}/errors.csv`);
    expect(csvRes.status).toBe(409);
    // The history line survives with its counters.
    const run = await env.services.admin.importRun.findFirstOrThrow({ where: { jobId: w.id } });
    expect(run.totals).toMatchObject({ created: 1, invalid: 1 });
  });
});

// ───────────────────────────── multi-tenancy ─────────────────────────────

describe('cross-tenant isolation', () => {
  it('tenant B cannot read, run, cancel or download the imports of tenant A', async () => {
    const w = await prepare('guests', csv('guests', [{ lastName: 'Secret', firstName: 'Client', email: 'secret@exemple.tg' }, { lastName: 'Erreur', firstName: 'Client', birthDate: '99/99/9999' }]));
    const id = w.id;
    for (const [m, p] of [
      ['get', `/jobs/${id}`],
      ['get', `/jobs/${id}/rows`],
      ['get', `/jobs/${id}/errors.csv`],
    ] as const)
      expect((await api(m, p, tokB, B)).status, p).toBe(404);
    for (const p of ['run', 'cancel', 'resume'])
      expect((await api('post', `/jobs/${id}/${p}`, tokB, B).send({ dryRun: false })).status, p).toBe(404);
    expect((await api('post', `/jobs/${id}/preview`, tokB, B).send({ mapping: w.suggested })).status).toBe(404);
    const list = await api('get', '/jobs?limit=100', tokB, B);
    expect(list.body.items).toHaveLength(0);
    const runs = await api('get', '/runs', tokB, B);
    expect(runs.body.items).toHaveLength(0);
    const run = await env.services.admin.importRun.findFirstOrThrow({ where: { tenantId: A.tenantId } });
    expect((await api('get', `/runs/${run.id}`, tokB, B)).status).toBe(404);
  });

  it('the data imported by A stays in A, and the external keys of the tenants are independent', async () => {
    await runLive('guests', csv('guests', [{ externalRef: 'SHARED-REF', lastName: 'Chez', firstName: 'Bee' }]), { f: B });
    await runLive('guests', csv('guests', [{ externalRef: 'SHARED-REF', lastName: 'Chez', firstName: 'Ay' }]), { f: A });
    const a = await env.services.admin.guest.findMany({ where: { tenantId: A.tenantId, lastName: 'Chez' } });
    const b = await env.services.admin.guest.findMany({ where: { tenantId: B.tenantId, lastName: 'Chez' } });
    expect(a.map((g) => g.firstName)).toEqual(['Ay']);
    expect(b.map((g) => g.firstName)).toEqual(['Bee']);
    expect(await env.services.admin.guest.count({ where: { tenantId: B.tenantId, lastName: 'Secret' } })).toBe(0);
  });

  it('the tenant of an import always comes from the context, never from the client', async () => {
    const up = await api('post', '/jobs')
      .field('entity', 'guests')
      .field('tenantId', B.tenantId)
      .attach('file', csv('guests', [{ lastName: 'Ctx', firstName: 'Tenant' }]), 'a.csv');
    expect([201, 422]).toContain(up.status);
    if (up.status === 201) {
      const job = await env.services.admin.importJob.findUniqueOrThrow({ where: { id: up.body.job.id } });
      expect(job.tenantId).toBe(A.tenantId);
    }
  });

  it('a user restricted to another property cannot import into this one', async () => {
    const { admin, config } = env.services;
    const other = await admin.property.create({ data: { tenantId: A.tenantId, name: 'Autre site', country: 'TG', timezone: 'Africa/Lome', businessDate: new Date('2026-11-12') } });
    const uid = await addUser(admin, A.tenantId, ['imports.*']);
    await admin.userProperty.create({ data: { tenantId: A.tenantId, userId: uid, propertyId: other.id } });
    const tok = await mintToken(config, { sub: uid, tid: A.tenantId });
    const r = await upload('rooms', csv('rooms', [{ number: '9', roomType: 'STD' }]), { tok, propertyId: A.propertyId });
    expect(r.status).toBe(403);
  });
});
