import type { AdminClient, Prisma, TransactionClient } from '../src/index.js';
import * as accounting from '../src/accounting/index.js';
import { seedId, silentLog, type Logger } from './common.js';
import { JESS_SLUG } from './demo-jess.js';
import { KPALIME_SLUG } from './demo-kpalime.js';
import { LOME_SLUG } from './demo-lome.js';

/**
 * Accounting demo (L22a): SYSCOHADA chart and complete mappings for the three hotels; for
 * Hôtel 2 Février (Premium) and Jess Hôtel (Medium), a month of finance activity in the month
 * before the business date (stays with VAT and tourist tax, deposits, Mixx / Moov / card / cash
 * payments, a city-ledger transfer and its settlement, a loyalty-points payment, a credit note and
 * its refund, cash sessions with a shortage and an overage, a bank deposit), then that month
 * closed (frozen parameters and entries hash, computed by the same engine as the server) with a
 * Generic CSV export in the history. Kpalimé (Standard) gets the chart and the night audits of the month: closing
 * available, export reserved to Medium+. Deterministic (ids from keys, dates relative to the business date)
 * and idempotent: once the month is closed, a re-run adds nothing.
 */

interface StaySpec {
  arrival: number;
  nights: number;
  price: number;
  pax: number;
  restaurant: number[];
  method: 'CASH' | 'MIXX' | 'MOOV_MONEY' | 'CARD' | 'BANK_TRANSFER' | 'CITY_LEDGER';
  deposit?: number;
  points?: number;
  creditNote?: boolean;
}

const STAYS: StaySpec[] = [
  { arrival: 2, nights: 2, price: 35_000, pax: 2, restaurant: [12_000], method: 'CASH' },
  { arrival: 4, nights: 3, price: 45_000, pax: 1, restaurant: [], method: 'MIXX', deposit: 50_000 },
  { arrival: 6, nights: 1, price: 25_000, pax: 1, restaurant: [6_500], method: 'MOOV_MONEY' },
  { arrival: 9, nights: 2, price: 60_000, pax: 2, restaurant: [18_000, 9_000], method: 'CARD', deposit: 60_000 },
  { arrival: 12, nights: 3, price: 35_000, pax: 2, restaurant: [], method: 'CITY_LEDGER' },
  { arrival: 16, nights: 2, price: 45_000, pax: 2, restaurant: [15_000], method: 'CASH', points: 5_000, creditNote: true },
  { arrival: 20, nights: 4, price: 25_000, pax: 1, restaurant: [7_500], method: 'BANK_TRANSFER' },
  { arrival: 25, nights: 2, price: 60_000, pax: 2, restaurant: [], method: 'MIXX' },
];

const CASH_SESSIONS = [
  { day: 7, variance: -500 },
  { day: 18, variance: 1_000 },
  { day: 27, variance: 0, deposit: 100_000 },
];

const pad2 = (n: number) => String(n).padStart(2, '0');
const pad6 = (n: number) => String(n).padStart(6, '0');
const dayDate = (d: string) => new Date(`${d}T00:00:00.000Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const at = (d: string, hh: number, mm = 0) => new Date(`${d}T${pad2(hh)}:${pad2(mm)}:00.000Z`);

/** Month before the one of `d` (YYYY-MM). */
function previousMonth(d: Date): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  return `${x.getUTCFullYear()}-${pad2(x.getUTCMonth() + 1)}`;
}
function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${pad2(last)}`, last };
}

/** Gap-free counters of a property, continued from the current sequences. */
class Counters {
  private readonly next = new Map<string, number>();
  constructor(
    private readonly admin: AdminClient,
    private readonly tenantId: string,
    readonly scope: string,
  ) {}
  async take(key: string, year: number): Promise<number> {
    const k = `${key}:${year}`;
    if (!this.next.has(k)) {
      const row = await this.admin.sequence.findFirst({ where: { scope: this.scope, key, year } });
      this.next.set(k, Number(row?.nextValue ?? 1n));
    }
    const v = this.next.get(k)!;
    this.next.set(k, v + 1);
    return v;
  }
  async save() {
    for (const [k, nextValue] of this.next) {
      const [key, y] = k.split(':') as [string, string];
      const year = Number(y);
      const existing = await this.admin.sequence.findFirst({ where: { scope: this.scope, key, year } });
      if (!existing)
        await this.admin.sequence.create({
          data: {
            id: seedId(`sequence:${this.scope}:${key}:${year}`),
            tenantId: this.tenantId,
            scope: this.scope,
            key,
            year,
            nextValue: BigInt(nextValue),
          },
        });
      else if (existing.nextValue < BigInt(nextValue))
        await this.admin.sequence.update({ where: { id: existing.id }, data: { nextValue: BigInt(nextValue) } });
    }
  }
}

async function seedActivity(admin: AdminClient, slug: string, month: string, scale: number) {
  const tenantId = seedId(`tenant:${slug}`);
  const propertyId = seedId(`property:${slug}`);
  const ownerId = seedId(`user:${slug}:owner`);
  const base = { tenantId, propertyId };
  const year = Number(month.slice(0, 4));
  const { last } = monthRange(month);
  const date = (d: number) => `${month}-${pad2(Math.min(d, last))}`;
  const seq = new Counters(admin, tenantId, `${tenantId}:${propertyId}`);
  const taxes = await admin.tax.findMany({ where: { propertyId, deletedAt: null } });
  const vat = taxes.find((t) => t.type === 'PERCENT');
  const tourist = taxes.find((t) => t.type === 'FIXED_PER_PERSON_NIGHT');
  const vatRate = vat ? Number(vat.value) : 0;
  const touristValue = tourist ? Number(tourist.value) : 0;
  const company = await admin.company.findFirst({ where: { tenantId, deletedAt: null }, orderBy: { name: 'asc' } });
  const price = (v: number) => Math.round((v * scale) / 500) * 500;
  const vatOf = (v: number) => Math.round((v * vatRate) / 100);
  const out = { folios: 0, lines: 0, payments: 0, invoices: 0 };

  const lineRows: Prisma.FolioLineCreateManyInput[] = [];
  const payRows: Prisma.FolioPaymentCreateManyInput[] = [];
  const invoiceRows: Prisma.InvoiceCreateManyInput[] = [];
  const folioRows: Prisma.FolioCreateManyInput[] = [];
  const receipt = async (
    key: string,
    folioId: string,
    d: string,
    method: string,
    amount: number,
    extra: Partial<Prisma.FolioPaymentCreateManyInput> = {},
  ) => {
    const n = await seq.take('receipt', year);
    const row: Prisma.FolioPaymentCreateManyInput = {
      id: seedId(`acc-payment:${slug}:${month}:${key}`),
      ...base,
      folioId,
      amount: BigInt(amount),
      method: method as Prisma.FolioPaymentCreateManyInput['method'],
      reference: method === 'MIXX' ? `MX-${pad6(n)}` : method === 'MOOV_MONEY' ? `MV-${pad6(n)}` : null,
      paidAt: at(d, 11, 30),
      businessDate: dayDate(d),
      receiptNumber: `REC-${year}-${pad6(n)}`,
      createdBy: ownerId,
      ...extra,
    };
    payRows.push(row);
    return row;
  };
  const line = (
    key: string,
    folioId: string,
    d: string,
    type: 'ROOM' | 'TAX' | 'EXTRA' | 'ADJUSTMENT',
    dept: string,
    label: string,
    amount: number,
    extra: Partial<Prisma.FolioLineCreateManyInput> = {},
  ) => {
    const row: Prisma.FolioLineCreateManyInput = {
      id: seedId(`acc-line:${slug}:${month}:${key}`),
      ...base,
      folioId,
      businessDate: dayDate(d),
      type,
      departmentCode: dept,
      label,
      unitAmount: BigInt(amount),
      amount: BigInt(amount),
      createdAt: at(d, 20),
      createdBy: ownerId,
      ...extra,
    };
    lineRows.push(row);
    return row;
  };
  /** A charge with its taxes (VAT on the amount; tourist tax per person and night on rooms). */
  const charge = (key: string, folioId: string, d: string, kind: 'ROOM' | 'RES', amount: number, pax: number) => {
    const rows = [
      kind === 'ROOM'
        ? line(`${key}:room`, folioId, d, 'ROOM', 'ROOM', `Nuitée du ${d}`, amount)
        : line(`${key}:res`, folioId, d, 'EXTRA', 'RES', 'Restaurant', amount),
    ];
    if (vat) rows.push(line(`${key}:vat`, folioId, d, 'TAX', vat.code, vat.name, vatOf(amount), { sourceId: rows[0]!.id }));
    if (tourist && kind === 'ROOM')
      rows.push(line(`${key}:ts`, folioId, d, 'TAX', tourist.code, tourist.name, touristValue * pax, { sourceId: rows[0]!.id }));
    return rows;
  };

  let companyFolioId: string | null = null;
  if (company) {
    // The city-ledger account of the company (one per company and property).
    const account = await admin.folio.findFirst({ where: { propertyId, kind: 'COMPANY', companyId: company.id } });
    companyFolioId = account?.id ?? seedId(`acc-folio:${slug}:${month}:company`);
    if (!account) {
      const n = await seq.take('city_ledger', 0);
      folioRows.push({ id: companyFolioId, ...base, kind: 'COMPANY', companyId: company.id, number: `CL-${pad6(n)}`, createdAt: at(date(1), 8) });
    }
  }

  for (const [i, s] of STAYS.entries()) {
    const folioId = seedId(`acc-folio:${slug}:${month}:${i}`);
    const n = await seq.take('folio', year);
    const arrival = date(s.arrival);
    const departure = date(s.arrival + s.nights);
    const rows: Prisma.FolioLineCreateManyInput[] = [];
    for (let k = 0; k < s.nights; k++)
      rows.push(...charge(`${i}:n${k}`, folioId, date(s.arrival + k), 'ROOM', price(s.price), s.pax));
    s.restaurant.forEach((r, k) => rows.push(...charge(`${i}:r${k}`, folioId, date(s.arrival + Math.min(k, s.nights - 1)), 'RES', price(r), s.pax)));
    const total = rows.reduce((t, r) => t + Number(r.amount), 0);
    const method = s.method === 'CITY_LEDGER' && !companyFolioId ? 'CARD' : s.method;
    let paid = 0;
    if (s.deposit) {
      const dep = Math.min(price(s.deposit), total);
      await receipt(`${i}:deposit`, folioId, date(Math.max(1, s.arrival - 1)), method === 'CITY_LEDGER' ? 'MIXX' : method, dep, { isDeposit: true });
      paid += dep;
    }
    if (s.points) {
      await receipt(`${i}:points`, folioId, departure, 'LOYALTY_POINTS', s.points);
      paid += s.points;
    }
    const settle = await receipt(`${i}:settle`, folioId, departure, method, total - paid);
    if (method === 'CITY_LEDGER' && companyFolioId)
      line(`${i}:transfer`, companyFolioId, departure, 'ADJUSTMENT', 'CITY_LEDGER', `Transfert du folio FO-${year}-${pad6(n)}`, total - paid, {
        sourceType: 'city_ledger_transfer',
        sourceId: settle.id!,
      });

    const inv = await seq.take('invoice', year);
    const net = rows.filter((r) => r.type !== 'TAX').reduce((t, r) => t + Number(r.amount), 0);
    const invoiceId = seedId(`acc-invoice:${slug}:${month}:${i}`);
    invoiceRows.push({
      id: invoiceId,
      ...base,
      folioId,
      number: `FAC-${year}-${pad6(inv)}`,
      kind: 'FINAL',
      issueDate: dayDate(departure),
      customerSnapshot:
        method === 'CITY_LEDGER' && company
          ? { type: 'company', id: company.id, name: company.name, taxId: company.taxId }
          : { type: 'guest', name: `Client de passage ${i + 1}` },
      subtotal: BigInt(net),
      taxTotal: BigInt(total - net),
      total: BigInt(total),
      totals: { lineIds: rows.map((r) => r.id!), stay: { checkIn: arrival, checkOut: departure, nights: s.nights } },
      status: 'PAID',
      createdAt: at(departure, 12),
      createdBy: ownerId,
    });
    out.invoices += 1;
    if (s.creditNote) {
      // Commercial gesture the next day: the restaurant line is credited and refunded in cash.
      const d = date(s.arrival + s.nights + 1);
      const credited = rows.filter((r) => r.departmentCode === 'RES' || (r.type === 'TAX' && rows.find((x) => x.id === r.sourceId)?.departmentCode === 'RES'));
      const rev = credited.map((r, k) =>
        line(`${i}:cn${k}`, folioId, d, r.type as 'EXTRA' | 'TAX', r.departmentCode!, `Avoir — ${r.label}`, -Number(r.amount), {
          reversalOfId: r.id!,
          reason: 'Geste commercial',
        }),
      );
      const amount = rev.reduce((t, r) => t + Number(r.amount), 0);
      const cn = await seq.take('credit_note', year);
      invoiceRows.push({
        id: seedId(`acc-credit-note:${slug}:${month}:${i}`),
        ...base,
        folioId,
        creditNoteOfId: invoiceId,
        number: `AV-${year}-${pad6(cn)}`,
        kind: 'CREDIT_NOTE',
        issueDate: dayDate(d),
        customerSnapshot: { type: 'guest', name: `Client de passage ${i + 1}` },
        subtotal: BigInt(rev.filter((r) => r.type !== 'TAX').reduce((t, r) => t + Number(r.amount), 0)),
        taxTotal: BigInt(rev.filter((r) => r.type === 'TAX').reduce((t, r) => t + Number(r.amount), 0)),
        total: BigInt(amount),
        totals: { lineIds: rev.map((r) => r.id!), reason: 'Geste commercial' },
        status: 'ISSUED',
        createdAt: at(d, 10),
        createdBy: ownerId,
      });
      await receipt(`${i}:refund`, folioId, d, 'CASH', amount);
      out.invoices += 1;
    }
    folioRows.push({
      id: folioId,
      ...base,
      kind: 'OTHER',
      number: `FO-${year}-${pad6(n)}`,
      status: 'CLOSED',
      closedAt: at(departure, 12),
      createdAt: at(arrival, 9),
    });
  }
  if (companyFolioId) {
    const due = lineRows.filter((l) => l.folioId === companyFolioId).reduce((t, l) => t + Number(l.amount), 0);
    if (due) await receipt('company:settle', companyFolioId, date(28), 'BANK_TRANSFER', due);
  }

  await admin.folio.createMany({ data: folioRows, skipDuplicates: true });
  await admin.folioLine.createMany({ data: lineRows, skipDuplicates: true });
  await admin.folioPayment.createMany({ data: payRows, skipDuplicates: true });
  await admin.invoice.createMany({ data: invoiceRows, skipDuplicates: true });
  await seedPurchases(admin, slug, month, scale, seq);
  await seq.save();
  out.folios = folioRows.length;
  out.lines = lineRows.length;
  out.payments = payRows.length;

  // Cash sessions of the month, all closed (a shortage, an overage), and a bank deposit.
  for (const c of CASH_SESSIONS) {
    const d = date(c.day);
    const expected = 150_000;
    const id = seedId(`acc-cash-session:${slug}:${month}:${c.day}`);
    await admin.cashSession.createMany({
      skipDuplicates: true,
      data: [
        {
          id,
          ...base,
          userId: ownerId,
          openedAt: at(d, 7),
          openingFloat: 50_000n,
          closedAt: at(d, 22),
          expectedAmount: BigInt(expected),
          countedAmount: BigInt(expected + c.variance),
          variance: BigInt(c.variance),
          expected: [{ currency: 'XOF', amount: expected }],
          counted: [{ currency: 'XOF', amount: expected + c.variance }],
          note: c.variance ? 'Écart constaté au comptage' : null,
        },
      ],
    });
    if (c.deposit)
      await admin.cashMovement.createMany({
        skipDuplicates: true,
        data: [
          {
            id: seedId(`acc-cash-movement:${slug}:${month}:${c.day}`),
            tenantId,
            cashSessionId: id,
            type: 'OUT',
            amount: BigInt(c.deposit),
            reason: 'Dépôt en banque',
            createdAt: at(d, 21),
            createdBy: ownerId,
          },
        ],
      });
  }
  return out;
}


/**
 * The taxes of the daily statistics (read by the taxes report and the EX-52 statement) are the
 * ones of the entries of the month, day by day (credit - debit of the tax accounts, built by the
 * engine from the same lines), so the statement shows no gap. Days without tax carry none.
 */
async function alignDailyTaxes(
  admin: AdminClient,
  propertyId: string,
  month: string,
  entries: accounting.Entry[],
  params: accounting.AccountingParams,
) {
  const taxes = await admin.tax.findMany({ where: { propertyId } });
  const info = new Map(taxes.map((t) => [t.code, t]));
  const codeOfAccount = new Map(Object.entries(params.mappings.tax).map(([code, a]) => [a.code, code]));
  const byDay = new Map<string, Map<string, number>>();
  for (const e of entries)
    for (const l of e.lines) {
      const code = codeOfAccount.get(l.account);
      if (!code) continue;
      const m = byDay.get(e.date) ?? new Map<string, number>();
      m.set(code, (m.get(code) ?? 0) + Number(l.credit - l.debit));
      byDay.set(e.date, m);
    }
  const range = monthRange(month);
  for (let d = range.from; d <= range.to; d = accounting.addDays(d, 1)) {
    const rows = [...(byDay.get(d) ?? new Map<string, number>())]
      .sort((x, y) => x[0].localeCompare(y[0]))
      .map(([code, amount]) => {
        const t = info.get(code);
        return { code, name: t?.name ?? code, kind: t && t.type !== 'PERCENT' ? 'TOURIST' : 'VAT', amount };
      });
    await admin.dailyStatsProperty.updateMany({
      where: { propertyId, businessDate: dayDate(d) },
      data: {
        taxes: rows as unknown as Prisma.InputJsonValue,
        vatTotal: BigInt(rows.filter((r) => r.kind === 'VAT').reduce((t, r) => t + r.amount, 0)),
      },
    });
  }
}

const PURCHASES = [
  { day: 14, supplier: 'grossiste', ref: 'BL-GR-0412', lines: [3, 2, 2, 4] },
  { day: 19, supplier: 'brasserie', ref: 'BL-BR-0987', lines: [5, 4, 3, 2] },
  { day: 24, supplier: 'grossiste', ref: 'BL-GR-0431', lines: [2, 3, 1, 2] },
];

/**
 * Three supplier orders received in the month (stores that have the inventory only): the order,
 * its goods receipt and, per line, one IN movement in the store (quantity in stock units =
 * purchase units x factor, cost per stock unit = cost per purchase unit / factor, level and
 * balance updated), exactly what the reception does. The HA journal is then built by the engine
 * from these receipts, no entry is inserted.
 */
async function seedPurchases(admin: AdminClient, slug: string, month: string, scale: number, seq: Counters) {
  const tenantId = seedId(`tenant:${slug}`);
  const propertyId = seedId(`property:${slug}`);
  const ownerId = seedId(`user:${slug}:owner`);
  const store = await admin.warehouse.findFirst({ where: { tenantId, propertyId, kind: 'STORE' } });
  if (!store) return;
  const year = Number(month.slice(0, 4));
  const { last } = monthRange(month);
  for (const [i, spec] of PURCHASES.entries()) {
    const poId = seedId(`acc-po:${slug}:${month}:${i}`);
    if (await admin.purchaseOrder.findUnique({ where: { id: poId } })) continue;
    const supplier = await admin.supplier.findFirst({
      where: { tenantId, id: seedId(`supplier:${slug}:${spec.supplier}`) },
    });
    if (!supplier) continue;
    const items = await admin.inventoryItem.findMany({
      where: { tenantId, supplierId: supplier.id, isActive: true },
      orderBy: { sku: 'asc' },
      take: spec.lines.length,
    });
    if (!items.length) continue;
    const received = new Date(`${month}-${pad2(Math.min(spec.day, last))}T09:30:00.000Z`);
    const ordered = new Date(received.getTime() - 2 * 86_400_000);
    const rows = items.map((it, k) => {
      const factor = it.purchaseFactor;
      const qty = Math.max(1, Math.round(spec.lines[k]! * scale));
      const unitCost = it.avgCost * BigInt(factor);
      return { it, factor, qty, unitCost, amount: unitCost * BigInt(qty) };
    });
    const n = await seq.take('purchase_order', year);
    await admin.purchaseOrder.create({
      data: {
        id: poId,
        tenantId,
        propertyId,
        supplierId: supplier.id,
        warehouseId: store.id,
        number: `BC-${year}-${pad6(n).slice(1)}`,
        status: 'RECEIVED',
        orderedAt: ordered,
        sentAt: ordered,
        expectedAt: received,
        currency: 'XOF',
        total: rows.reduce((t, r) => t + r.amount, 0n),
        notes: 'Réapprovisionnement',
        createdAt: ordered,
        createdBy: ownerId,
      },
    });
    const gr = await admin.goodsReceipt.create({
      data: {
        id: seedId(`acc-gr:${slug}:${month}:${i}`),
        tenantId,
        purchaseOrderId: poId,
        warehouseId: store.id,
        receivedAt: received,
        reference: spec.ref,
        createdAt: received,
        createdBy: ownerId,
      },
    });
    for (const r of rows) {
      const lineId = seedId(`acc-po-line:${slug}:${month}:${i}:${r.it.id}`);
      await admin.purchaseOrderLine.create({
        data: {
          id: lineId,
          tenantId,
          purchaseOrderId: poId,
          itemId: r.it.id,
          qty: r.qty.toFixed(3),
          receivedQty: r.qty.toFixed(3),
          purchaseFactor: r.factor,
          unit: r.it.purchaseUnit ?? r.it.unit,
          currency: 'XOF',
          unitCost: r.unitCost,
          amount: r.amount,
        },
      });
      const grl = await admin.goodsReceiptLine.create({
        data: {
          id: seedId(`acc-gr-line:${slug}:${month}:${i}:${r.it.id}`),
          tenantId,
          goodsReceiptId: gr.id,
          purchaseOrderLineId: lineId,
          itemId: r.it.id,
          qty: r.qty.toFixed(3),
          unitCost: r.unitCost,
        },
      });
      const stockQty = r.qty * r.factor;
      const level = await admin.stockLevel.findUnique({
        where: { itemId_warehouseId: { itemId: r.it.id, warehouseId: store.id } },
      });
      const after = Number(level?.qty ?? 0) + stockQty;
      await admin.stockLevel.upsert({
        where: { itemId_warehouseId: { itemId: r.it.id, warehouseId: store.id } },
        create: { tenantId, itemId: r.it.id, warehouseId: store.id, qty: after.toFixed(3) },
        update: { qty: after.toFixed(3) },
      });
      await admin.stockMovement.create({
        data: {
          id: seedId(`acc-stock-move:${slug}:${month}:${i}:${r.it.id}`),
          tenantId,
          itemId: r.it.id,
          warehouseId: store.id,
          type: 'IN',
          qty: stockQty.toFixed(3),
          currency: 'XOF',
          unitCost: r.it.avgCost,
          sourceType: 'goods_receipt_line',
          sourceId: grl.id,
          reason: `Réception BC-${year}-${pad6(n).slice(1)}`,
          balanceAfter: after.toFixed(3),
          totalCost: BigInt(stockQty) * r.it.avgCost,
          createdAt: received,
          createdBy: ownerId,
        },
      });
    }
  }
}


/** Night audits (completed, locked) of every day of the month, where missing. */
async function seedNightAudits(admin: AdminClient, slug: string, month: string) {
  const tenantId = seedId(`tenant:${slug}`);
  const propertyId = seedId(`property:${slug}`);
  const range = monthRange(month);
  const days: string[] = [];
  for (let d = range.from; d <= range.to; d = accounting.addDays(d, 1)) days.push(d);
  await admin.nightAudit.createMany({
    skipDuplicates: true,
    data: days.map((d) => ({
      id: seedId(`night-audit:${slug}:${d}`),
      tenantId,
      propertyId,
      businessDate: dayDate(d),
      status: 'COMPLETED' as const,
      startedAt: at(accounting.addDays(d, 1), 0, 1),
      completedAt: at(accounting.addDays(d, 1), 0, 3),
      lockedAt: at(accounting.addDays(d, 1), 0, 2),
    })),
  });
}

/**
 * Departments used by other demo sections and absent from the default chart go to "other
 * services" (7068). Returns true when a mapping was added.
 */
async function completeMappings(admin: AdminClient, slug: string, month: string): Promise<boolean> {
  const tenantId = seedId(`tenant:${slug}`);
  const propertyId = seedId(`property:${slug}`);
  const property = await admin.property.findUniqueOrThrow({ where: { id: propertyId } });
  const range = monthRange(month);
  const db = admin as unknown as TransactionClient;
  const other = await admin.ledgerAccount.findFirst({ where: { tenantId, code: '7068' } });
  if (!other) return false;
  const params: accounting.AccountingParams = {
    recognition: 'AUDIT',
    journals: { ...accounting.DEFAULT_JOURNALS },
    propertyCode: accounting.defaultPropertyCode(property.name),
    currency: property.currency,
    mappings: await accounting.resolveMappings(db, { tenantId, propertyId }),
  };
  const sources = await accounting.loadAccountingSources(db, {
    propertyId,
    from: range.from,
    to: range.to,
    timezone: property.timezone,
    recognition: params.recognition,
  });
  const depts = accounting.buildEntries(params, sources).missing.filter((m) => m.kind === 'DEPARTMENT');
  for (const m of depts)
    await admin.accountMapping.createMany({
      skipDuplicates: true,
      data: [{ id: seedId(`acc-mapping:${slug}:DEPARTMENT:${m.key}`), tenantId, kind: 'DEPARTMENT', key: m.key, ledgerAccountId: other.id }],
    });
  return depts.length > 0;
}

/** Closes the month with the server's rules, then records a Generic CSV export of it. */
async function closeMonth(admin: AdminClient, slug: string, month: string, log: Logger) {
  const tenantId = seedId(`tenant:${slug}`);
  const propertyId = seedId(`property:${slug}`);
  const ownerId = seedId(`user:${slug}:owner`);
  const property = await admin.property.findUniqueOrThrow({ where: { id: propertyId } });
  const range = monthRange(month);
  const db = admin as unknown as TransactionClient;

  const audited = await admin.nightAudit.count({
    where: { propertyId, businessDate: { gte: dayDate(range.from), lte: dayDate(range.to) }, lockedAt: { not: null } },
  });
  const open = await admin.cashSession.count({
    where: { propertyId, closedAt: null, openedAt: { lt: accounting.zonedMidnight(accounting.addDays(range.to, 1), property.timezone) } },
  });
  if (audited < range.last || open) {
    log(`accounting: ${slug} ${month} not closed (${audited}/${range.last} days audited, ${open} open cash sessions)`);
    return null;
  }
  const build = async () => {
    const params: accounting.AccountingParams = {
      recognition: 'AUDIT',
      journals: { ...accounting.DEFAULT_JOURNALS },
      propertyCode: accounting.defaultPropertyCode(property.name),
      currency: property.currency,
      mappings: await accounting.resolveMappings(db, { tenantId, propertyId }),
    };
    const sources = await accounting.loadAccountingSources(db, {
      propertyId,
      from: range.from,
      to: range.to,
      timezone: property.timezone,
      recognition: params.recognition,
    });
    return { params, result: accounting.buildEntries(params, sources) };
  };
  let { params, result } = await build();
  if (await completeMappings(admin, slug, month)) ({ params, result } = await build());
  if (result.missing.length || result.unbalanced.length) {
    log(`accounting: ${slug} ${month} not closed (missing ${result.missing.map((m) => `${m.kind}:${m.key}`).join(', ')})`);
    return null;
  }
  await alignDailyTaxes(admin, propertyId, month, result.entries, params);
  const closedAt = at(accounting.addDays(range.to, 1), 6, 30);
  const checks = ['NOT_CLOSED', 'PERIOD_ENDED', 'DAYS_AUDITED', 'CASH_SESSIONS', 'PREVIOUS_CLOSED', 'MAPPINGS', 'BALANCED'].map((key) => ({
    key,
    ok: true,
    items: key === 'PERIOD_ENDED' ? [{ businessDate: iso(property.businessDate ?? closedAt) }] : [],
  }));
  const closing = await admin.periodClosing.create({
    data: {
      id: seedId(`period-closing:${slug}:${month}:1`),
      tenantId,
      propertyId,
      periodStart: dayDate(range.from),
      periodEnd: dayDate(range.to),
      closedAt,
      createdAt: closedAt,
      action: 'CLOSE',
      revision: 1,
      checks,
      snapshot: { version: 1, params } as unknown as Prisma.InputJsonValue,
      entryCount: result.entries.length,
      totalDebit: result.totals.debit,
      totalCredit: result.totals.credit,
      entriesHash: accounting.entriesHash(result.entries),
      createdBy: ownerId,
    },
  });
  await seedExport(admin, slug, closing.id, result.entries, params, range, closedAt);
  return closing;
}

async function seedExport(
  admin: AdminClient,
  slug: string,
  closingId: string,
  entries: accounting.Entry[],
  params: accounting.AccountingParams,
  range: { from: string; to: string },
  closedAt: Date,
) {
  const body = accounting.renderCsv(entries, 'GENERIC', params.currency);
  const lines = entries.reduce((t, e) => t + e.lines.length, 0);
  const debit = entries.reduce((t, e) => t + e.lines.reduce((s, l) => s + l.debit, 0n), 0n);
  const credit = entries.reduce((t, e) => t + e.lines.reduce((s, l) => s + l.credit, 0n), 0n);
  const createdAt = new Date(closedAt.getTime() + 25 * 60_000);
  await admin.accountingExport.createMany({
    skipDuplicates: true,
    data: [
      {
        id: seedId(`accounting-export:${slug}:${range.from}`),
        tenantId: seedId(`tenant:${slug}`),
        propertyId: seedId(`property:${slug}`),
        periodStart: dayDate(range.from),
        periodEnd: dayDate(range.to),
        format: 'CSV',
        profile: 'GENERIC',
        journals: [],
        currency: params.currency,
        entryCount: entries.length,
        lineCount: lines,
        totalDebit: debit,
        totalCredit: credit,
        fileHash: accounting.sha256(body),
        fileName: accounting.exportFileName(params.propertyCode, range.from, range.to, 'GENERIC', 'csv'),
        closingId,
        status: 'GENERATED',
        createdAt,
        createdBy: seedId(`user:${slug}:owner`),
      },
    ],
  });
}

export async function seedDemoAccounting(
  admin: AdminClient,
  options: { log?: Logger } = {},
): Promise<{ charts: number; closed: string[]; activity: Record<string, number> }> {
  const log = options.log ?? silentLog;
  const out = { charts: 0, closed: [] as string[], activity: {} as Record<string, number> };
  for (const [slug, scale, full] of [
    [LOME_SLUG, 1, true],
    [JESS_SLUG, 0.8, true],
    [KPALIME_SLUG, 0.7, false],
  ] as const) {
    const tenantId = seedId(`tenant:${slug}`);
    const property = await admin.property.findUnique({ where: { id: seedId(`property:${slug}`) } });
    if (!property) continue;
    await accounting.ensureDefaultChart(admin as unknown as TransactionClient, tenantId, null);
    out.charts += 1;
    if (!property.businessDate) continue;
    const month = previousMonth(property.businessDate);
    const range = monthRange(month);
    if (!full) {
      // No finance activity, but the days of the month are audited so that the closing is possible.
      await seedNightAudits(admin, slug, month);
      await completeMappings(admin, slug, month);
      continue;
    }
    const existing = await admin.periodClosing.findFirst({
      where: { propertyId: property.id, periodStart: dayDate(range.from) },
    });
    if (existing) continue;
    const a = await seedActivity(admin, slug, month, scale);
    out.activity[slug] = a.lines;
    if (await closeMonth(admin, slug, month, log)) out.closed.push(`${slug}:${month}`);
  }
  log(`accounting: ${out.charts} charts, closed ${out.closed.join(', ') || 'none'}`);
  return out;
}
