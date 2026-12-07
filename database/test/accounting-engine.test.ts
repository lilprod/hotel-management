import { describe, expect, it } from 'vitest';
import {
  buildEntries,
  entriesHash,
  exportRows,
  renderCsv,
  sha256,
  trialBalance,
  type AccountingParams,
  type AccountingSources,
  type Entry,
  type SrcLine,
} from '../src/accounting/index.js';

const acc = (code: string, journal: string | null = null) => ({ code, journal });

const params = (over: Partial<AccountingParams> = {}): AccountingParams => ({
  recognition: 'AUDIT',
  journals: { sales: 'VT', purchases: 'HA', misc: 'OD' },
  propertyCode: 'TST',
  currency: 'XOF',
  mappings: {
    department: { ROOM: acc('7061'), RES: acc('7062') },
    paymentMethod: {
      CASH: acc('571', 'CA'),
      MIXX: acc('5521', 'MX'),
      CARD: acc('521', 'BQ'),
      LOYALTY_POINTS: acc('4198'),
    },
    tax: { TVA18: acc('4432'), TS: acc('447') },
    company: { C1: { code: '411', aux: 'CACME' } },
    supplier: { S1: { code: '401', aux: 'FSUP' } },
    other: {
      GUEST_RECEIVABLE: acc('4111'),
      DEPOSITS: acc('419'),
      CASH_SHORTAGE: acc('658'),
      CASH_OVERAGE: acc('758'),
      CASH_TRANSFER: acc('585'),
      PURCHASES: acc('602'),
    },
  },
  ...over,
});

const line = (id: string, folioId: string, date: string, type: string, dept: string, amount: number, sourceType: string | null = null): SrcLine => ({
  id,
  folioId,
  date,
  type,
  dept,
  amount: BigInt(amount),
  sourceType,
});

/**
 * Known set (October 2026): a stay invoiced with VAT and tourist tax, a Mixx deposit then the
 * invoice, a cash payment, a city-ledger transfer and its settlement by card, a credit note, a
 * loyalty-points payment, a cash shortage, a cash movement and a goods receipt.
 */
const sources = (): AccountingSources => ({
  propertyId: 'p',
  from: '2026-10-01',
  to: '2026-10-31',
  folios: {
    F1: { id: 'F1', number: 'F-1', kind: 'STAY', companyId: null },
    F2: { id: 'F2', number: 'F-2', kind: 'COMPANY', companyId: 'C1' },
  },
  lines: [
    line('l1', 'F1', '2026-10-05', 'ROOM', 'ROOM', 50_000),
    line('l2', 'F1', '2026-10-05', 'TAX', 'TVA18', 9_000),
    line('l3', 'F1', '2026-10-05', 'TAX', 'TS', 1_000),
    line('l4', 'F1', '2026-10-05', 'EXTRA', 'RES', 10_000),
    line('l5', 'F1', '2026-10-05', 'TAX', 'TVA18', 1_800),
    line('t1', 'F2', '2026-10-06', 'ADJUSTMENT', 'CITY_LEDGER', 21_800, 'city_ledger_transfer'),
    line('c1', 'F1', '2026-10-10', 'ROOM', 'ROOM', -10_000),
    line('c2', 'F1', '2026-10-10', 'TAX', 'TVA18', -1_800),
  ],
  documents: [
    { id: 'I1', number: 'FAC-1', kind: 'FINAL', folioId: 'F1', date: '2026-10-06', createdAt: '2026-10-06T10:00:00Z', lineIds: ['l1', 'l2', 'l3', 'l4', 'l5'] },
    { id: 'A1', number: 'AV-1', kind: 'CREDIT_NOTE', folioId: 'F1', date: '2026-10-10', createdAt: '2026-10-10T10:00:00Z', lineIds: ['c1', 'c2'] },
  ],
  folioInvoices: [
    { id: 'I1', number: 'FAC-1', kind: 'FINAL', folioId: 'F1', date: '2026-10-06', createdAt: '2026-10-06T10:00:00Z', lineIds: [] },
  ],
  deposits: [{ folioId: 'F1', date: '2026-10-03', amount: 20_000n }],
  payments: [
    { id: 'P0', folioId: 'F1', date: '2026-10-03', method: 'MIXX', amount: 20_000n, isDeposit: true, receipt: 'REC-0', reversalOfId: null, companyId: null },
    { id: 'P1', folioId: 'F1', date: '2026-10-06', method: 'CASH', amount: 30_000n, isDeposit: false, receipt: 'REC-1', reversalOfId: null, companyId: null },
    { id: 'P2', folioId: 'F1', date: '2026-10-06', method: 'CITY_LEDGER', amount: 21_800n, isDeposit: false, receipt: 'REC-2', reversalOfId: null, companyId: 'C1' },
    { id: 'P3', folioId: 'F2', date: '2026-10-20', method: 'CARD', amount: 21_800n, isDeposit: false, receipt: 'REC-3', reversalOfId: null, companyId: null },
    { id: 'P4', folioId: 'F1', date: '2026-10-10', method: 'LOYALTY_POINTS', amount: 5_000n, isDeposit: false, receipt: 'REC-4', reversalOfId: null, companyId: null },
  ],
  cashVariances: [{ sessionId: 'S1', date: '2026-10-31', amount: -500n, label: 'Ama 2026-10-31' }],
  cashMovements: [{ id: 'm0000000-1', date: '2026-10-31', type: 'OUT', amount: 2_000n, reason: 'Dépôt banque' }],
  receipts: [{ id: 'R1', date: '2026-10-15', number: 'BC-1', reference: 'BL-77', supplierId: 'S1', amount: 120_000n }],
  names: { departments: { ROOM: 'Hébergement', RES: 'Restaurant' }, taxes: { TVA18: 'TVA 18 %', TS: 'Taxe de séjour' }, companies: { C1: 'Acme' }, suppliers: { S1: 'Brasserie' } },
});

const simple = (e: Entry) =>
  e.lines.map((l) => [l.account, l.aux, Number(l.debit), Number(l.credit)] as const);
const of = (entries: Entry[], sourceType: Entry['sourceType'], sourceId?: string) =>
  entries.filter((e) => e.sourceType === sourceType && (!sourceId || e.sourceId === sourceId));

describe('SYSCOHADA journal entries (L22a)', () => {
  const r = buildEntries(params(), sources());

  it('balances every entry of the known set, with no missing mapping', () => {
    expect(r.missing).toEqual([]);
    expect(r.unbalanced).toEqual([]);
    for (const e of r.entries)
      expect(e.lines.reduce((t, l) => t + l.debit - l.credit, 0n), e.piece).toBe(0n);
    expect(r.totals.debit).toBe(r.totals.credit);
  });

  it('main courante: receivable against revenue HT and each tax; transfers are not revenue', () => {
    const [day] = of(r.entries, 'FOLIO_DAY');
    expect(of(r.entries, 'FOLIO_DAY')).toHaveLength(1);
    expect(day!.journal).toBe('VT');
    expect(day!.date).toBe('2026-10-05');
    expect(simple(day!)).toEqual([
      ['4111', '', 71_800, 0],
      ['7062', '', 0, 10_000],
      ['7061', '', 0, 50_000],
      ['447', '', 0, 1_000],
      ['4432', '', 0, 10_800],
    ]);
    expect(day!.lines.map((l) => l.analytic)).toEqual(['TST', 'TST-RES', 'TST-ROOM', 'TST', 'TST']);
  });

  it('credit note: reversal of revenue and VAT referenced by the credit note', () => {
    const [cn] = of(r.entries, 'CREDIT_NOTE');
    expect(cn!.reference).toBe('AV-1');
    expect(simple(cn!)).toEqual([
      ['4111', '', 0, 11_800],
      ['7061', '', 10_000, 0],
      ['4432', '', 1_800, 0],
    ]);
  });

  it('deposit to 419 then transferred to the receivable at the invoice', () => {
    expect(simple(of(r.entries, 'PAYMENT', 'P0')[0]!)).toEqual([
      ['5521', '', 20_000, 0],
      ['419', '', 0, 20_000],
    ]);
    expect(of(r.entries, 'PAYMENT', 'P0')[0]!.journal).toBe('MX');
    const [t] = of(r.entries, 'DEPOSIT_TRANSFER');
    expect(t!.journal).toBe('OD');
    expect(t!.reference).toBe('FAC-1');
    expect(simple(t!)).toEqual([
      ['419', '', 20_000, 0],
      ['4111', '', 0, 20_000],
    ]);
  });

  it('city ledger: transfer in OD (411 + auxiliary), settlement in the bank journal', () => {
    const [tr] = of(r.entries, 'PAYMENT', 'P2');
    expect(tr!.journal).toBe('OD');
    expect(simple(tr!)).toEqual([
      ['411', 'CACME', 21_800, 0],
      ['4111', '', 0, 21_800],
    ]);
    const [st] = of(r.entries, 'PAYMENT', 'P3');
    expect(st!.journal).toBe('BQ');
    expect(simple(st!)).toEqual([
      ['521', '', 21_800, 0],
      ['411', 'CACME', 0, 21_800],
    ]);
  });

  it('cash payment, points payment, cash shortage, cash movement and goods receipt', () => {
    expect(of(r.entries, 'PAYMENT', 'P1')[0]!.journal).toBe('CA');
    expect(simple(of(r.entries, 'PAYMENT', 'P4')[0]!)).toEqual([
      ['4198', '', 5_000, 0],
      ['4111', '', 0, 5_000],
    ]);
    expect(of(r.entries, 'PAYMENT', 'P4')[0]!.journal).toBe('OD');
    const [v] = of(r.entries, 'CASH_VARIANCE');
    expect(v!.journal).toBe('CA');
    expect(simple(v!)).toEqual([
      ['571', '', 0, 500],
      ['658', '', 500, 0],
    ]);
    expect(simple(of(r.entries, 'CASH_MOVEMENT')[0]!)).toEqual([
      ['571', '', 0, 2_000],
      ['585', '', 2_000, 0],
    ]);
    const [gr] = of(r.entries, 'GOODS_RECEIPT');
    expect(gr!.journal).toBe('HA');
    expect(gr!.reference).toBe('BL-77');
    expect(simple(gr!)).toEqual([
      ['602', '', 120_000, 0],
      ['401', 'FSUP', 0, 120_000],
    ]);
  });

  it('trial balance: guest receivable settled, totals equal to sales, taxes and payments', () => {
    const tb = new Map(trialBalance(r.entries).map((b) => [`${b.account}|${b.aux}`, b.debit - b.credit]));
    // 71 800 charged − 11 800 credited − 20 000 deposit − 30 000 cash − 21 800 city ledger − 5 000 points.
    expect(tb.get('4111|')).toBe(-16_800n);
    expect(tb.get('411|CACME')).toBe(0n);
    expect(tb.get('419|')).toBe(0n);
    expect(tb.get('7061|')).toBe(-40_000n);
    expect(tb.get('4432|')).toBe(-9_000n);
    expect(tb.get('447|')).toBe(-1_000n);
  });

  it('stable piece numbers per journal and month, identical hash whatever the source order', () => {
    expect(r.entries.filter((e) => e.journal === 'OD').map((e) => e.piece)).toEqual([
      'OD2610-00001',
      'OD2610-00002',
      'OD2610-00003',
    ]);
    const s = sources();
    s.lines.reverse();
    s.payments.reverse();
    s.documents.reverse();
    expect(entriesHash(buildEntries(params(), s).entries)).toBe(entriesHash(r.entries));
  });

  it('lists the missing mappings instead of guessing an account', () => {
    const p = params();
    delete p.mappings.department.RES;
    delete p.mappings.paymentMethod.MIXX;
    p.mappings.company = {};
    const m = buildEntries(p, sources()).missing;
    expect(m.map((x) => `${x.kind}:${x.key}`)).toEqual(['COMPANY:C1', 'DEPARTMENT:RES', 'PAYMENT_METHOD:MIXX']);
    expect(m.find((x) => x.kind === 'COMPANY')!.label).toBe('Acme');
  });

  it('revenue at invoicing (setting INVOICE): one entry per invoice and credit note', () => {
    const inv = buildEntries(params({ recognition: 'INVOICE' }), sources());
    expect(inv.unbalanced).toEqual([]);
    const sales = inv.entries.filter((e) => e.journal === 'VT');
    expect(sales.map((e) => [e.sourceType, e.date, e.reference])).toEqual([
      ['INVOICE', '2026-10-06', 'FAC-1'],
      ['CREDIT_NOTE', '2026-10-10', 'AV-1'],
    ]);
    expect(sales[0]!.lines[0]!.debit).toBe(71_800n);
  });
});

describe('Export files (L22a)', () => {
  const { entries } = buildEntries(params(), sources());

  it('GENERIC CSV: UTF-8 BOM, `;`, header, one row per entry line, line by line', () => {
    const buf = renderCsv(entries, 'GENERIC', 'XOF');
    expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const rows = buf.toString('utf8').slice(1).split('\r\n');
    expect(rows.pop()).toBe('');
    expect(rows[0]).toBe('Journal;Date;N° pièce;Compte;Compte auxiliaire;Libellé;Débit;Crédit;Référence;Analytique');
    const lines = entries.flatMap((e) => e.lines.map((l) => ({ e, l })));
    expect(rows).toHaveLength(lines.length + 1);
    lines.forEach(({ e, l }, i) =>
      expect(rows[i + 1]).toBe(
        [e.journal, e.date, e.piece, l.account, l.aux, l.label, String(l.debit), String(l.credit), e.reference, l.analytic].join(';'),
      ),
    );
    expect(sha256(renderCsv(entries, 'GENERIC', 'XOF'))).toBe(sha256(buf));
  });

  it('SAGE100: Windows-1252, no header, JJMMAA dates; ODOO: move fields on the first line only', () => {
    const sage = renderCsv(entries, 'SAGE100', 'XOF');
    expect(sage.includes(Buffer.from('Journal'))).toBe(false);
    const first = sage.toString('latin1').split('\r\n')[0]!.split(';');
    expect(first[0]).toBe(entries[0]!.journal);
    expect(first[1]).toBe(`${entries[0]!.date.slice(8, 10)}${entries[0]!.date.slice(5, 7)}${entries[0]!.date.slice(2, 4)}`);
    expect(sage.indexOf(0xe9)).toBeGreaterThan(-1); // « é » in one byte
    const odoo = exportRows(entries, 'ODOO', 'XOF');
    const e0 = entries[0]!;
    expect(odoo[0]!.slice(0, 3)).toEqual([e0.journal, e0.date, e0.piece]);
    expect(odoo[1]!.slice(0, 3)).toEqual(['', '', '']);
  });

  it('neutralises spreadsheet formulas in labels', () => {
    const e = { ...entries[0]!, lines: entries[0]!.lines.map((l) => ({ ...l, label: '=HYPERLINK("x")' })) };
    expect(renderCsv([e], 'GENERIC', 'XOF').toString('utf8')).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
