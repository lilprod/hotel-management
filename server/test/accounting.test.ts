import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accounting } from '@hm/database';
import { createApp } from '../src/app.js';
import { overrideNotificationDeps } from '../src/modules/notifications/index.js';
import { computeDayStats } from '../src/modules/night-audit/stats.js';
import { closeReservationQueues } from '../src/modules/reservations/context.js';
import { createTestEnv, mintToken, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';

let env: TestEnv;
let app: Express;
let P: TenantFixture; // Medium / Premium: accounting_export
let S: TenantFixture; // Standard: closing only
let O: TenantFixture; // another tenant
let tokP: string; // owner (*)
let tokS: string;
let tokO: string;
let tokAccountant: string;
let tokManager: string;
let tokDesk: string;
const stored = new Map<string, Buffer>();
let rec = 0;

const MONTH = '2026-10';
const FEATURES = ['lodging.core', 'billing.core', 'accounting_export'];
const ACCOUNTANT = [
  'accounting.read',
  'accounting.configure',
  'accounting.export',
  'accounting.close',
];

const api = (
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  f: TenantFixture,
  tok: string,
  path: string,
) =>
  request(app)
    [method](`/api/v1/t${path}`)
    .set('Host', f.host)
    .set('Authorization', `Bearer ${tok}`);
const acc = (
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  f: TenantFixture,
  tok: string,
  path: string,
) => api(method, f, tok, `/accounting${path}`);
const ok = <R extends { status: number; body: unknown }>(r: R, status = 200): R => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r;
};
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);

async function staffToken(f: TenantFixture, permissions: string[]) {
  const id = await addUser(env.services.admin, f.tenantId, permissions);
  await env.services.admin.userProperty.create({
    data: { tenantId: f.tenantId, userId: id, propertyId: f.propertyId },
  });
  return mintToken(env.services.config, { sub: id, tid: f.tenantId });
}

interface Seeded {
  f1: string;
  f2: string;
  sessionId: string;
}

/** October 2026 of P: the known set of the engine tests, written as the modules store it. */
async function seedOctober(f: TenantFixture): Promise<Seeded> {
  const { admin } = env.services;
  const t = { tenantId: f.tenantId, propertyId: f.propertyId };
  await admin.tax.create({
    data: { ...t, code: 'TVA18', name: 'TVA 18 %', type: 'PERCENT', value: 18, appliesTo: [] },
  });
  await admin.tax.create({
    data: {
      ...t,
      code: 'TS',
      name: 'Taxe de séjour',
      type: 'FIXED_PER_PERSON_NIGHT',
      value: 1000,
      appliesTo: [],
    },
  });
  await admin.department.create({ data: { ...t, code: 'RES', name: 'Restaurant' } });
  const company = await admin.company.create({
    data: { tenantId: f.tenantId, name: 'Acme Togo', taxId: 'NIF-1' },
  });
  const f1 = await admin.folio.create({ data: { ...t, kind: 'OTHER', number: `F-${f.slug}-1` } });
  const f2 = await admin.folio.create({
    data: { ...t, kind: 'COMPANY', companyId: company.id, number: `F-${f.slug}-2` },
  });
  const line = (
    folioId: string,
    d: string,
    type: 'ROOM' | 'TAX' | 'EXTRA' | 'ADJUSTMENT',
    dept: string,
    amount: number,
    extra = {},
  ) =>
    admin.folioLine.create({
      data: {
        ...t,
        folioId,
        businessDate: day(d),
        type,
        departmentCode: dept,
        label: dept,
        unitAmount: BigInt(amount),
        amount: BigInt(amount),
        ...extra,
      },
    });
  const l = [
    await line(f1.id, '2026-10-05', 'ROOM', 'ROOM', 50_000),
    await line(f1.id, '2026-10-05', 'TAX', 'TVA18', 9_000),
    await line(f1.id, '2026-10-05', 'TAX', 'TS', 1_000),
    await line(f1.id, '2026-10-05', 'EXTRA', 'RES', 10_000),
    await line(f1.id, '2026-10-05', 'TAX', 'TVA18', 1_800),
  ];
  await line(f1.id, '2026-10-07', 'EXTRA', 'SPA', 5_000);
  await line(f1.id, '2026-10-07', 'TAX', 'TVA18', 900);
  const pay = (folioId: string, d: string, method: string, amount: number, extra = {}) =>
    admin.folioPayment.create({
      data: {
        ...t,
        folioId,
        businessDate: day(d),
        method: method as never,
        amount: BigInt(amount),
        receiptNumber: `REC-${++rec}`,
        ...extra,
      },
    });
  await pay(f1.id, '2026-10-03', 'MIXX', 20_000, { isDeposit: true, reference: 'MX-1' });
  await pay(f1.id, '2026-10-06', 'CASH', 30_000);
  const cl = await pay(f1.id, '2026-10-06', 'CITY_LEDGER', 21_800);
  await line(f2.id, '2026-10-06', 'ADJUSTMENT', 'CITY_LEDGER', 21_800, {
    sourceType: 'city_ledger_transfer',
    sourceId: cl.id,
  });
  await pay(f2.id, '2026-10-20', 'CARD', 21_800);
  await pay(f1.id, '2026-10-10', 'LOYALTY_POINTS', 5_000);
  const inv = await admin.invoice.create({
    data: {
      ...t,
      folioId: f1.id,
      number: `FAC-${f.slug}-1`,
      kind: 'FINAL',
      issueDate: day('2026-10-06'),
      customerSnapshot: {},
      subtotal: 60_000n,
      taxTotal: 11_800n,
      total: 71_800n,
      totals: { lineIds: l.map((x) => x.id) },
    },
  });
  const c1 = await line(f1.id, '2026-10-10', 'ROOM', 'ROOM', -10_000, {
    reversalOfId: l[0]!.id,
    reason: 'Avoir',
  });
  const c2 = await line(f1.id, '2026-10-10', 'TAX', 'TVA18', -1_800);
  await admin.invoice.create({
    data: {
      ...t,
      folioId: f1.id,
      creditNoteOfId: inv.id,
      number: `AV-${f.slug}-1`,
      kind: 'CREDIT_NOTE',
      issueDate: day('2026-10-10'),
      customerSnapshot: {},
      subtotal: -10_000n,
      taxTotal: -1_800n,
      total: -11_800n,
      totals: { lineIds: [c1.id, c2.id] },
    },
  });
  // A cash session opened in October and still open (closing refused until it is closed).
  const s = await admin.cashSession.create({
    data: { ...t, userId: f.userId, openedAt: new Date('2026-10-31T07:00:00Z') },
  });
  // Every day audited but the 15th.
  for (let d = '2026-10-01'; d <= '2026-10-31'; d = accounting.addDays(d, 1))
    if (d !== '2026-10-15')
      await admin.nightAudit.create({
        data: {
          ...t,
          businessDate: day(d),
          status: 'COMPLETED',
          completedAt: new Date(),
          lockedAt: new Date(),
        },
      });
  return { f1: f1.id, f2: f2.id, sessionId: s.id };
}

let seeded: Seeded;
let spaAccountId: string;
let r7061: string;

beforeAll(async () => {
  env = createTestEnv();
  ({ app } = createApp(env.services));
  overrideNotificationDeps({
    storage: {
      put: (i) => {
        stored.set(`t/${i.key}`, Buffer.from(i.body));
        return Promise.resolve({ key: `t/${i.key}`, size: Buffer.byteLength(i.body) });
      },
      signedUrl: (k) => Promise.resolve(`https://files.test/${k}?sig=1`),
    },
  });
  const { admin, config } = env.services;
  P = await createTenantFixture(admin, { label: 'acp', features: FEATURES });
  S = await createTenantFixture(admin, {
    label: 'acs',
    features: ['lodging.core', 'billing.core'],
  });
  O = await createTenantFixture(admin, { label: 'aco', features: FEATURES });
  tokP = await mintToken(config, { sub: P.userId, tid: P.tenantId });
  tokS = await mintToken(config, { sub: S.userId, tid: S.tenantId });
  tokO = await mintToken(config, { sub: O.userId, tid: O.tenantId });
  tokAccountant = await staffToken(P, ACCOUNTANT);
  tokManager = await staffToken(P, ['accounting.read']);
  tokDesk = await staffToken(P, ['folio.read']);
  seeded = await seedOctober(P);
});

afterAll(async () => {
  overrideNotificationDeps({});
  await closeReservationQueues(env.services);
  await env.close();
});

describe('Chart of accounts and mappings', () => {
  it('creates the default SYSCOHADA chart and mappings, idempotently', async () => {
    const first = ok(await acc('post', P, tokAccountant, '/accounts/defaults')).body;
    expect(first.accounts).toBeGreaterThan(20);
    const again = ok(await acc('post', P, tokAccountant, '/accounts/defaults')).body;
    expect(again.accounts).toBe(0);
    const list = ok(await acc('get', P, tokManager, '/accounts')).body.items as {
      id: string;
      code: string;
      toConfirm: boolean;
      journalCode: string | null;
    }[];
    const by = new Map(list.map((a) => [a.code, a]));
    expect(by.get('4111')?.toConfirm).toBe(true);
    expect(by.get('571')?.journalCode).toBe('CA');
    expect(by.get('7061')?.toConfirm).toBe(false);
    spaAccountId = by.get('7066')!.id;
    r7061 = by.get('7061')!.id;
  });

  it('flags the missing mappings of the month and refuses the export with their list', async () => {
    const m = ok(
      await acc('get', P, tokManager, '/mappings').query({
        propertyId: P.propertyId,
        month: MONTH,
      }),
    ).body;
    const blocking = (m.items as { kind: string; key: string; blocking: boolean }[]).filter(
      (x) => x.blocking,
    );
    expect(blocking.map((x) => `${x.kind}:${x.key}`)).toEqual(['DEPARTMENT:SPA']);
    const e = ok(
      await acc('get', P, tokManager, '/entries').query({ propertyId: P.propertyId, month: MONTH }),
    ).body;
    expect(e.missing).toEqual([{ kind: 'DEPARTMENT', key: 'SPA', label: expect.any(String) }]);
    const x = await acc('post', P, tokAccountant, '/exports').send({
      propertyId: P.propertyId,
      month: MONTH,
    });
    expect(x.status).toBe(409);
    expect(x.body.meta.reason).toBe('MISSING_MAPPINGS');
    expect(x.body.meta.missing[0].key).toBe('SPA');
  });

  it('sets a mapping (configure permission) and refuses it to a manager', async () => {
    const body = { kind: 'DEPARTMENT', key: 'SPA', accountId: spaAccountId };
    expect((await acc('put', P, tokManager, '/mappings').send(body)).status).toBe(403);
    ok(await acc('put', P, tokAccountant, '/mappings').send(body));
  });
});

describe('Journal entries', () => {
  it('balances every entry and matches the night audit figures (revenue, taxes, payments)', async () => {
    const e = ok(
      await acc('get', P, tokManager, '/entries').query({
        propertyId: P.propertyId,
        month: MONTH,
        limit: 1000,
      }),
    ).body;
    expect(e.missing).toEqual([]);
    expect(e.balanced).toBe(true);
    expect(e.totals.debit).toBe(e.totals.credit);
    type L = { account: string; debit: number; credit: number; analytic: string };
    type E = { journal: string; sourceType: string; lines: L[] };
    const entries = e.entries as E[];
    for (const x of entries) expect(x.lines.reduce((t, l) => t + l.debit - l.credit, 0)).toBe(0);
    const sales = entries.filter((x) => x.journal === 'VT').flatMap((x) => x.lines);
    const revenue = sales
      .filter((l) => l.analytic.includes('-'))
      .reduce((t, l) => t + l.credit - l.debit, 0);
    const taxes = sales
      .filter((l) => l.account === '4432' || l.account === '447')
      .reduce((t, l) => t + l.credit - l.debit, 0);
    const paid = entries
      .filter((x) => x.sourceType === 'PAYMENT')
      .reduce((t, x) => t + x.lines[0]!.debit - x.lines[0]!.credit, 0);

    let statRevenue = 0;
    let statTaxes = 0;
    let statPaid = 0;
    for (let d = '2026-10-01'; d <= '2026-10-31'; d = accounting.addDays(d, 1)) {
      const s = await computeDayStats(env.services.admin as never, {
        propertyId: P.propertyId,
        currency: 'XOF',
        businessDate: d,
        window: { from: day(d), to: day(accounting.addDays(d, 1)) },
        noShows: 0,
      });
      statRevenue += s.totalRevenue;
      statTaxes += s.vatTotal + s.touristTaxTotal;
      statPaid += s.paymentsTotal;
    }
    expect(revenue).toBe(statRevenue);
    expect(revenue).toBe(55_000);
    expect(taxes).toBe(statTaxes);
    expect(paid).toBe(statPaid);
    // Trial balance: deposit 419 transferred, city ledger settled.
    const bal = new Map(
      (e.balance as { account: string; aux: string; balance: number }[]).map((b) => [
        `${b.account}|${b.aux}`,
        b.balance,
      ]),
    );
    expect(bal.get('419|')).toBe(0);
    expect([...bal].filter(([k]) => k.startsWith('411|')).every(([, v]) => v === 0)).toBe(true);
  });

  it('refuses the entries to a user without accounting.read', async () => {
    expect(
      (await acc('get', P, tokDesk, '/entries').query({ propertyId: P.propertyId, month: MONTH }))
        .status,
    ).toBe(403);
  });
});

let exportCsv: { id: string; fileHash: string };

describe('Exports (EX-50)', () => {
  it('exports CSV: file stored, recorded with totals and hash, identical line by line to the entries', async () => {
    const r = ok(
      await acc('post', P, tokAccountant, '/exports').send({
        propertyId: P.propertyId,
        month: MONTH,
      }),
      201,
    ).body;
    expect(r.url).toMatch(/^https:\/\/files\.test\//);
    expect(r.fileName).toMatch(/^ecritures-.+-2026-10-GENERIC\.csv$/);
    const body = [...stored.entries()].find(([k]) => k.endsWith(r.fileName))![1];
    expect(createHash('sha256').update(body).digest('hex')).toBe(r.fileHash);
    const e = ok(
      await acc('get', P, tokManager, '/entries').query({
        propertyId: P.propertyId,
        month: MONTH,
        limit: 1000,
      }),
    ).body;
    type L = {
      account: string;
      aux: string;
      label: string;
      debit: number;
      credit: number;
      analytic: string;
    };
    const expected = (
      e.entries as { journal: string; date: string; piece: string; reference: string; lines: L[] }[]
    ).flatMap((x) =>
      x.lines.map((l) =>
        [
          x.journal,
          x.date,
          x.piece,
          l.account,
          l.aux,
          l.label,
          l.debit,
          l.credit,
          x.reference,
          l.analytic,
        ].join(';'),
      ),
    );
    const rows = body
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .split('\r\n')
      .filter(Boolean);
    expect(rows.slice(1)).toEqual(expected);
    expect(r.totalDebit).toBe(e.totals.debit);
    expect(r.lineCount).toBe(expected.length);
    exportCsv = r;
    const hist = ok(await acc('get', P, tokManager, '/exports').query({ propertyId: P.propertyId }))
      .body.items;
    expect(hist[0]).toMatchObject({
      id: r.id,
      profile: 'GENERIC',
      format: 'CSV',
      fileHash: r.fileHash,
      author: expect.any(String),
    });
  });

  it('exports Excel (Sage 100 profile): rows identical to the profile rows', async () => {
    const r = ok(
      await acc('post', P, tokAccountant, '/exports').send({
        propertyId: P.propertyId,
        month: MONTH,
        profile: 'SAGE100',
        format: 'XLSX',
        journals: ['VT'],
      }),
      201,
    ).body;
    const body = [...stored.entries()].find(([k]) => k.endsWith(r.fileName))![1];
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(body as never);
    const ws = wb.getWorksheet('Écritures')!;
    const prev = ok(
      await acc('get', P, tokManager, `/exports/${r.id}/preview`).query({ limit: 500 }),
    ).body;
    expect(prev.matches).toBe(true);
    expect(ws.rowCount).toBe(prev.rowCount + 1);
    (prev.rows as string[][]).forEach((row, i) => {
      const cells = (ws.getRow(i + 2).values as unknown[])
        .slice(1)
        .map((c) => (c === undefined || c === null ? '' : String(c)));
      while (cells.length < row.length) cells.push('');
      expect(cells).toEqual(row);
      expect(row[0]).toBe('VT');
    });
    // Deterministic file: a second export gives the same bytes.
    const again = ok(
      await acc('post', P, tokAccountant, '/exports').send({
        propertyId: P.propertyId,
        month: MONTH,
        profile: 'SAGE100',
        format: 'XLSX',
        journals: ['VT'],
      }),
      201,
    ).body;
    expect(again.fileHash).toBe(r.fileHash);
  });

  it('refuses the export to a manager (read only)', async () => {
    expect(
      (
        await acc('post', P, tokManager, '/exports').send({
          propertyId: P.propertyId,
          month: MONTH,
        })
      ).status,
    ).toBe(403);
  });

  it('Standard plan: export refused with 402, closing allowed', async () => {
    const x = await acc('post', S, tokS, '/exports').send({
      propertyId: S.propertyId,
      month: MONTH,
    });
    expect(x.status).toBe(402);
    expect(x.body.code).toBe('FEATURE_NOT_IN_PLAN');
    await env.services.admin.property.update({
      where: { id: S.propertyId },
      data: { closedThroughDate: day('2026-10-31') },
    });
    const c = ok(
      await acc('post', S, tokS, '/closings').send({ propertyId: S.propertyId, month: MONTH }),
      201,
    ).body;
    expect(c).toMatchObject({ month: MONTH, action: 'CLOSE', revision: 1, entryCount: 0 });
  });
});

describe('Monthly closing (EX-55)', () => {
  it('refuses the closing while a day is not audited or a cash session is open', async () => {
    const chk = ok(
      await acc('get', P, tokManager, '/closings/check').query({
        propertyId: P.propertyId,
        month: MONTH,
      }),
    ).body;
    expect(chk.ok).toBe(false);
    const failed = (chk.checks as { key: string; ok: boolean; items: unknown[] }[]).filter(
      (c) => !c.ok,
    );
    expect(failed.map((c) => c.key).sort()).toEqual(['CASH_SESSIONS', 'DAYS_AUDITED']);
    expect(failed.find((c) => c.key === 'DAYS_AUDITED')!.items).toEqual(['2026-10-15']);
    const r = await acc('post', P, tokAccountant, '/closings').send({
      propertyId: P.propertyId,
      month: MONTH,
    });
    expect(r.status).toBe(409);
    expect(r.body.meta.reason).toBe('CLOSING_CHECKS_FAILED');
    expect(
      (
        await acc('post', P, tokManager, '/closings').send({
          propertyId: P.propertyId,
          month: MONTH,
        })
      ).status,
    ).toBe(403);
  });

  it('closes the month once audited and the cash session closed (variance posted)', async () => {
    const { admin } = env.services;
    await admin.nightAudit.create({
      data: {
        tenantId: P.tenantId,
        propertyId: P.propertyId,
        businessDate: day('2026-10-15'),
        status: 'COMPLETED',
        completedAt: new Date(),
        lockedAt: new Date(),
      },
    });
    await admin.cashSession.update({
      where: { id: seeded.sessionId },
      data: {
        closedAt: new Date('2026-10-31T18:00:00Z'),
        expectedAmount: 30_000n,
        countedAmount: 29_500n,
        variance: -500n,
        expected: [],
        counted: [],
      },
    });
    const c = ok(
      await acc('post', P, tokAccountant, '/closings').send({
        propertyId: P.propertyId,
        month: MONTH,
      }),
      201,
    ).body;
    expect(c).toMatchObject({ action: 'CLOSE', revision: 1 });
    expect(c.totalDebit).toBe(c.totalCredit);
    const e = ok(
      await acc('get', P, tokManager, '/entries').query({ propertyId: P.propertyId, month: MONTH }),
    ).body;
    expect(e).toMatchObject({ status: 'CLOSED', source: 'FROZEN', intact: true });
    expect(
      (e.balance as { account: string; debit: number }[]).find((b) => b.account === '658')?.debit,
    ).toBe(500);
    const list = ok(
      await acc('get', P, tokManager, '/closings').query({ propertyId: P.propertyId }),
    ).body;
    expect(list.items.find((i: { month: string }) => i.month === MONTH).status).toBe('CLOSED');
  });

  it('re-exports a closed month identically even after a mapping change (frozen parameters)', async () => {
    const first = ok(
      await acc('post', P, tokAccountant, '/exports').send({
        propertyId: P.propertyId,
        month: MONTH,
      }),
      201,
    ).body;
    ok(
      await acc('put', P, tokAccountant, '/mappings').send({
        kind: 'DEPARTMENT',
        key: 'SPA',
        accountId: r7061,
      }),
    );
    const again = ok(
      await acc('post', P, tokAccountant, '/exports').send({
        propertyId: P.propertyId,
        month: MONTH,
      }),
      201,
    ).body;
    expect(again.fileHash).toBe(first.fileHash);
    expect(again.frozen).toBe(true);
    // The cash variance posted since the first export is in the closed month's file.
    expect(first.fileHash).not.toBe(exportCsv.fileHash);
  });

  it('locks the period: SQL trigger and 409 PERIOD_CLOSED on charge, payment and invoice', async () => {
    const { admin } = env.services;
    await expect(
      admin.folioLine.create({
        data: {
          tenantId: P.tenantId,
          propertyId: P.propertyId,
          folioId: seeded.f1,
          businessDate: day('2026-10-20'),
          type: 'EXTRA',
          departmentCode: 'RES',
          label: 'late',
          unitAmount: 1n,
          amount: 1n,
        },
      }),
    ).rejects.toThrow(/closed|clôtur|period/i);
    // An open folio settled in November, invoiced while the business date points into October.
    const t = { tenantId: P.tenantId, propertyId: P.propertyId };
    const f3 = await admin.folio.create({ data: { ...t, kind: 'OTHER', number: `F-${P.slug}-3` } });
    await admin.folioLine.create({
      data: {
        ...t,
        folioId: f3.id,
        businessDate: day('2026-11-05'),
        type: 'EXTRA',
        departmentCode: 'RES',
        label: 'Dîner',
        unitAmount: 4_000n,
        amount: 4_000n,
      },
    });
    await admin.folioPayment.create({
      data: {
        ...t,
        folioId: f3.id,
        businessDate: day('2026-11-05'),
        method: 'CARD',
        amount: 4_000n,
        receiptNumber: `REC-${++rec}`,
      },
    });
    const company = await admin.company.findFirstOrThrow({ where: { tenantId: P.tenantId } });
    await admin.property.update({
      where: { id: P.propertyId },
      data: { businessDate: day('2026-10-20') },
    });
    try {
      const charge = await api('post', P, tokP, `/folios/${seeded.f1}/charges`).send({
        amount: 1_000,
        label: 'Bar',
        departmentCode: 'RES',
      });
      expect(charge.status, JSON.stringify(charge.body)).toBe(409);
      expect(charge.body.meta.reason).toBe('PERIOD_CLOSED');
      const pay = await api('post', P, tokP, `/folios/${seeded.f1}/payments`).send({
        method: 'BANK_TRANSFER',
        amount: 1_000,
      });
      expect(pay.status, JSON.stringify(pay.body)).toBe(409);
      expect(pay.body.meta.reason).toBe('PERIOD_CLOSED');
      const inv = await api('post', P, tokP, '/invoices').send({
        folioId: f3.id,
        customer: { type: 'company', companyId: company.id },
      });
      expect(inv.status, JSON.stringify(inv.body)).toBe(409);
      expect(inv.body.meta.reason).toBe('PERIOD_CLOSED');
    } finally {
      await admin.property.update({
        where: { id: P.propertyId },
        data: { businessDate: day('2026-11-12') },
      });
    }
  });

  it('closings and exports are append-only', async () => {
    const { admin } = env.services;
    const c = await admin.periodClosing.findFirstOrThrow({ where: { propertyId: P.propertyId } });
    await expect(
      admin.periodClosing.update({ where: { id: c.id }, data: { reason: 'x' } }),
    ).rejects.toThrow();
    const x = await admin.accountingExport.findFirstOrThrow({
      where: { propertyId: P.propertyId },
    });
    await expect(admin.accountingExport.delete({ where: { id: x.id } })).rejects.toThrow();
  });

  it('reopens only with accounting.reopen and a motive, audited; then closes again', async () => {
    const body = {
      propertyId: P.propertyId,
      month: MONTH,
      reason: 'Correction facture fournisseur oubliée',
    };
    expect((await acc('post', P, tokAccountant, '/closings/reopen').send(body)).status).toBe(403);
    expect(
      (await acc('post', P, tokP, '/closings/reopen').send({ ...body, reason: 'court' })).status,
    ).toBe(422);
    const r = ok(await acc('post', P, tokP, '/closings/reopen').send(body), 201).body;
    expect(r).toMatchObject({ action: 'REOPEN', revision: 2, reason: body.reason });
    let audit: { action: string }[] = [];
    for (let i = 0; i < 20 && !audit.length; i++) {
      audit = await env.services.admin.auditLog.findMany({
        where: { tenantId: P.tenantId, action: 'accounting.period.reopen' },
      });
      if (!audit.length) await new Promise((res) => setTimeout(res, 50));
    }
    expect(audit).toHaveLength(1);
    const e = ok(
      await acc('get', P, tokManager, '/entries').query({ propertyId: P.propertyId, month: MONTH }),
    ).body;
    expect(e.status).toBe('OPEN');
    const again = ok(
      await acc('post', P, tokAccountant, '/closings').send({
        propertyId: P.propertyId,
        month: MONTH,
      }),
      201,
    ).body;
    expect(again.revision).toBe(3);
  });
});

describe('Tenant isolation', () => {
  it('another tenant sees neither the property, the exports nor the closings of P', async () => {
    const q = { propertyId: P.propertyId, month: MONTH };
    expect([403, 404]).toContain((await acc('get', O, tokO, '/entries').query(q)).status);
    expect([403, 404]).toContain((await acc('post', O, tokO, '/exports').send(q)).status);
    expect([403, 404]).toContain((await acc('post', O, tokO, '/closings').send(q)).status);
    expect((await acc('get', O, tokO, `/exports/${exportCsv.id}/download`)).status).toBe(404);
    // P's token on O's host is refused too.
    expect([401, 403]).toContain((await acc('get', O, tokP, '/accounts')).status);
    const own = ok(await acc('get', O, tokO, '/accounts')).body.items;
    expect(own).toEqual([]);
  });
});
