/**
 * File parsing of the import assistant: CSV (delimiter and encoding detection, BOM, quoted
 * fields, embedded line breaks) and Excel `.xlsx` (exceljs). Both give the same shape: headers
 * and rows of strings, each row keeping its number in the file (the header is row 1) so that an
 * error can be located by the person who owns the file.
 */
import ExcelJS from 'exceljs';
import { AppError } from '../../lib/errors.js';

export type SourceFormat = 'csv' | 'xlsx';
export type Encoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'windows-1252';

export interface ParsedRow {
  /** Row number in the file (the header is row 1). */
  rowNumber: number;
  cells: string[];
}

export interface ParsedFile {
  format: SourceFormat;
  delimiter: string | null;
  encoding: Encoding | null;
  headers: string[];
  rows: ParsedRow[];
}

export interface ParseLimits {
  maxRows: number;
  maxColumns: number;
}

export const DEFAULT_LIMITS: ParseLimits = { maxRows: 5000, maxColumns: 60 };

const bad = (code: string, detail: string, meta: Record<string, unknown> = {}) =>
  new AppError('VALIDATION_ERROR', undefined, {
    detail,
    errors: [{ path: 'file', message: detail, code }],
    meta: { reason: code, ...meta },
  });

// ───────────────────────────── encoding ─────────────────────────────

/** Decodes the bytes: BOM first, then strict UTF-8, otherwise Windows-1252 (Latin-1 + Excel quotes). */
export function decodeText(buf: Buffer): { text: string; encoding: Encoding } {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf)
    return { text: buf.subarray(3).toString('utf8'), encoding: 'utf-8-bom' };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe)
    return { text: buf.subarray(2).toString('utf16le'), encoding: 'utf-16le' };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    swapped.swap16();
    return { text: swapped.toString('utf16le'), encoding: 'utf-16be' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(buf), encoding: 'windows-1252' };
  }
}

// ───────────────────────────── CSV ─────────────────────────────

const DELIMITERS = [';', ',', '\t', '|'] as const;

/** Splits into physical lines, ignoring line breaks inside quotes. */
function physicalLines(text: string, max: number): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length && out.length < max; i++) {
    const c = text[i]!;
    if (c === '"') q = !q;
    if (!q && (c === '\n' || c === '\r')) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur && out.length < max) out.push(cur);
  return out;
}

function countOutsideQuotes(line: string, d: string): number {
  let q = false;
  let n = 0;
  for (const c of line) {
    if (c === '"') q = !q;
    else if (!q && c === d) n++;
  }
  return n;
}

/**
 * Delimiter: the candidate that splits the first lines into the same number (> 1) of columns,
 * most consistently; `;` wins ties (the French Excel default), then `,`.
 */
export function detectDelimiter(text: string): string {
  const lines = physicalLines(text, 12).filter((l) => l.trim() !== '');
  let best = ';';
  let bestScore = -1;
  for (const d of DELIMITERS) {
    const counts = lines.map((l) => countOutsideQuotes(l, d));
    const first = counts[0] ?? 0;
    if (first === 0) continue;
    const consistent = counts.filter((c) => c === first).length;
    const score = consistent * 1000 + first;
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

/** RFC 4180 records: quotes, doubled quotes, line breaks inside quotes, CRLF / LF / CR. */
export function parseCsvRecords(text: string, delimiter: string): { line: number; cells: string[] }[] {
  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let q = false;
  let line = 1;
  let startLine = 1;
  let pending = false;
  const endCell = () => {
    cells.push(cell);
    cell = '';
  };
  const endRecord = () => {
    endCell();
    records.push({ line: startLine, cells });
    cells = [];
    pending = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else {
        if (c === '\n') line++;
        cell += c;
      }
      continue;
    }
    if (c === '"' && cell === '') {
      q = true;
      pending = true;
    } else if (c === delimiter) {
      endCell();
      pending = true;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      if (pending || cell !== '' || cells.length) endRecord();
      line++;
      startLine = line;
    } else {
      cell += c;
      pending = true;
    }
  }
  if (pending || cell !== '' || cells.length) endRecord();
  return records;
}

const isBlank = (cells: readonly string[]) => cells.every((c) => c.trim() === '');

function finish(
  format: SourceFormat,
  raw: { line: number; cells: string[] }[],
  limits: ParseLimits,
  extra: { delimiter: string | null; encoding: Encoding | null },
): ParsedFile {
  const headerIdx = raw.findIndex((r) => !isBlank(r.cells));
  if (headerIdx < 0) throw bad('FILE_EMPTY', 'The file is empty');
  const head = raw[headerIdx]!;
  const headers = head.cells.map((h) => h.replace(/^\uFEFF/, '').trim());
  while (headers.length && headers[headers.length - 1] === '') headers.pop();
  if (headers.length > limits.maxColumns)
    throw bad('TOO_MANY_COLUMNS', `At most ${limits.maxColumns} columns`, { max: limits.maxColumns });
  if (headers.some((h) => h === '')) throw bad('EMPTY_HEADER', 'A column has no header');
  const seen = new Set<string>();
  for (const h of headers) {
    const k = h.toLowerCase();
    if (seen.has(k)) throw bad('DUPLICATE_HEADER', `Duplicate column header "${h}"`, { header: h });
    seen.add(k);
  }
  const rows: ParsedRow[] = [];
  for (const r of raw.slice(headerIdx + 1)) {
    if (isBlank(r.cells)) continue;
    const cells = headers.map((_, i) => (r.cells[i] ?? '').trim());
    rows.push({ rowNumber: r.line, cells });
    if (rows.length > limits.maxRows)
      throw bad('TOO_MANY_ROWS', `At most ${limits.maxRows} rows per import`, { max: limits.maxRows });
  }
  if (!rows.length) throw bad('NO_ROWS', 'The file has a header but no data row');
  return { format, headers, rows, ...extra };
}

export function parseCsv(buf: Buffer, limits: ParseLimits = DEFAULT_LIMITS): ParsedFile {
  if (!buf.length) throw bad('FILE_EMPTY', 'The file is empty');
  const { text, encoding } = decodeText(buf);
  if (text.includes('\u0000')) throw bad('NOT_TEXT', 'The file is not a text file');
  const delimiter = detectDelimiter(text);
  return finish('csv', parseCsvRecords(text, delimiter), limits, { delimiter, encoding });
}

// ───────────────────────────── XLSX ─────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0');

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date)
    return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') {
    const o = v as unknown as Record<string, unknown>;
    if ('richText' in o && Array.isArray(o.richText))
      return (o.richText as { text: string }[]).map((t) => t.text).join('');
    if ('result' in o) return cellText(o.result as ExcelJS.CellValue);
    if ('text' in o && typeof o.text === 'string') return o.text;
    if ('error' in o) return '';
  }
  return '';
}

export async function parseXlsx(buf: Buffer, limits: ParseLimits = DEFAULT_LIMITS): Promise<ParsedFile> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  } catch {
    throw bad('XLSX_INVALID', 'The file is not a valid Excel (.xlsx) workbook');
  }
  const sheet = wb.worksheets.find((s) => s.actualRowCount > 0);
  if (!sheet) throw bad('FILE_EMPTY', 'The workbook has no data');
  if (sheet.actualRowCount > limits.maxRows + 50)
    throw bad('TOO_MANY_ROWS', `At most ${limits.maxRows} rows per import`, { max: limits.maxRows });
  const width = Math.min(sheet.columnCount, limits.maxColumns + 1);
  const raw: { line: number; cells: string[] }[] = [];
  sheet.eachRow({ includeEmpty: false }, (row, n) => {
    const cells: string[] = [];
    for (let c = 1; c <= width; c++) cells.push(cellText(row.getCell(c).value));
    raw.push({ line: n, cells });
  });
  return finish('xlsx', raw, limits, { delimiter: null, encoding: null });
}

// ───────────────────────────── entry point ─────────────────────────────

const XLSX_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/** Parses a CSV or an Excel file; the kind is decided on the content (zip signature), not the name. */
export async function parseImportFile(
  buf: Buffer,
  fileName: string,
  limits: ParseLimits = DEFAULT_LIMITS,
): Promise<ParsedFile> {
  if (buf.subarray(0, 4).equals(XLSX_MAGIC)) return parseXlsx(buf, limits);
  if (/\.xlsx$/i.test(fileName)) throw bad('XLSX_INVALID', 'The file is not a valid Excel (.xlsx) workbook');
  if (/\.xls$/i.test(fileName))
    throw bad('XLS_UNSUPPORTED', 'Legacy .xls files are not supported: save as .xlsx or CSV');
  return parseCsv(buf, limits);
}
