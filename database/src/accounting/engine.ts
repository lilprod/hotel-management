/**
 * SYSCOHADA journal entries (L22a, EX-50) — pure, deterministic, double entry, integer amounts.
 * Shared by the server (preview, export, closing) and the demo seed (closed month), so that both
 * produce byte-identical files from the same data.
 *
 * Writing rules (docs/04 §L22a):
 *  - Sales (VT): « main courante » (recognition `AUDIT`, default) = one entry per folio and
 *    business date (a credit note's reversal lines are their own entry, referenced by the credit
 *    note): guest receivable 4111 (company folio: 411 + auxiliary) against the revenue of each
 *    department (HT) and each tax; recognition `INVOICE` = one entry per invoice / credit note at
 *    its issue date. City-ledger transfer lines are never revenue.
 *  - Treasury (one journal per treasury account: CA, BQ, MX, MV…): each payment, refund and
 *    reversal; a deposit (`is_deposit`) is credited to 419; a city-ledger transfer (payment
 *    method CITY_LEDGER) and a loyalty-points payment go to OD.
 *  - OD: deposits transferred from 419 to the receivable at the invoice of the folio.
 *  - Cash: variance of a closed cash session (658 / 758), manual cash movements (585).
 *  - Purchases (HA): goods receipts (602 against 401 + supplier auxiliary), excluding VAT.
 */
import { createHash } from 'node:crypto';
import { DEPARTMENT_LABELS, type OtherMappingKey } from './chart.js';

export type RevenueRecognition = 'AUDIT' | 'INVOICE';
export type MappingKind = 'DEPARTMENT' | 'PAYMENT_METHOD' | 'TAX' | 'COMPANY' | 'SUPPLIER' | 'OTHER';

export interface AccountRef {
  code: string;
  /** Treasury journal of the account (cash, bank, mobile money). */
  journal: string | null;
}
export interface AuxRef {
  code: string;
  aux: string;
}

/** Mappings resolved for one property (property level over tenant level). */
export interface ResolvedMappings {
  department: Record<string, AccountRef>;
  paymentMethod: Record<string, AccountRef>;
  tax: Record<string, AccountRef>;
  company: Record<string, AuxRef>;
  supplier: Record<string, AuxRef>;
  other: Partial<Record<OtherMappingKey, AccountRef>>;
}

export interface JournalCodes {
  sales: string;
  purchases: string;
  misc: string;
}

/** Accounting parameters of a property, frozen in the closing (identical re-export). */
export interface AccountingParams {
  recognition: RevenueRecognition;
  journals: JournalCodes;
  /** Analytic code of the property (`H2F`); revenue lines get `H2F-ROOM`. */
  propertyCode: string;
  currency: string;
  mappings: ResolvedMappings;
}

// ───────────────────────────── sources ─────────────────────────────

export interface SrcFolio {
  id: string;
  number: string;
  kind: 'STAY' | 'GROUP' | 'COMPANY' | 'OTHER';
  companyId: string | null;
}
export interface SrcLine {
  id: string;
  folioId: string;
  date: string;
  type: string;
  dept: string | null;
  amount: bigint;
  sourceType: string | null;
}
export interface SrcDocument {
  id: string;
  number: string;
  kind: 'INTERIM' | 'FINAL' | 'COMPANY' | 'CREDIT_NOTE';
  folioId: string;
  date: string;
  createdAt: string;
  lineIds: string[];
}
export interface SrcPayment {
  id: string;
  folioId: string;
  date: string;
  method: string;
  amount: bigint;
  isDeposit: boolean;
  receipt: string;
  /** Original payment when this row is its reversal. */
  reversalOfId: string | null;
  /** Company account a CITY_LEDGER transfer was posted to. */
  companyId: string | null;
}
export interface SrcDeposit {
  folioId: string;
  date: string;
  amount: bigint;
}
export interface SrcCashVariance {
  sessionId: string;
  date: string;
  amount: bigint;
  label: string;
}
export interface SrcCashMovement {
  id: string;
  date: string;
  type: 'IN' | 'OUT';
  amount: bigint;
  reason: string;
}
export interface SrcReceipt {
  id: string;
  date: string;
  number: string;
  reference: string | null;
  supplierId: string;
  amount: bigint;
}

export interface AccountingSources {
  propertyId: string;
  from: string;
  to: string;
  folios: Record<string, SrcFolio>;
  /** Lines needed by the sales journal (AUDIT: dated in the period; INVOICE: of the documents). */
  lines: SrcLine[];
  /** Invoices and credit notes issued in the period. */
  documents: SrcDocument[];
  /** Every non-credit-note invoice of the folios of `documents` (any date), for deposit transfers. */
  folioInvoices: SrcDocument[];
  /** Deposit payments (net of reversals) of those folios, any date. */
  deposits: SrcDeposit[];
  payments: SrcPayment[];
  cashVariances: SrcCashVariance[];
  cashMovements: SrcCashMovement[];
  receipts: SrcReceipt[];
  names: {
    departments: Record<string, string>;
    taxes: Record<string, string>;
    companies: Record<string, string>;
    suppliers: Record<string, string>;
  };
}

// ───────────────────────────── entries ─────────────────────────────

export interface EntryLine {
  account: string;
  aux: string;
  label: string;
  debit: bigint;
  credit: bigint;
  analytic: string;
}
export interface Entry {
  journal: string;
  date: string;
  piece: string;
  label: string;
  reference: string;
  sourceType: 'FOLIO_DAY' | 'INVOICE' | 'CREDIT_NOTE' | 'PAYMENT' | 'DEPOSIT_TRANSFER' | 'CASH_VARIANCE' | 'CASH_MOVEMENT' | 'GOODS_RECEIPT';
  sourceId: string;
  lines: EntryLine[];
}
export interface MissingMapping {
  kind: MappingKind;
  key: string;
  label: string;
}
export interface BuildResult {
  entries: Entry[];
  missing: MissingMapping[];
  /** Pieces whose debit differs from their credit (never expected: double entry by construction). */
  unbalanced: string[];
  totals: { debit: bigint; credit: bigint };
}

export const PAYMENT_LABELS: Record<string, string> = {
  CASH: 'Espèces',
  CARD: 'Carte bancaire',
  BANK_TRANSFER: 'Virement',
  MIXX: 'Mixx by Yas',
  MOOV_MONEY: 'Moov Money',
  CITY_LEDGER: 'Compte débiteur',
  LOYALTY_POINTS: 'Points de fidélité',
};

export const OTHER_LABELS: Record<OtherMappingKey, string> = {
  GUEST_RECEIVABLE: 'Clients hébergés (main courante)',
  DEPOSITS: 'Acomptes clients',
  CASH_SHORTAGE: 'Manquants de caisse',
  CASH_OVERAGE: 'Excédents de caisse',
  CASH_TRANSFER: 'Mouvements de caisse (virements de fonds)',
  PURCHASES: 'Achats (réceptions de marchandises)',
};

/** Department code of a city-ledger transfer line (a receivable moved, not revenue). */
const CITY_LEDGER_DEPT = 'CITY_LEDGER';
const TRANSFER_SOURCE = 'city_ledger_transfer';

/**
 * A deposit is credited to customer advances (419), except a city-ledger transfer or a points
 * payment, which settle the receivable directly.
 */
export const goesToAdvances = (p: { method: string; isDeposit: boolean }) =>
  p.isDeposit && p.method !== 'CITY_LEDGER' && p.method !== 'LOYALTY_POINTS';

const isTransfer = (l: SrcLine) => l.dept === CITY_LEDGER_DEPT || l.sourceType === TRANSFER_SOURCE;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

class Builder {
  readonly entries: Omit<Entry, 'piece'>[] = [];
  private readonly missing = new Map<string, MissingMapping>();

  constructor(
    readonly p: AccountingParams,
    readonly s: AccountingSources,
  ) {}

  miss(kind: MappingKind, key: string, label: string): string {
    this.missing.set(`${kind}:${key}`, { kind, key, label });
    return '';
  }

  account(kind: 'DEPARTMENT' | 'PAYMENT_METHOD' | 'TAX', key: string): AccountRef {
    const table =
      kind === 'DEPARTMENT'
        ? this.p.mappings.department
        : kind === 'TAX'
          ? this.p.mappings.tax
          : this.p.mappings.paymentMethod;
    const hit = table[key];
    if (hit) return hit;
    const label =
      kind === 'DEPARTMENT'
        ? this.deptLabel(key)
        : kind === 'TAX'
          ? (this.s.names.taxes[key] ?? key)
          : (PAYMENT_LABELS[key] ?? key);
    return { code: this.miss(kind, key, label), journal: null };
  }

  other(key: OtherMappingKey): AccountRef {
    return this.p.mappings.other[key] ?? { code: this.miss('OTHER', key, OTHER_LABELS[key]), journal: null };
  }

  company(companyId: string | null): { code: string; aux: string } {
    const hit = companyId ? this.p.mappings.company[companyId] : undefined;
    if (hit) return hit;
    const key = companyId ?? 'UNKNOWN';
    return {
      code: this.miss('COMPANY', key, (companyId && this.s.names.companies[companyId]) || key),
      aux: '',
    };
  }

  supplier(supplierId: string): { code: string; aux: string } {
    const hit = this.p.mappings.supplier[supplierId];
    if (hit) return hit;
    return {
      code: this.miss('SUPPLIER', supplierId, this.s.names.suppliers[supplierId] ?? supplierId),
      aux: '',
    };
  }

  deptLabel(code: string): string {
    return this.s.names.departments[code] ?? DEPARTMENT_LABELS[code] ?? code;
  }

  /** Receivable of a folio: company account (411 + auxiliary) or guests in house (4111). */
  receivable(folioId: string): { code: string; aux: string } {
    const f = this.s.folios[folioId];
    if (f?.kind === 'COMPANY') return this.company(f.companyId);
    return { code: this.other('GUEST_RECEIVABLE').code, aux: '' };
  }

  get missingList(): MissingMapping[] {
    return [...this.missing.values()].sort(
      (a, b) => cmp(a.kind, b.kind) || cmp(a.key, b.key),
    );
  }

  push(e: Omit<Entry, 'piece'>) {
    const lines = e.lines.filter((l) => l.debit !== 0n || l.credit !== 0n);
    if (lines.length) this.entries.push({ ...e, lines });
  }
}

/** A signed amount on the side it belongs to: + on `positiveSide`, − on the other one. */
function sided(amount: bigint, positiveSide: 'debit' | 'credit'): { debit: bigint; credit: bigint } {
  const debitSide = (amount >= 0n) === (positiveSide === 'debit');
  const abs = amount < 0n ? -amount : amount;
  return debitSide ? { debit: abs, credit: 0n } : { debit: 0n, credit: abs };
}

function salesEntry(
  b: Builder,
  lines: readonly SrcLine[],
  folioId: string,
  meta: Pick<Entry, 'date' | 'reference' | 'label' | 'sourceType' | 'sourceId'>,
) {
  const byDept = new Map<string, bigint>();
  const byTax = new Map<string, bigint>();
  let total = 0n;
  for (const l of lines) {
    if (isTransfer(l)) continue;
    total += l.amount;
    if (l.type === 'TAX') {
      const k = l.dept ?? 'TAX';
      byTax.set(k, (byTax.get(k) ?? 0n) + l.amount);
    } else {
      const k = l.dept ?? 'OTHER';
      byDept.set(k, (byDept.get(k) ?? 0n) + l.amount);
    }
  }
  const pc = b.p.propertyCode;
  const recv = b.receivable(folioId);
  const out: EntryLine[] = [
    { account: recv.code, aux: recv.aux, label: meta.label, analytic: pc, ...sided(total, 'debit') },
  ];
  for (const [dept, amount] of [...byDept].sort((x, y) => cmp(x[0], y[0])))
    out.push({
      account: b.account('DEPARTMENT', dept).code,
      aux: '',
      label: `${b.deptLabel(dept)} ${meta.reference}`,
      analytic: `${pc}-${dept}`,
      ...sided(amount, 'credit'),
    });
  for (const [tax, amount] of [...byTax].sort((x, y) => cmp(x[0], y[0])))
    out.push({
      account: b.account('TAX', tax).code,
      aux: '',
      label: `${b.s.names.taxes[tax] ?? tax} ${meta.reference}`,
      analytic: pc,
      ...sided(amount, 'credit'),
    });
  b.push({ journal: b.p.journals.sales, ...meta, lines: out });
}

function sales(b: Builder) {
  const { s, p } = b;
  if (p.recognition === 'INVOICE') {
    const byId = new Map(s.lines.map((l) => [l.id, l]));
    for (const d of s.documents) {
      const lines = d.lineIds.map((id) => byId.get(id)).filter((l): l is SrcLine => !!l);
      const folio = s.folios[d.folioId];
      const cn = d.kind === 'CREDIT_NOTE';
      salesEntry(b, lines, d.folioId, {
        date: d.date,
        reference: d.number,
        label: `${cn ? 'Avoir' : 'Facture'} ${d.number}${folio ? ` — folio ${folio.number}` : ''}`,
        sourceType: cn ? 'CREDIT_NOTE' : 'INVOICE',
        sourceId: d.id,
      });
    }
    return;
  }
  // AUDIT: main courante per folio and business date; credit-note reversals apart.
  const cnOf = new Map<string, SrcDocument>();
  for (const d of s.documents)
    if (d.kind === 'CREDIT_NOTE') for (const id of d.lineIds) cnOf.set(id, d);
  const groups = new Map<string, { folioId: string; date: string; cn: SrcDocument | null; lines: SrcLine[] }>();
  for (const l of s.lines) {
    const cn = cnOf.get(l.id) ?? null;
    const key = `${l.date}|${l.folioId}|${cn?.id ?? ''}`;
    const g = groups.get(key) ?? { folioId: l.folioId, date: l.date, cn, lines: [] };
    g.lines.push(l);
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    const folio = s.folios[g.folioId];
    const fn = folio?.number ?? g.folioId;
    salesEntry(b, g.lines, g.folioId, {
      date: g.date,
      reference: g.cn?.number ?? fn,
      label: g.cn ? `Avoir ${g.cn.number} — folio ${fn}` : `Main courante folio ${fn}`,
      sourceType: g.cn ? 'CREDIT_NOTE' : 'FOLIO_DAY',
      sourceId: g.cn?.id ?? `${g.folioId}:${g.date}`,
    });
  }
}

/** Deposits move from 419 to the receivable when the folio is invoiced (cumulative by date). */
function depositTransfers(b: Builder) {
  const { s } = b;
  const depositsOf = new Map<string, SrcDeposit[]>();
  for (const d of s.deposits) depositsOf.set(d.folioId, [...(depositsOf.get(d.folioId) ?? []), d]);
  const upTo = (folioId: string, date: string) =>
    (depositsOf.get(folioId) ?? []).reduce((t, d) => (d.date <= date ? t + d.amount : t), 0n);
  const order = (a: SrcDocument, c: SrcDocument) =>
    cmp(a.date, c.date) || cmp(a.createdAt, c.createdAt) || cmp(a.id, c.id);
  const invoicesOf = new Map<string, SrcDocument[]>();
  for (const d of s.folioInvoices)
    invoicesOf.set(d.folioId, [...(invoicesOf.get(d.folioId) ?? []), d]);
  for (const list of invoicesOf.values()) list.sort(order);
  for (const d of s.documents) {
    if (d.kind === 'CREDIT_NOTE') continue;
    const list = invoicesOf.get(d.folioId) ?? [d];
    const i = list.findIndex((x) => x.id === d.id);
    const prev = i > 0 ? list[i - 1] : undefined;
    const amount = upTo(d.folioId, d.date) - (prev ? upTo(d.folioId, prev.date) : 0n);
    if (amount === 0n) continue;
    const recv = b.receivable(d.folioId);
    const label = `Imputation acomptes facture ${d.number}`;
    b.push({
      journal: b.p.journals.misc,
      date: d.date,
      reference: d.number,
      label,
      sourceType: 'DEPOSIT_TRANSFER',
      sourceId: d.id,
      lines: [
        { account: b.other('DEPOSITS').code, aux: '', label, analytic: b.p.propertyCode, ...sided(amount, 'debit') },
        { account: recv.code, aux: recv.aux, label, analytic: b.p.propertyCode, ...sided(amount, 'credit') },
      ],
    });
  }
}

function payments(b: Builder) {
  const { s, p } = b;
  for (const pay of s.payments) {
    const folio = s.folios[pay.folioId];
    const fn = folio?.number ?? '';
    let debit: { code: string; aux: string };
    let journal: string;
    if (pay.method === 'CITY_LEDGER') {
      debit = b.company(pay.companyId);
      journal = p.journals.misc;
    } else {
      const acc = b.account('PAYMENT_METHOD', pay.method);
      debit = { code: acc.code, aux: '' };
      journal = acc.journal ?? p.journals.misc;
    }
    const credit = goesToAdvances(pay)
      ? { code: b.other('DEPOSITS').code, aux: '' }
      : b.receivable(pay.folioId);
    const how = PAYMENT_LABELS[pay.method] ?? pay.method;
    const label = pay.reversalOfId
      ? `Annulation ${pay.method === 'CITY_LEDGER' ? 'transfert' : 'encaissement'} ${how} ${fn}`
      : pay.method === 'CITY_LEDGER'
        ? `Transfert compte débiteur ${fn}`
        : pay.amount < 0n
          ? `Remboursement ${how} ${fn}`
          : `${pay.isDeposit ? 'Acompte' : 'Encaissement'} ${how} ${fn}`;
    b.push({
      journal,
      date: pay.date,
      reference: pay.receipt,
      label: label.trim(),
      sourceType: 'PAYMENT',
      sourceId: pay.id,
      lines: [
        { account: debit.code, aux: debit.aux, label: label.trim(), analytic: p.propertyCode, ...sided(pay.amount, 'debit') },
        { account: credit.code, aux: credit.aux, label: label.trim(), analytic: p.propertyCode, ...sided(pay.amount, 'credit') },
      ],
    });
  }
}

function cash(b: Builder) {
  const { s, p } = b;
  if (!s.cashVariances.some((v) => v.amount !== 0n) && !s.cashMovements.length) return;
  const till = b.account('PAYMENT_METHOD', 'CASH');
  const journal = till.journal ?? p.journals.misc;
  for (const v of s.cashVariances) {
    if (v.amount === 0n) continue;
    const short = v.amount < 0n;
    const label = `${short ? 'Manquant' : 'Excédent'} de caisse ${v.label}`;
    const other = b.other(short ? 'CASH_SHORTAGE' : 'CASH_OVERAGE');
    b.push({
      journal,
      date: v.date,
      reference: v.label,
      label,
      sourceType: 'CASH_VARIANCE',
      sourceId: v.sessionId,
      lines: [
        { account: till.code, aux: '', label, analytic: p.propertyCode, ...sided(v.amount, 'debit') },
        { account: other.code, aux: '', label, analytic: p.propertyCode, ...sided(v.amount, 'credit') },
      ],
    });
  }
  for (const m of s.cashMovements) {
    const amount = m.type === 'IN' ? m.amount : -m.amount;
    const label = `${m.type === 'IN' ? 'Entrée' : 'Sortie'} de caisse — ${m.reason}`.slice(0, 120);
    b.push({
      journal,
      date: m.date,
      reference: `MVT-${m.id.slice(0, 8)}`,
      label,
      sourceType: 'CASH_MOVEMENT',
      sourceId: m.id,
      lines: [
        { account: till.code, aux: '', label, analytic: p.propertyCode, ...sided(amount, 'debit') },
        { account: b.other('CASH_TRANSFER').code, aux: '', label, analytic: p.propertyCode, ...sided(amount, 'credit') },
      ],
    });
  }
}

function purchases(b: Builder) {
  const { s, p } = b;
  for (const r of s.receipts) {
    if (r.amount === 0n) continue;
    const sup = b.supplier(r.supplierId);
    const name = s.names.suppliers[r.supplierId] ?? '';
    const label = `Réception ${r.number}${name ? ` — ${name}` : ''}`;
    b.push({
      journal: p.journals.purchases,
      date: r.date,
      reference: r.reference ?? r.number,
      label,
      sourceType: 'GOODS_RECEIPT',
      sourceId: r.id,
      lines: [
        { account: b.other('PURCHASES').code, aux: '', label, analytic: p.propertyCode, ...sided(r.amount, 'debit') },
        { account: sup.code, aux: sup.aux, label, analytic: p.propertyCode, ...sided(r.amount, 'credit') },
      ],
    });
  }
}

/** Stable piece numbers: per journal and month, by date, reference and source. */
function numberPieces(entries: Omit<Entry, 'piece'>[]): Entry[] {
  const sorted = [...entries].sort(
    (a, b) =>
      cmp(a.journal, b.journal) ||
      cmp(a.date, b.date) ||
      cmp(a.reference, b.reference) ||
      cmp(a.sourceType, b.sourceType) ||
      cmp(a.sourceId, b.sourceId),
  );
  const seq = new Map<string, number>();
  return sorted.map((e) => {
    const k = `${e.journal}${e.date.slice(2, 4)}${e.date.slice(5, 7)}`;
    const n = (seq.get(k) ?? 0) + 1;
    seq.set(k, n);
    return { ...e, piece: `${k}-${String(n).padStart(5, '0')}` };
  });
}

export function buildEntries(params: AccountingParams, sources: AccountingSources): BuildResult {
  const b = new Builder(params, sources);
  sales(b);
  depositTransfers(b);
  payments(b);
  cash(b);
  purchases(b);
  const entries = numberPieces(b.entries);
  const unbalanced: string[] = [];
  let debit = 0n;
  let credit = 0n;
  for (const e of entries) {
    const d = e.lines.reduce((t, l) => t + l.debit, 0n);
    const c = e.lines.reduce((t, l) => t + l.credit, 0n);
    if (d !== c) unbalanced.push(e.piece);
    debit += d;
    credit += c;
  }
  return { entries, missing: b.missingList, unbalanced, totals: { debit, credit } };
}

// ───────────────────────────── balance ─────────────────────────────

export interface BalanceRow {
  account: string;
  aux: string;
  debit: bigint;
  credit: bigint;
}

/** Trial balance of the entries, per account and auxiliary. */
export function trialBalance(entries: readonly Entry[]): BalanceRow[] {
  const m = new Map<string, BalanceRow>();
  for (const e of entries)
    for (const l of e.lines) {
      const k = `${l.account}|${l.aux}`;
      const r = m.get(k) ?? { account: l.account, aux: l.aux, debit: 0n, credit: 0n };
      r.debit += l.debit;
      r.credit += l.credit;
      m.set(k, r);
    }
  return [...m.values()].sort((a, b) => cmp(a.account, b.account) || cmp(a.aux, b.aux));
}

/** SHA-256 of the canonical form of the entries (independent of the export profile). */
export function entriesHash(entries: readonly Entry[]): string {
  const h = createHash('sha256');
  for (const e of entries)
    for (const l of e.lines)
      h.update(
        [e.journal, e.date, e.piece, l.account, l.aux, l.label, l.debit, l.credit, e.reference, l.analytic].join('\u001f') +
          '\n',
      );
  return h.digest('hex');
}

export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
