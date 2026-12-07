/**
 * Loads the accounting sources of one property and period (L22a). Business dates are the dates
 * of activity (night audit); time-stamped facts (cash session closings, cash movements, goods
 * receipts) are dated in the property's time zone. Every query filters on the property: the same
 * loader runs on the tenant client (RLS) and on the admin client of the seed.
 */
import type { TransactionClient } from '../clients.js';
import { goesToAdvances, type AccountingSources, type RevenueRecognition, type SrcDocument } from './engine.js';

type Db = Pick<
  TransactionClient,
  | 'invoice'
  | 'folioLine'
  | 'folioPayment'
  | 'folio'
  | 'cashSession'
  | 'cashMovement'
  | 'goodsReceipt'
  | 'stockMovement'
  | 'department'
  | 'tax'
  | 'company'
  | 'supplier'
>;

/** Automatic cash movements of a payment's change (part of the payment, not a cash movement). */
export const CHANGE_REASON_PREFIXES = ['Rendu de monnaie — paiement ', 'Annulation du rendu — paiement '];
const GOODS_RECEIPT_LINE_SOURCE = 'goods_receipt_line';
const COUNTED = ['CONFIRMED', 'REVERSED'] as const;

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const dayDate = (d: string) => new Date(`${d}T00:00:00.000Z`);

export function addDays(day: string, n: number): string {
  return isoDay(new Date(dayDate(day).getTime() + n * 86_400_000));
}

/** Local calendar day of an instant in a time zone. */
export function localDay(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** Local midnight of `day` in `timeZone`, as an instant. */
export function zonedMidnight(day: string, timeZone: string): Date {
  const utc = dayDate(day);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(utc);
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second'));
  return new Date(utc.getTime() - (asUtc - utc.getTime()));
}

const byDateId = <T extends { date: string; id: string }>(a: T, b: T) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function lineIdsOf(totals: unknown): string[] {
  const ids = (totals as { lineIds?: unknown } | null)?.lineIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
}

/** round(milli × unit / 1000), half away from zero. */
function milliTimes(milli: bigint, unit: bigint): bigint {
  const x = milli * unit;
  const neg = x < 0n;
  const a = neg ? -x : x;
  const q = (2n * a + 1000n) / 2000n;
  return neg ? -q : q;
}

const milliOf = (qty: { toString(): string }) => {
  const [i = '0', f = ''] = qty.toString().split('.');
  const neg = i.startsWith('-');
  const v = BigInt(i.replace('-', '')) * 1000n + BigInt((f + '000').slice(0, 3));
  return neg ? -v : v;
};

export async function loadAccountingSources(
  db: Db,
  input: {
    propertyId: string;
    from: string;
    to: string;
    timezone: string;
    recognition: RevenueRecognition;
  },
): Promise<AccountingSources> {
  const { propertyId, from, to, timezone } = input;
  const range = { gte: dayDate(from), lte: dayDate(to) };
  const instants = { gte: zonedMidnight(from, timezone), lt: zonedMidnight(addDays(to, 1), timezone) };

  const docs = await db.invoice.findMany({
    where: { propertyId, issueDate: range },
    select: { id: true, number: true, kind: true, folioId: true, issueDate: true, createdAt: true, totals: true },
  });
  const documents: SrcDocument[] = docs
    .map((d) => ({
      id: d.id,
      number: d.number,
      kind: d.kind,
      folioId: d.folioId,
      date: isoDay(d.issueDate),
      createdAt: d.createdAt.toISOString(),
      lineIds: lineIdsOf(d.totals),
    }))
    .sort(byDateId);

  const lineSelect = {
    id: true,
    folioId: true,
    businessDate: true,
    type: true,
    departmentCode: true,
    amount: true,
    sourceType: true,
  } as const;
  const lineRows =
    input.recognition === 'INVOICE'
      ? await db.folioLine.findMany({
          where: { propertyId, id: { in: [...new Set(documents.flatMap((d) => d.lineIds))] } },
          select: lineSelect,
        })
      : await db.folioLine.findMany({ where: { propertyId, businessDate: range }, select: lineSelect });
  const lines = lineRows
    .map((l) => ({
      id: l.id,
      folioId: l.folioId,
      date: isoDay(l.businessDate),
      type: l.type,
      dept: l.departmentCode,
      amount: l.amount,
      sourceType: l.sourceType,
    }))
    .sort(byDateId);

  const payRows = await db.folioPayment.findMany({
    where: { propertyId, businessDate: range, status: { in: [...COUNTED] } },
    select: {
      id: true,
      folioId: true,
      businessDate: true,
      method: true,
      amount: true,
      isDeposit: true,
      receiptNumber: true,
      reversalOf: { select: { id: true } },
    },
  });
  // City-ledger transfers: the company account folio holds a line pointing to the guest payment.
  const ledgerIds = payRows
    .filter((p) => p.method === 'CITY_LEDGER')
    .flatMap((p) => [p.id, ...(p.reversalOf ? [p.reversalOf.id] : [])]);
  const transfers = ledgerIds.length
    ? await db.folioLine.findMany({
        where: { propertyId, sourceType: 'city_ledger_transfer', sourceId: { in: ledgerIds } },
        select: { sourceId: true, folio: { select: { companyId: true } } },
      })
    : [];
  const companyOfPayment = new Map(transfers.map((t) => [t.sourceId!, t.folio.companyId]));
  const payments = payRows
    .map((p) => ({
      id: p.id,
      folioId: p.folioId,
      date: isoDay(p.businessDate),
      method: p.method,
      amount: p.amount,
      isDeposit: p.isDeposit,
      receipt: p.receiptNumber,
      reversalOfId: p.reversalOf?.id ?? null,
      companyId:
        p.method === 'CITY_LEDGER'
          ? (companyOfPayment.get(p.id) ?? (p.reversalOf ? companyOfPayment.get(p.reversalOf.id) : null) ?? null)
          : null,
    }))
    .sort(byDateId);

  // Deposit transfers: every invoice and deposit of the invoiced folios (any date).
  const invoicedFolios = [...new Set(documents.filter((d) => d.kind !== 'CREDIT_NOTE').map((d) => d.folioId))];
  const folioInvoices = invoicedFolios.length
    ? (
        await db.invoice.findMany({
          where: { propertyId, folioId: { in: invoicedFolios }, kind: { not: 'CREDIT_NOTE' } },
          select: { id: true, number: true, kind: true, folioId: true, issueDate: true, createdAt: true },
        })
      )
        .map((d) => ({
          id: d.id,
          number: d.number,
          kind: d.kind,
          folioId: d.folioId,
          date: isoDay(d.issueDate),
          createdAt: d.createdAt.toISOString(),
          lineIds: [],
        }))
        .sort(byDateId)
    : [];
  const deposits = invoicedFolios.length
    ? (
        await db.folioPayment.findMany({
          where: { propertyId, folioId: { in: invoicedFolios }, isDeposit: true, status: { in: [...COUNTED] } },
          select: { id: true, folioId: true, businessDate: true, amount: true, method: true, isDeposit: true },
        })
      )
        .filter((d) => goesToAdvances(d))
        .map((d) => ({ id: d.id, folioId: d.folioId, date: isoDay(d.businessDate), amount: d.amount }))
        .sort(byDateId)
        .map(({ folioId, date, amount }) => ({ folioId, date, amount }))
    : [];

  const folioIds = [...new Set([...lines.map((l) => l.folioId), ...documents.map((d) => d.folioId), ...payments.map((p) => p.folioId)])];
  const folioRows = folioIds.length
    ? await db.folio.findMany({
        where: { propertyId, id: { in: folioIds } },
        select: { id: true, number: true, kind: true, companyId: true },
      })
    : [];
  const folios = Object.fromEntries(folioRows.map((f) => [f.id, f]));

  const sessions = await db.cashSession.findMany({
    where: { propertyId, closedAt: instants, variance: { not: 0n } },
    select: { id: true, closedAt: true, variance: true, user: { select: { name: true } } },
  });
  const cashVariances = sessions
    .map((s) => {
      const date = localDay(s.closedAt!, timezone);
      return { id: s.id, sessionId: s.id, date, amount: s.variance ?? 0n, label: `${s.user.name} ${date}` };
    })
    .sort(byDateId)
    .map(({ sessionId, date, amount, label }) => ({ sessionId, date, amount, label }));

  const moves = await db.cashMovement.findMany({
    where: {
      cashSession: { propertyId },
      createdAt: instants,
      NOT: CHANGE_REASON_PREFIXES.map((p) => ({ reason: { startsWith: p } })),
    },
    select: { id: true, createdAt: true, type: true, amount: true, reason: true },
  });
  const cashMovements = moves
    .map((m) => ({ id: m.id, date: localDay(m.createdAt, timezone), type: m.type, amount: m.amount, reason: m.reason }))
    .sort(byDateId);

  const grs = await db.goodsReceipt.findMany({
    where: { purchaseOrder: { propertyId }, receivedAt: instants },
    select: {
      id: true,
      receivedAt: true,
      reference: true,
      purchaseOrder: { select: { number: true, supplierId: true } },
      goodsReceiptLines: { select: { id: true, qty: true, unitCost: true } },
    },
  });
  const grLineIds = grs.flatMap((g) => g.goodsReceiptLines.map((l) => l.id));
  const valued = grLineIds.length
    ? await db.stockMovement.findMany({
        where: { sourceType: GOODS_RECEIPT_LINE_SOURCE, sourceId: { in: grLineIds }, reversalOfId: null },
        select: { sourceId: true, totalCost: true },
      })
    : [];
  const costOf = new Map<string, bigint>();
  for (const v of valued)
    if (v.sourceId && v.totalCost !== null) costOf.set(v.sourceId, (costOf.get(v.sourceId) ?? 0n) + v.totalCost);
  const receipts = grs
    .map((g) => ({
      id: g.id,
      date: localDay(g.receivedAt, timezone),
      number: g.purchaseOrder.number,
      reference: g.reference,
      supplierId: g.purchaseOrder.supplierId,
      amount: g.goodsReceiptLines.reduce(
        (t, l) => t + (costOf.get(l.id) ?? milliTimes(milliOf(l.qty), l.unitCost)),
        0n,
      ),
    }))
    .sort(byDateId);

  const companyIds = [
    ...new Set([
      ...folioRows.map((f) => f.companyId).filter((x): x is string => !!x),
      ...payments.map((p) => p.companyId).filter((x): x is string => !!x),
    ]),
  ];
  const supplierIds = [...new Set(receipts.map((r) => r.supplierId))];
  const [departments, taxes, companies, suppliers] = await Promise.all([
    db.department.findMany({ where: { propertyId }, select: { code: true, name: true } }),
    db.tax.findMany({ where: { propertyId }, select: { code: true, name: true } }),
    companyIds.length
      ? db.company.findMany({ where: { id: { in: companyIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    supplierIds.length
      ? db.supplier.findMany({ where: { id: { in: supplierIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
  ]);

  return {
    propertyId,
    from,
    to,
    folios,
    lines,
    documents,
    folioInvoices,
    deposits,
    payments,
    cashVariances,
    cashMovements,
    receipts,
    names: {
      departments: Object.fromEntries(departments.map((d) => [d.code, d.name])),
      taxes: Object.fromEntries(taxes.map((t) => [t.code, t.name])),
      companies: Object.fromEntries(companies.map((c) => [c.id, c.name])),
      suppliers: Object.fromEntries(suppliers.map((s) => [s.id, s.name])),
    },
  };
}
