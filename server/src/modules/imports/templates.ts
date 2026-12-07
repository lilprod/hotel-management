/**
 * Downloadable file models (CSV and XLSX): headers of the entity in French or English and one
 * example line (Togo). The CSV is `;` separated, UTF-8 with BOM, CRLF — what French-language
 * Excel opens and saves natively.
 */
import ExcelJS from 'exceljs';
import { ENTITIES, type ImportEntity } from './fields.js';
import type { Locale } from './messages.js';

/** A cell starting with = + - @ would run as a formula in a spreadsheet: neutralised with `'`. */
export function neutralise(cell: string): string {
  return /^[=+\-@\t\r]/.test(cell) && !/^[+-]?\d[\d\s.,]*$/.test(cell) ? `'${cell}` : cell;
}

function csvCell(v: string, delimiter: string): string {
  const s = neutralise(v);
  return /[";\r\n,]/.test(s) || s.includes(delimiter) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: string[][], delimiter = ';'): Buffer {
  const text = rows.map((r) => r.map((c) => csvCell(c, delimiter)).join(delimiter)).join('\r\n') + '\r\n';
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
}

export function templateRows(entity: ImportEntity, locale: Locale): string[][] {
  const fields = ENTITIES[entity].fields;
  return [fields.map((f) => f[locale]), fields.map((f) => f.example)];
}

export const templateFileName = (entity: ImportEntity, locale: Locale, ext: 'csv' | 'xlsx') =>
  `${locale === 'fr' ? 'modele-import' : 'import-template'}-${entity.replace('_', '-')}.${ext}`;

export async function toXlsx(rows: string[][], sheet: string, widths?: number[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date('2026-01-01T00:00:00Z');
  const ws = wb.addWorksheet(sheet.slice(0, 31));
  for (const r of rows) ws.addRow(r.map((c) => neutralise(c)));
  const head = ws.getRow(1);
  head.font = { bold: true };
  head.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } };
  });
  ws.columns.forEach((col, i) => {
    col.width = widths?.[i] ?? Math.min(40, Math.max(14, ...rows.map((r) => (r[i] ?? '').length + 2)));
    // Text format: a phone number or a code keeps its zeros and never turns into a date.
    col.numFmt = '@';
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function buildTemplate(entity: ImportEntity, format: 'csv' | 'xlsx', locale: Locale) {
  const rows = templateRows(entity, locale);
  const fileName = templateFileName(entity, locale, format);
  if (format === 'csv')
    return { body: toCsv(rows), contentType: 'text/csv; charset=utf-8', fileName };
  return {
    body: await toXlsx(rows, ENTITIES[entity][locale]),
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileName,
  };
}
