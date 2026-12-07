/**
 * Export profiles of the journal entries (L22a, EX-50). The target accounting software is not
 * chosen yet (doc 07 §11, doc 09 §10): the Sage 100 and Odoo layouts are HYPOTHESES to confirm with
 * the chartered accountant and the software's import settings.
 *
 *  - GENERIC: `;`, UTF-8 with BOM, header, ISO dates, one line per entry line.
 *  - SAGE100: Sage 100 Comptabilité « import paramétrable » — `;`, Windows-1252, no header,
 *    dates JJMMAA, label ≤ 35 characters, decimal comma.
 *  - ODOO: Odoo journal-entry import (`account.move` with `line_ids/…`) — `,`, UTF-8, technical
 *    header, ISO dates, the move fields only on the first line of each piece.
 */
import type { Entry, EntryLine } from './engine.js';

export const EXPORT_PROFILES = ['GENERIC', 'SAGE100', 'ODOO'] as const;
export type ExportProfile = (typeof EXPORT_PROFILES)[number];

export type Cell = string;
export interface ProfileDef {
  key: ExportProfile;
  separator: string;
  encoding: 'utf8-bom' | 'utf8' | 'windows-1252';
  header: string[] | null;
  /** Header used in the Excel file (always present there). */
  columns: string[];
  decimalMark: '.' | ',';
  row: (e: Entry, l: EntryLine, first: boolean, amount: (v: bigint) => string) => Cell[];
}

const iso = (d: string) => d;
const ddmmyy = (d: string) => `${d.slice(8, 10)}${d.slice(5, 7)}${d.slice(2, 4)}`;
const blankZero = (v: bigint, f: (v: bigint) => string) => (v === 0n ? '' : f(v));

export const GENERIC_COLUMNS = [
  'Journal',
  'Date',
  'N° pièce',
  'Compte',
  'Compte auxiliaire',
  'Libellé',
  'Débit',
  'Crédit',
  'Référence',
  'Analytique',
];

export const PROFILES: Record<ExportProfile, ProfileDef> = {
  GENERIC: {
    key: 'GENERIC',
    separator: ';',
    encoding: 'utf8-bom',
    header: GENERIC_COLUMNS,
    columns: GENERIC_COLUMNS,
    decimalMark: ',',
    row: (e, l, _f, amt) => [
      e.journal,
      iso(e.date),
      e.piece,
      l.account,
      l.aux,
      l.label,
      amt(l.debit),
      amt(l.credit),
      e.reference,
      l.analytic,
    ],
  },
  SAGE100: {
    key: 'SAGE100',
    separator: ';',
    encoding: 'windows-1252',
    header: null,
    columns: [
      'Code journal',
      'Date (JJMMAA)',
      'N° pièce',
      'N° compte général',
      'N° compte tiers',
      'Libellé écriture',
      'Débit',
      'Crédit',
      'N° facture',
      'Section analytique',
    ],
    decimalMark: ',',
    row: (e, l, _f, amt) => [
      e.journal,
      ddmmyy(e.date),
      e.piece,
      l.account,
      l.aux,
      l.label.slice(0, 35),
      blankZero(l.debit, amt),
      blankZero(l.credit, amt),
      e.reference.slice(0, 17),
      l.analytic,
    ],
  },
  ODOO: {
    key: 'ODOO',
    separator: ',',
    encoding: 'utf8',
    header: [
      'journal_id',
      'date',
      'ref',
      'line_ids/account_id',
      'line_ids/partner_id',
      'line_ids/name',
      'line_ids/debit',
      'line_ids/credit',
      'narration',
      'line_ids/analytic_distribution',
    ],
    columns: [
      'journal_id',
      'date',
      'ref',
      'line_ids/account_id',
      'line_ids/partner_id',
      'line_ids/name',
      'line_ids/debit',
      'line_ids/credit',
      'narration',
      'line_ids/analytic_distribution',
    ],
    decimalMark: '.',
    row: (e, l, first, amt) => [
      first ? e.journal : '',
      first ? iso(e.date) : '',
      first ? e.piece : '',
      l.account,
      l.aux,
      l.label,
      amt(l.debit),
      amt(l.credit),
      first ? e.reference : '',
      l.analytic,
    ],
  },
};

/** Minor units → decimal text with the currency's exponent (XOF: 0). */
export function amountText(v: bigint, exponent: number, mark: '.' | ','): string {
  if (exponent <= 0) return v.toString();
  const neg = v < 0n;
  const a = (neg ? -v : v).toString().padStart(exponent + 1, '0');
  return `${neg ? '-' : ''}${a.slice(0, -exponent)}${mark}${a.slice(-exponent)}`;
}

/** Number of decimals of a currency (XOF 0, EUR 2). */
export function currencyExponent(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 0;
  } catch {
    return 0;
  }
}

/** Rows of the export (header excluded), as cells. */
export function exportRows(entries: readonly Entry[], profile: ExportProfile, currency: string): Cell[][] {
  const def = PROFILES[profile];
  const exp = currencyExponent(currency);
  const amt = (v: bigint) => amountText(v, exp, def.decimalMark);
  const rows: Cell[][] = [];
  for (const e of entries) e.lines.forEach((l, i) => rows.push(def.row(e, l, i === 0, amt)));
  return rows;
}

function csvCell(v: string, sep: string): string {
  // Spreadsheet formula injection: text starting with = + @ or a control character is neutralised
  // (a leading minus is kept: amounts may be negative in other profiles).
  let s = /^[=+@\t\r]/.test(v) ? `'${v}` : v;
  s = s.replace(/[\r\n]+/g, ' ');
  return s.includes(sep) || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
}

// Windows-1252 code points 0x80–0x9F that differ from Latin-1.
const CP1252: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91,
  0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98,
  0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

export function encodeWindows1252(text: string): Buffer {
  const out = Buffer.alloc(text.length);
  let i = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    out[i++] = c < 0x80 || (c >= 0xa0 && c <= 0xff) ? c : (CP1252[c] ?? 0x3f);
  }
  return out.subarray(0, i);
}

/** CSV bytes of the entries in a profile (deterministic: no generation stamp). */
export function renderCsv(entries: readonly Entry[], profile: ExportProfile, currency: string): Buffer {
  const def = PROFILES[profile];
  const lines: string[] = [];
  if (def.header) lines.push(def.header.map((h) => csvCell(h, def.separator)).join(def.separator));
  for (const r of exportRows(entries, profile, currency))
    lines.push(r.map((c) => csvCell(c, def.separator)).join(def.separator));
  const text = `${lines.join('\r\n')}\r\n`;
  if (def.encoding === 'windows-1252') return encodeWindows1252(text);
  return Buffer.from(def.encoding === 'utf8-bom' ? `\uFEFF${text}` : text, 'utf8');
}

/** File name of an export: `ecritures-H2F-2026-11-GENERIC.csv`. */
export function exportFileName(propertyCode: string, from: string, to: string, profile: ExportProfile, ext: 'csv' | 'xlsx'): string {
  const period = from.slice(0, 7) === to.slice(0, 7) && from.endsWith('-01') ? from.slice(0, 7) : `${from}_${to}`;
  return `ecritures-${propertyCode}-${period}-${profile}.${ext}`.replace(/[^\w.-]+/g, '_');
}
