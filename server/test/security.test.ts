import { createCipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { createServer as createTcpServer, type AddressInfo, type Server } from 'node:net';
import { runWithTenant } from '@hm/database';
import { SYSTEM_ROLE_PERMISSIONS } from '@hm/shared';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { ConfigError, loadConfig } from '../src/config.js';
import { DataCipher, DataCipherError } from '../src/lib/crypto/data-cipher.js';
import {
  ClamdScanner,
  EICAR,
  FakeScanner,
  NoneScanner,
  parseClamdReply,
} from '../src/lib/providers/virus-scanner.js';
import { overrideNotificationDeps, resolveProvider } from '../src/modules/notifications/index.js';
import { getSmsSettings, saveSmsSettings } from '../src/modules/notifications/sms-settings.js';
import { closeReservationQueues } from '../src/modules/reservations/index.js';
import {
  assertKeyServable,
  overrideFileScanDeps,
  reencryptAll,
  scanFile,
  syncSystemRoles,
} from '../src/modules/security/index.js';
import { ROLE_LABELS } from '../src/modules/platform-tenants/provision.js';
import {
  createTestEnv,
  mintToken,
  TEST_JWT_SECRET,
  testConfig,
  type TestEnv,
} from './helpers/env.js';
import { eventually } from './helpers/auth.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';

let env: TestEnv;
let app: Express;
let A: TenantFixture;
let B: TenantFixture;

const T = '/api/v1/t';
type Method = 'get' | 'post' | 'put';
const call = (m: Method, f: TenantFixture, tok: string, path: string) =>
  request(app)[m](`${T}${path}`).set('Host', f.host).set('Authorization', `Bearer ${tok}`);

/** Pre-FIX-8a ciphertext: key derived from the JWT secret, `v1.` dotted format, no AAD. */
function legacyEncrypt(plain: string, salt: string, info: string): string {
  const key = Buffer.from(hkdfSync('sha256', TEST_JWT_SECRET, salt, info, 32));
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), enc]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

const objects = new Map<string, Buffer>();
const memStorage = {
  put: async (i: { key: string; body: Buffer | Uint8Array | string }) => {
    const key = `t/mem/${i.key}`;
    const buf = Buffer.from(i.body as Buffer);
    objects.set(key, buf);
    return { key, size: buf.length };
  },
  signedUrl: async (key: string) => `https://files.example.test/${key}?expires=300`,
  get: async (key: string) => {
    const b = objects.get(key);
    if (!b) throw new Error('missing');
    return b;
  },
  copy: async (from: string, to: string) => {
    const k = `t/mem/${to}`;
    objects.set(k, objects.get(from)!);
    return k;
  },
  delete: async (key: string) => {
    objects.delete(key);
  },
};

async function setAllowPending(on: boolean) {
  await env.services.admin.platformSetting.upsert({
    where: { key: 'files.allow_pending_downloads' },
    create: { key: 'files.allow_pending_downloads', value: on },
    update: { value: on },
  });
}

beforeAll(async () => {
  overrideNotificationDeps({ storage: memStorage });
  overrideFileScanDeps({ scanner: new FakeScanner(), storage: memStorage });
  env = createTestEnv();
  ({ app } = createApp(env.services));
  A = await createTenantFixture(env.services.admin, { label: 'sa' });
  B = await createTenantFixture(env.services.admin, { label: 'sb' });
});

afterAll(async () => {
  overrideNotificationDeps({});
  overrideFileScanDeps({});
  await setAllowPending(true).catch(() => undefined);
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

// ─────────────────────────────── data keys ───────────────────────────────

describe('data encryption keys', () => {
  const k1 = { id: 1, key: Buffer.alloc(32, 1) };
  const k2 = { id: 2, key: Buffer.alloc(32, 2) };

  it('stores the key version with the ciphertext and binds the field purpose', () => {
    const c = new DataCipher({ current: k1 });
    const enc = c.encrypt('AB123456', 'guests.id_doc');
    expect(enc).toMatch(/^v1:/);
    expect(enc).not.toContain('AB123456');
    expect(c.decrypt(enc, 'guests.id_doc')).toBe('AB123456');
    // Copied into another column: refused.
    expect(() => c.decrypt(enc, 'hr.salary')).toThrow(DataCipherError);
  });

  it('rotates: old key decrypts, current key encrypts, rotation is idempotent', () => {
    const old = new DataCipher({ current: k1 });
    const enc1 = old.encrypt('secret', 'sms.token');
    const c = new DataCipher({ current: k2, previous: [k1] });
    expect(c.decrypt(enc1, 'sms.token')).toBe('secret');
    expect(c.needsRotation(enc1)).toBe(true);
    const enc2 = c.rotate(enc1, 'sms.token')!;
    expect(enc2).toMatch(/^v2:/);
    expect(c.rotate(enc2, 'sms.token')).toBeNull();
    // Old key withdrawn: v1 ciphertexts no longer readable.
    expect(() => new DataCipher({ current: k2 }).decrypt(enc1, 'sms.token')).toThrow(/v1/);
  });

  it('reads the legacy JWT-derived ciphertexts only while the legacy secret is configured', () => {
    const legacy = legacyEncrypt('TG-999', 'hm-guests', 'id-doc-number-v1');
    const withLegacy = new DataCipher({ current: k1, legacySecret: TEST_JWT_SECRET });
    expect(withLegacy.decrypt(legacy, 'guests.id_doc')).toBe('TG-999');
    expect(withLegacy.keyIdOf(legacy)).toBe('legacy');
    expect(withLegacy.needsRotation(legacy)).toBe(true);
    expect(() => new DataCipher({ current: k1 }).decrypt(legacy, 'guests.id_doc')).toThrow();
    // The JWT secret is not the data key: a new ciphertext is not readable with it.
    const enc = withLegacy.encrypt('TG-999', 'guests.id_doc');
    expect(() =>
      new DataCipher({ current: { id: 1, key: Buffer.alloc(32, 9) } }).decrypt(
        enc,
        'guests.id_doc',
      ),
    ).toThrow();
  });

  it('validates the configuration at start-up (production refuses a missing or JWT key)', () => {
    const base = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://x@localhost/x',
      DATABASE_URL_ADMIN: 'postgres://x@localhost/x',
      REDIS_URL: 'redis://localhost:6379',
      JWT_ACCESS_SECRET: TEST_JWT_SECRET,
      VIRUS_SCANNER: 'clamav',
    };
    expect(() => loadConfig(base)).toThrow(/DATA_ENCRYPTION_KEY: required/);
    expect(() => loadConfig({ ...base, DATA_ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow(/32 bytes/);
    const jwt32 = 'x'.repeat(32);
    expect(() =>
      loadConfig({
        ...base,
        JWT_ACCESS_SECRET: jwt32,
        DATA_ENCRYPTION_KEY: Buffer.from(jwt32).toString('base64'),
      }),
    ).toThrow(/differ from JWT_ACCESS_SECRET/);
    expect(() =>
      loadConfig({
        ...base,
        DATA_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
        VIRUS_SCANNER: 'none',
      }),
    ).toThrow(ConfigError);
    const ok = loadConfig({
      ...base,
      DATA_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
      DATA_ENCRYPTION_KEY_ID: '2',
      DATA_ENCRYPTION_OLD_KEYS: `1:${Buffer.alloc(32, 4).toString('base64')}`,
    });
    expect(ok.dataKeys.current.id).toBe(2);
    expect(ok.dataKeys.previous.map((k) => k.id)).toEqual([1]);
    expect(() =>
      loadConfig({
        ...base,
        DATA_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
        DATA_ENCRYPTION_OLD_KEYS: `1:${Buffer.alloc(32, 4).toString('base64')}`,
      }),
    ).toThrow(/reuse/);
    // Development: public fallback key (never the JWT secret), flagged.
    expect(testConfig({ DATA_ENCRYPTION_KEY: '' }).dataKeys.devFallback).toBe(true);
  });

  it('re-encrypts legacy and older ciphertexts, moves clear salaries and SMS tokens (idempotent)', async () => {
    const { admin, cipher } = env.services;
    const guest = await admin.guest.create({
      data: {
        tenantId: A.tenantId,
        firstName: 'Ama',
        lastName: 'Legacy',
        idDocNumberEnc: legacyEncrypt('TG-12345678', 'hm-guests', 'id-doc-number-v1'),
      },
    });
    await admin.user.update({
      where: { id: A.userId },
      data: { totpSecretEnc: legacyEncrypt('JBSWY3DPEHPK3PXP', 'hm-mfa', 'totp-secret-v1') },
    });
    const employee = await admin.employee.create({
      data: {
        tenantId: A.tenantId,
        matricule: `EMP-R${Date.now() % 100000}`,
        firstName: 'Kofi',
        lastName: 'Paie',
        hireDate: new Date('2026-01-01'),
        salaryAmount: 250000n,
        salaryCurrency: 'XOF',
        idNumberEnc: legacyEncrypt('CNI-777', 'hm-guests', 'id-doc-number-v1'),
      },
    });
    await admin.setting.create({
      data: {
        tenantId: A.tenantId,
        scope: 'TENANT',
        scopeId: A.tenantId,
        key: 'notifications.sms_http',
        value: {
          url: 'https://sms.example.test/send',
          tokenHeader: 'X-Api-Key',
          token: 'clear-legacy-token-9876',
          sender: 'HOTEL',
        },
      },
    });

    const first = await reencryptAll(env.services);
    expect(first.failed).toEqual({});
    expect(first.updated['guests.id_doc_number_enc']).toBeGreaterThanOrEqual(1);
    expect(first.updated['settings.sms_http']).toBeGreaterThanOrEqual(1);

    const g = await admin.guest.findUniqueOrThrow({ where: { id: guest.id } });
    expect(g.idDocNumberEnc).toMatch(/^v1:/);
    expect(cipher.decrypt(g.idDocNumberEnc!, 'guests.id_doc')).toBe('TG-12345678');
    const u = await admin.user.findUniqueOrThrow({ where: { id: A.userId } });
    expect(cipher.decrypt(u.totpSecretEnc!, 'mfa.totp')).toBe('JBSWY3DPEHPK3PXP');
    const e = await admin.employee.findUniqueOrThrow({ where: { id: employee.id } });
    expect(e.salaryAmount).toBeNull();
    expect(cipher.decrypt(e.salaryEnc!, 'hr.salary')).toBe('250000');
    expect(cipher.decrypt(e.idNumberEnc!, 'hr.id_number')).toBe('CNI-777');
    const s = await admin.setting.findFirstOrThrow({
      where: { scope: 'TENANT', scopeId: A.tenantId, key: 'notifications.sms_http' },
    });
    expect(JSON.stringify(s.value)).not.toContain('clear-legacy-token-9876');

    const second = await reencryptAll(env.services);
    expect(second.updated).toEqual({});
    await admin.user.update({ where: { id: A.userId }, data: { totpSecretEnc: null } });
  });
});

// ─────────────────────────────── SMS token ───────────────────────────────

describe('SMS aggregator token', () => {
  it('is encrypted at rest, never returned (masked), audited, and used decrypted by the adapter', async () => {
    const { admin, config } = env.services;
    const mgr = await addUser(admin, A.tenantId, ['settings.manage']);
    const tok = await mintToken(config, { sub: mgr, tid: A.tenantId });
    const put = await call('put', A, tok, '/notifications/sms-settings').send({
      provider: 'sms-http',
      url: 'https://sms.example.test/send',
      tokenHeader: 'X-Api-Key',
      token: 'super-secret-token-1234',
      sender: 'HOTEL',
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.tokenMasked).toBe('••••1234');
    expect(JSON.stringify(put.body)).not.toContain('super-secret');

    const got = await call('get', A, tok, '/notifications/sms-settings');
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({
      provider: 'sms-http',
      configured: true,
      tokenMasked: '••••1234',
    });
    expect(JSON.stringify(got.body)).not.toContain('super-secret');

    const row = await admin.setting.findFirstOrThrow({
      where: { scope: 'TENANT', scopeId: A.tenantId, key: 'notifications.sms_http' },
    });
    expect(JSON.stringify(row.value)).not.toContain('super-secret');
    expect((row.value as { tokenEnc: string }).tokenEnc).toMatch(/^v1:/);

    // Changing the sender keeps the stored token.
    const keep = await call('put', A, tok, '/notifications/sms-settings').send({
      provider: 'sms-http',
      sender: 'HOTEL2',
    });
    expect(keep.body.tokenMasked).toBe('••••1234');

    // Audit entries are written once the response is sent.
    const audits = await eventually(async () => {
      const rows = await admin.auditLog.findMany({
        where: { tenantId: A.tenantId, action: 'settings.sms.update' },
      });
      return rows.length >= 2 ? rows : null;
    });
    expect(audits.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(audits)).not.toContain('super-secret');

    // The adapter sends the decrypted token.
    const headers: Record<string, string>[] = [];
    overrideNotificationDeps({
      storage: memStorage,
      fetch: (async (_u: string, init: RequestInit) => {
        headers.push(init.headers as Record<string, string>);
        return new Response('{"id":"m1"}', { status: 200 });
      }) as never,
    });
    try {
      const provider = await runWithTenant(A.tenantId, () =>
        resolveProvider(env.services, A.tenantId, 'sms'),
      );
      expect(provider.name).toBe('sms-http');
      await provider.send({ to: '+22890000000', text: 'test' });
      expect(headers[0]?.['X-Api-Key']).toBe('super-secret-token-1234');
    } finally {
      overrideNotificationDeps({ storage: memStorage });
    }
  });

  it('refuses without settings.manage and never leaks another tenant configuration', async () => {
    const { admin, config } = env.services;
    const clerk = await addUser(admin, A.tenantId, ['messaging.read']);
    const tok = await mintToken(config, { sub: clerk, tid: A.tenantId });
    expect((await call('get', A, tok, '/notifications/sms-settings')).status).toBe(403);
    expect(
      (await call('put', A, tok, '/notifications/sms-settings').send({ provider: 'sms-console' }))
        .status,
    ).toBe(403);
    const bMgr = await addUser(admin, B.tenantId, ['settings.manage']);
    const bTok = await mintToken(config, { sub: bMgr, tid: B.tenantId });
    const b = await call('get', B, bTok, '/notifications/sms-settings');
    expect(b.status).toBe(200);
    expect(b.body.url).toBeNull();
    expect(b.body.tokenMasked).toBeNull();
    // A token of tenant B does not open tenant A.
    expect((await call('get', A, bTok, '/notifications/sms-settings')).status).toBe(403);
  });

  it('platform aggregator: encrypted, masked, tenant fallback', async () => {
    const out = await saveSmsSettings(
      env.services,
      { kind: 'platform' },
      {
        provider: 'sms-http',
        url: 'https://platform-sms.example.test/send',
        token: 'platform-token-5678',
        sender: 'HMPLAT',
      },
    );
    expect(out.view.tokenMasked).toBe('••••5678');
    expect(JSON.stringify(out.audit)).not.toContain('platform-token');
    const view = await getSmsSettings(env.services, { kind: 'platform' });
    expect(view.tokenMasked).toBe('••••5678');
    const row = await env.services.admin.setting.findFirstOrThrow({
      where: { scope: 'PLATFORM', tenantId: null, key: 'notifications.sms_http' },
    });
    expect(JSON.stringify(row.value)).not.toContain('platform-token');
    await env.services.admin.setting.deleteMany({
      where: {
        scope: 'PLATFORM',
        tenantId: null,
        key: { in: ['notifications.sms_http', 'providers.sms'] },
      },
    });
  });
});

// ─────────────────────────────── antivirus ───────────────────────────────

describe('antivirus adapters', () => {
  it('fake: EICAR is INFECTED, anything else CLEAN; none: CLEAN with a warning', async () => {
    expect(await new FakeScanner().scan(Buffer.from(EICAR))).toEqual({
      status: 'INFECTED',
      signature: 'Eicar-Test-Signature',
    });
    expect(await new FakeScanner().scan(Buffer.from('hello'))).toEqual({ status: 'CLEAN' });
    const before = env.logs.lines.length;
    expect(await new NoneScanner(env.services.logger).scan(Buffer.from('x'))).toEqual({
      status: 'CLEAN',
    });
    expect(
      env.logs.lines.slice(before).some((l) => String(l.message).includes('antivirus disabled')),
    ).toBe(true);
  });

  it('clamd INSTREAM protocol (TCP)', async () => {
    const received: Buffer[] = [];
    const server: Server = createTcpServer((sock) => {
      sock.on('data', (d: Buffer) => {
        received.push(d);
        const all = Buffer.concat(received);
        // End of stream: zero-length chunk.
        if (all.length >= 4 && all.subarray(-4).equals(Buffer.alloc(4))) {
          sock.end(
            all.includes(Buffer.from('EICAR'))
              ? 'stream: Eicar-Test-Signature FOUND\0'
              : 'stream: OK\0',
          );
          received.length = 0;
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const scanner = new ClamdScanner('127.0.0.1', port, 5_000);
      expect(await scanner.scan(Buffer.from('clean file'))).toEqual({ status: 'CLEAN' });
      expect(await scanner.scan(Buffer.from(EICAR))).toEqual({
        status: 'INFECTED',
        signature: 'Eicar-Test-Signature',
      });
      expect(received.length).toBe(0);
    } finally {
      server.close();
    }
    expect(() => parseClamdReply('INSTREAM size limit exceeded. ERROR')).toThrow(/clamd error/);
    await expect(new ClamdScanner('127.0.0.1', 1, 1_000).scan(Buffer.from('x'))).rejects.toThrow();
  });
});

describe('scan of uploaded files and download gate', () => {
  async function attach(
    f: TenantFixture,
    users: { a: string; b: string; tok: string },
    body: Buffer,
  ) {
    const conv = await call('post', f, users.tok, '/messaging/conversations').send({
      type: 'DIRECT',
      userId: users.b,
    });
    expect(conv.status, JSON.stringify(conv.body)).toBe(201);
    const up = await call(
      'post',
      f,
      users.tok,
      `/messaging/conversations/${conv.body.id}/attachments`,
    ).attach('file', body, { filename: 'piece.pdf', contentType: 'application/pdf' });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const sent = await call(
      'post',
      f,
      users.tok,
      `/messaging/conversations/${conv.body.id}/messages`,
    ).send({
      body: '',
      fileIds: [up.body.id],
    });
    expect(sent.status).toBe(201);
    return up.body.id as string;
  }

  it('PENDING → 409, CLEAN → URL, INFECTED → 410 + quarantine + audit + notice; cross-tenant 404', async () => {
    const { admin, config } = env.services;
    await setAllowPending(false);
    try {
      const a = await addUser(admin, A.tenantId, ['messaging.read', 'messaging.send']);
      const b = await addUser(admin, A.tenantId, ['messaging.read', 'messaging.send']);
      const sec = await addUser(admin, A.tenantId, ['security.manage', 'messaging.read']);
      const tok = await mintToken(config, { sub: a, tid: A.tenantId });
      const users = { a, b, tok };

      const cleanId = await attach(A, users, Buffer.from('%PDF-1.4 clean document'));
      const row = await admin.file.findUniqueOrThrow({ where: { id: cleanId } });
      expect(row.scanStatus).toBe('PENDING');
      const pending = await call('get', A, tok, `/messaging/attachments/${cleanId}/url`);
      expect(pending.status).toBe(409);
      expect(
        pending.body.reason ?? pending.body.meta?.reason ?? JSON.stringify(pending.body),
      ).toContain('FILE_SCAN_PENDING');

      expect(
        await runWithTenant(A.tenantId, () => scanFile(env.services, A.tenantId, cleanId)),
      ).toEqual({ status: 'CLEAN' });
      const okUrl = await call('get', A, tok, `/messaging/attachments/${cleanId}/url`);
      expect(okUrl.status).toBe(200);
      expect(okUrl.body.url).toContain('expires=300');
      // Idempotent: a second scan does nothing.
      expect(
        await runWithTenant(A.tenantId, () => scanFile(env.services, A.tenantId, cleanId)),
      ).toEqual({ status: 'CLEAN' });

      const badId = await attach(A, users, Buffer.from(`%PDF-1.4 ${EICAR}`));
      const key = (await admin.file.findUniqueOrThrow({ where: { id: badId } })).key;
      const verdict = await runWithTenant(A.tenantId, () =>
        scanFile(env.services, A.tenantId, badId),
      );
      expect(verdict).toEqual({ status: 'INFECTED', signature: 'Eicar-Test-Signature' });
      const infected = await call('get', A, tok, `/messaging/attachments/${badId}/url`);
      expect(infected.status).toBe(410);
      expect(objects.has(key)).toBe(false);
      expect([...objects.keys()].some((k) => k.endsWith(`quarantine/${badId}`))).toBe(true);
      const audit = await admin.auditLog.findFirst({
        where: { tenantId: A.tenantId, action: 'file.quarantine', entityId: badId },
      });
      expect(audit).not.toBeNull();
      const notices = await admin.notification.findMany({
        where: { tenantId: A.tenantId, type: 'security.file_infected' },
        select: { userId: true },
      });
      expect(notices.map((n) => n.userId)).toEqual(expect.arrayContaining([a, sec]));

      // Another tenant never reaches the file.
      const bUser = await addUser(admin, B.tenantId, ['messaging.read']);
      const bTok = await mintToken(config, { sub: bUser, tid: B.tenantId });
      expect((await call('get', B, bTok, `/messaging/attachments/${cleanId}/url`)).status).toBe(
        404,
      );
      // Permission refused.
      const none = await addUser(admin, A.tenantId, []);
      const noneTok = await mintToken(config, { sub: none, tid: A.tenantId });
      expect((await call('get', A, noneTok, `/messaging/attachments/${cleanId}/url`)).status).toBe(
        403,
      );
    } finally {
      await setAllowPending(true);
    }
  });

  it('an object stored before the antivirus (no files row) is registered and scanned before being served', async () => {
    const { admin } = env.services;
    await setAllowPending(false);
    try {
      const key = `t/${A.tenantId}/hr/employees/legacy/${Date.now()}.pdf`;
      const gate = (legacy?: boolean) =>
        runWithTenant(A.tenantId, () =>
          assertKeyServable(
            env.services,
            key,
            legacy
              ? { mime: 'application/pdf', originalName: 'contrat.pdf', isSensitive: true }
              : undefined,
          ),
        );
      await expect(gate(true)).rejects.toMatchObject({ meta: { reason: 'FILE_SCAN_PENDING' } });
      const row = await admin.file.findUniqueOrThrow({ where: { key } });
      expect(row).toMatchObject({
        tenantId: A.tenantId,
        scanStatus: 'PENDING',
        isSensitive: true,
        mime: 'application/pdf',
      });
      // a second access neither duplicates the row nor serves it
      await expect(gate(true)).rejects.toMatchObject({ meta: { reason: 'FILE_SCAN_PENDING' } });
      expect(await admin.file.count({ where: { key } })).toBe(1);
      await admin.file.update({
        where: { key },
        data: { scanStatus: 'CLEAN', scannedAt: new Date() },
      });
      await expect(gate(true)).resolves.toBeUndefined();
      await admin.file.update({ where: { key }, data: { scanStatus: 'INFECTED' } });
      await expect(gate(true)).rejects.toMatchObject({ meta: { reason: 'FILE_INFECTED' } });
    } finally {
      await setAllowPending(true);
    }
  });
});

// ─────────────────────────────── system roles ───────────────────────────────

describe('system roles synchronisation', () => {
  it('gives a tenant created with the old mapping the new one, without touching custom roles', async () => {
    const { admin } = env.services;
    const t = await createTenantFixture(admin, { label: 'sr' });
    const fd = SYSTEM_ROLE_PERMISSIONS.FRONT_DESK;
    // "Old" mapping: one permission missing, one withdrawn since.
    const old = await admin.role.create({
      data: {
        tenantId: t.tenantId,
        name: ROLE_LABELS.FRONT_DESK,
        isSystem: true,
        description: 'Rôle système FRONT_DESK',
        rolePermissions: {
          create: [...fd.slice(1), 'legacy.removed_permission'].map((permissionKey) => ({
            tenantId: t.tenantId,
            permissionKey,
          })),
        },
      },
    });
    const custom = await admin.role.findUniqueOrThrow({
      where: { id: t.roleId },
      include: { rolePermissions: true },
    });
    const verBefore = (await admin.tenant.findUniqueOrThrow({ where: { id: t.tenantId } })).permVer;

    const report = await syncSystemRoles(env.services, { tenantIds: [t.tenantId] });
    expect(report.changedTenants).toBe(1);
    const perms = await admin.rolePermission.findMany({ where: { roleId: old.id } });
    expect(perms.map((p) => p.permissionKey).sort()).toEqual([...fd].sort());
    // Missing system roles recreated.
    const systemRoles = await admin.role.count({ where: { tenantId: t.tenantId, isSystem: true } });
    expect(systemRoles).toBe(Object.keys(SYSTEM_ROLE_PERMISSIONS).length);
    // Custom role untouched.
    const customAfter = await admin.rolePermission.findMany({ where: { roleId: custom.id } });
    expect(customAfter.map((p) => p.permissionKey).sort()).toEqual(
      custom.rolePermissions.map((p) => p.permissionKey).sort(),
    );
    expect(
      (await admin.tenant.findUniqueOrThrow({ where: { id: t.tenantId } })).permVer,
    ).toBeGreaterThan(verBefore);
    expect(
      await admin.auditLog.count({
        where: { tenantId: t.tenantId, action: 'iam.system_roles.sync' },
      }),
    ).toBe(1);

    // Idempotent.
    const again = await syncSystemRoles(env.services, { tenantIds: [t.tenantId] });
    expect(again.changedTenants).toBe(0);
  });
});
