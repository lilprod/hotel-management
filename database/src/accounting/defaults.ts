import type { TransactionClient } from '../clients.js';
import {
  DEFAULT_CHART,
  DEFAULT_DEPARTMENT_MAPPINGS,
  DEFAULT_OTHER_MAPPINGS,
  DEFAULT_PAYMENT_MAPPINGS,
  defaultAuxiliary,
  defaultTaxAccount,
} from './chart.js';

type Db = Pick<
  TransactionClient,
  'ledgerAccount' | 'accountMapping' | 'department' | 'tax' | 'company' | 'supplier'
>;

export interface DefaultChartResult {
  accounts: number;
  mappings: number;
}

/**
 * Creates what is missing of the default SYSCOHADA chart and the tenant-level mappings (payment
 * methods, other keys, known departments, taxes by type, companies 411 and suppliers 401 with a
 * default auxiliary). Never changes an existing account or mapping: idempotent, safe to replay.
 * Works with the tenant client (RLS) and the admin client (explicit tenant filter).
 */
export async function ensureDefaultChart(db: Db, tenantId: string, actorId: string | null = null): Promise<DefaultChartResult> {
  const out = { accounts: 0, mappings: 0 };
  const existing = new Map(
    (await db.ledgerAccount.findMany({ where: { tenantId }, select: { id: true, code: true } })).map((a) => [a.code, a.id]),
  );
  for (const a of DEFAULT_CHART) {
    if (existing.has(a.code)) continue;
    const row = await db.ledgerAccount.create({
      data: {
        tenantId,
        code: a.code,
        name: a.name,
        accountClass: a.accountClass,
        journalCode: a.journalCode ?? null,
        toConfirm: a.toConfirm ?? false,
        description: a.description ?? null,
      },
      select: { id: true },
    });
    existing.set(a.code, row.id);
    out.accounts += 1;
  }
  const mapped = new Set(
    (
      await db.accountMapping.findMany({ where: { tenantId, propertyId: null }, select: { kind: true, key: true } })
    ).map((m) => `${m.kind}:${m.key}`),
  );
  const add = async (
    kind: 'DEPARTMENT' | 'PAYMENT_METHOD' | 'TAX' | 'OTHER' | 'COMPANY' | 'SUPPLIER',
    key: string,
    code: string,
    auxiliary: string | null = null,
  ) => {
    const ledgerAccountId = existing.get(code);
    if (!ledgerAccountId || mapped.has(`${kind}:${key}`)) return;
    await db.accountMapping.create({
      data: { tenantId, propertyId: null, kind, key, ledgerAccountId, auxiliary, updatedBy: actorId },
    });
    mapped.add(`${kind}:${key}`);
    out.mappings += 1;
  };
  for (const [k, code] of Object.entries(DEFAULT_OTHER_MAPPINGS)) await add('OTHER', k, code);
  for (const [k, code] of Object.entries(DEFAULT_PAYMENT_MAPPINGS)) await add('PAYMENT_METHOD', k, code);
  const depts = await db.department.findMany({ where: { tenantId, deletedAt: null }, select: { code: true } });
  const deptCodes = new Set([...depts.map((d) => d.code), 'ROOM', 'NO_SHOW', 'DISCOUNT', 'EXTRA', 'MINIBAR']);
  for (const code of [...deptCodes].sort()) {
    const acc = DEFAULT_DEPARTMENT_MAPPINGS[code];
    if (acc) await add('DEPARTMENT', code, acc);
  }
  const taxes = await db.tax.findMany({
    where: { tenantId, deletedAt: null },
    select: { code: true, type: true },
    orderBy: { code: 'asc' },
  });
  for (const t of taxes) await add('TAX', t.code, defaultTaxAccount(t.type));
  const companies = await db.company.findMany({
    where: { tenantId, deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  const usedAux = new Set<string>();
  const uniqueAux = (prefix: 'C' | 'F', name: string) => {
    const base = defaultAuxiliary(prefix, name);
    let aux = base;
    for (let i = 2; usedAux.has(aux); i++) aux = `${base.slice(0, 8)}${i}`;
    usedAux.add(aux);
    return aux;
  };
  for (const c of companies) await add('COMPANY', c.id, '411', uniqueAux('C', c.name));
  const suppliers = await db.supplier.findMany({
    where: { tenantId, deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  for (const s of suppliers) await add('SUPPLIER', s.id, '401', uniqueAux('F', s.name));
  return out;
}
