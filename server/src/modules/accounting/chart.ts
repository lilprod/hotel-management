/**
 * Chart of accounts and mappings (L22a): SYSCOHADA accounts of the tenant, mappings (department,
 * payment method, tax, company, supplier, other) at tenant level with property overrides, and the
 * list of expected keys with what is missing.
 */
import { accounting, type AccountMappingKind } from '@hm/database';
import type { z } from 'zod';
import { invalid, must } from '../property/common.js';
import { loadProperty, monthRange, periodEntries, type Ctx } from './common.js';
import type { accountBody, accountPatch, mappingBody, mappingDelete } from './schemas.js';

type AccountRow = Awaited<ReturnType<Ctx['db']['ledgerAccount']['findFirstOrThrow']>>;

const toAccount = (a: AccountRow, used = 0) => ({
  id: a.id,
  code: a.code,
  name: a.name,
  accountClass: a.accountClass,
  journalCode: a.journalCode,
  toConfirm: a.toConfirm,
  description: a.description,
  isActive: a.isActive,
  mappings: used,
});

export async function listAccounts(ctx: Ctx) {
  const [rows, counts] = await Promise.all([
    ctx.db.ledgerAccount.findMany({ where: { deletedAt: null }, orderBy: { code: 'asc' } }),
    ctx.db.accountMapping.groupBy({ by: ['ledgerAccountId'], _count: { _all: true } }),
  ]);
  const used = new Map(counts.map((c) => [c.ledgerAccountId, c._count._all]));
  return { items: rows.map((a) => toAccount(a, used.get(a.id) ?? 0)) };
}

export async function createAccount(ctx: Ctx, input: z.infer<typeof accountBody>) {
  const dup = await ctx.db.ledgerAccount.findFirst({ where: { code: input.code } });
  if (dup) throw invalid('code', 'This account already exists', 'DUPLICATE');
  const a = await ctx.db.ledgerAccount.create({
    data: {
      tenantId: ctx.tenantId,
      code: input.code,
      name: input.name,
      accountClass: input.code[0] ?? null,
      journalCode: input.journalCode ?? null,
      toConfirm: input.toConfirm ?? false,
      description: input.description ?? null,
    },
  });
  await ctx.audit({
    action: 'accounting.account.create',
    entity: 'ledger_account',
    entityId: a.id,
    after: toAccount(a),
  });
  return toAccount(a);
}

export async function updateAccount(ctx: Ctx, id: string, input: z.infer<typeof accountPatch>) {
  const before = must(
    await ctx.db.ledgerAccount.findFirst({ where: { id, deletedAt: null } }),
    'Account',
  );
  const a = await ctx.db.ledgerAccount.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.journalCode !== undefined ? { journalCode: input.journalCode } : {}),
      ...(input.toConfirm !== undefined ? { toConfirm: input.toConfirm } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    },
  });
  await ctx.audit({
    action: 'accounting.account.update',
    entity: 'ledger_account',
    entityId: id,
    before: toAccount(before),
    after: toAccount(a),
  });
  return toAccount(a);
}

/** Default SYSCOHADA chart and tenant-level mappings (missing ones only). */
export async function initDefaults(ctx: Ctx) {
  const out = await ctx.db.$transaction((tx) =>
    accounting.ensureDefaultChart(tx, ctx.tenantId, ctx.actorId),
  );
  await ctx.audit({
    action: 'accounting.chart.defaults',
    entity: 'ledger_account',
    after: { ...out },
  });
  return out;
}

// ───────────────────────────── mappings ─────────────────────────────

export interface MappingRow {
  kind: AccountMappingKind;
  key: string;
  label: string;
  mapping: {
    id: string;
    level: 'TENANT' | 'PROPERTY';
    accountId: string;
    code: string;
    name: string;
    auxiliary: string | null;
  } | null;
  /** Needed by the entries of the requested month and not mapped (blocks export and closing). */
  blocking: boolean;
}

const KINDS: AccountMappingKind[] = [
  'DEPARTMENT',
  'TAX',
  'PAYMENT_METHOD',
  'COMPANY',
  'SUPPLIER',
  'OTHER',
];

export async function listMappings(
  ctx: Ctx,
  q: { propertyId: string; month?: string | undefined },
) {
  const prop = await loadProperty(ctx, q.propertyId);
  const since = new Date(Date.now() - 400 * 86_400_000);
  const [maps, depts, usedDepts, taxes, companies, suppliers] = await Promise.all([
    ctx.db.accountMapping.findMany({
      where: { OR: [{ propertyId: null }, { propertyId: prop.id }] },
      include: {
        ledgerAccount: {
          select: { id: true, code: true, name: true, isActive: true, deletedAt: true },
        },
      },
    }),
    ctx.db.department.findMany({
      where: { propertyId: prop.id, deletedAt: null },
      select: { code: true, name: true },
    }),
    ctx.db.folioLine.groupBy({
      by: ['type', 'departmentCode'],
      where: { propertyId: prop.id, businessDate: { gte: since } },
    }),
    ctx.db.tax.findMany({
      where: { propertyId: prop.id, deletedAt: null },
      select: { code: true, name: true },
    }),
    ctx.db.company.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }),
    ctx.db.supplier.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }),
  ]);
  const labels: Record<AccountMappingKind, Map<string, string>> = {
    DEPARTMENT: new Map(),
    TAX: new Map(),
    PAYMENT_METHOD: new Map(
      accounting.MAPPED_PAYMENT_METHODS.map((m) => [m, accounting.PAYMENT_LABELS[m] ?? m]),
    ),
    COMPANY: new Map(companies.map((c) => [c.id, c.name])),
    SUPPLIER: new Map(suppliers.map((s) => [s.id, s.name])),
    OTHER: new Map(accounting.OTHER_MAPPING_KEYS.map((k) => [k, accounting.OTHER_LABELS[k]])),
  };
  for (const d of depts) labels.DEPARTMENT.set(d.code, d.name);
  for (const u of usedDepts) {
    const code = u.departmentCode;
    if (!code || code === 'CITY_LEDGER') continue;
    if (u.type === 'TAX') {
      if (!labels.TAX.has(code)) labels.TAX.set(code, code);
    } else if (!labels.DEPARTMENT.has(code))
      labels.DEPARTMENT.set(code, accounting.DEPARTMENT_LABELS[code] ?? code);
  }
  for (const t of taxes) labels.TAX.set(t.code, t.name);
  if (!labels.DEPARTMENT.has('ROOM'))
    labels.DEPARTMENT.set('ROOM', accounting.DEPARTMENT_LABELS.ROOM!);

  const byKey = new Map<string, MappingRow['mapping']>();
  // Tenant level first, then the property overrides.
  for (const m of [...maps].sort(
    (a, b) => Number(a.propertyId !== null) - Number(b.propertyId !== null),
  )) {
    const acc = m.ledgerAccount;
    if (!acc.isActive || acc.deletedAt) continue;
    if (!labels[m.kind].has(m.key)) labels[m.kind].set(m.key, m.key);
    byKey.set(`${m.kind}:${m.key}`, {
      id: m.id,
      level: m.propertyId ? 'PROPERTY' : 'TENANT',
      accountId: acc.id,
      code: acc.code,
      name: acc.name,
      auxiliary: m.auxiliary,
    });
  }
  let blocking = new Set<string>();
  if (q.month) {
    const pe = await periodEntries(ctx, prop, monthRange(q.month).month);
    blocking = new Set(pe.result.missing.map((m) => `${m.kind}:${m.key}`));
    for (const m of pe.result.missing)
      if (!labels[m.kind].has(m.key)) labels[m.kind].set(m.key, m.label);
  }
  const rows: MappingRow[] = [];
  for (const kind of KINDS)
    for (const [key, label] of [...labels[kind]].sort((a, b) => a[1].localeCompare(b[1], 'fr'))) {
      const mapping = byKey.get(`${kind}:${key}`) ?? null;
      const needsAux = kind === 'COMPANY' || kind === 'SUPPLIER';
      rows.push({
        kind,
        key,
        label,
        mapping: mapping && (!needsAux || mapping.auxiliary) ? mapping : null,
        blocking: blocking.has(`${kind}:${key}`),
      });
    }
  return {
    items: rows,
    missing: rows.filter((r) => !r.mapping).length,
    blocking: rows.filter((r) => r.blocking).length,
  };
}

function checkKey(kind: AccountMappingKind, key: string) {
  const ok =
    kind === 'PAYMENT_METHOD'
      ? (accounting.MAPPED_PAYMENT_METHODS as readonly string[]).includes(key)
      : kind === 'OTHER'
        ? (accounting.OTHER_MAPPING_KEYS as readonly string[]).includes(key)
        : kind === 'COMPANY' || kind === 'SUPPLIER'
          ? /^[0-9a-f-]{36}$/i.test(key)
          : /^[A-Za-z0-9_-]{1,40}$/.test(key);
  if (!ok) throw invalid('key', `Unknown ${kind} key`, 'BAD_KEY');
}

export async function upsertMapping(ctx: Ctx, input: z.infer<typeof mappingBody>) {
  checkKey(input.kind, input.key);
  if (input.propertyId) await loadProperty(ctx, input.propertyId);
  const needsAux = input.kind === 'COMPANY' || input.kind === 'SUPPLIER';
  if (needsAux && !input.auxiliary)
    throw invalid('auxiliary', 'An auxiliary account is required', 'required');
  if (input.kind === 'COMPANY')
    must(await ctx.db.company.findFirst({ where: { id: input.key, deletedAt: null } }), 'Company');
  if (input.kind === 'SUPPLIER')
    must(
      await ctx.db.supplier.findFirst({ where: { id: input.key, deletedAt: null } }),
      'Supplier',
    );
  const account = must(
    await ctx.db.ledgerAccount.findFirst({
      where: { id: input.accountId, deletedAt: null, isActive: true },
    }),
    'Account',
  );
  const propertyId = input.propertyId ?? null;
  const data = {
    ledgerAccountId: account.id,
    auxiliary: needsAux ? (input.auxiliary ?? null) : null,
    updatedBy: ctx.actorId,
  };
  const row = await ctx.db.$transaction(async (tx) => {
    const existing = await tx.accountMapping.findFirst({
      where: { propertyId, kind: input.kind, key: input.key },
    });
    return existing
      ? tx.accountMapping.update({ where: { id: existing.id }, data })
      : tx.accountMapping.create({
          data: { tenantId: ctx.tenantId, propertyId, kind: input.kind, key: input.key, ...data },
        });
  });
  await ctx.audit({
    action: 'accounting.mapping.set',
    entity: 'account_mapping',
    entityId: row.id,
    after: {
      kind: row.kind,
      key: row.key,
      propertyId,
      account: account.code,
      auxiliary: row.auxiliary,
    },
  });
  return {
    id: row.id,
    kind: row.kind,
    key: row.key,
    propertyId,
    accountId: account.id,
    code: account.code,
    auxiliary: row.auxiliary,
  };
}

export async function deleteMapping(ctx: Ctx, input: z.infer<typeof mappingDelete>) {
  const propertyId = input.propertyId ?? null;
  if (propertyId) await loadProperty(ctx, propertyId);
  const row = must(
    await ctx.db.accountMapping.findFirst({
      where: { propertyId, kind: input.kind, key: input.key },
    }),
    'Mapping',
  );
  await ctx.db.accountMapping.delete({ where: { id: row.id } });
  await ctx.audit({
    action: 'accounting.mapping.delete',
    entity: 'account_mapping',
    entityId: row.id,
    before: { kind: row.kind, key: row.key, propertyId },
  });
  return { deleted: true };
}
