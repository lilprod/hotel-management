/**
 * Renders a `TabularReport` as CSV, Excel (.xlsx, exceljs) or PDF (branded `report` document,
 * Handlebars-free HTML of @hm/templates -> PDF renderer). Amounts stay integers in minor units in
 * CSV and Excel; the PDF shows them formatted with the currency. Dates are the business dates of
 * the property; the generation stamp is written in the time zone of the property.
 */
import ExcelJS from 'exceljs';
import { formatMoney, money, type ReportFormat } from '@hm/shared';
import {
  normalizeBranding,
  renderDocumentHtml,
  type ReportDocumentData,
  type ReportSection,
} from '@hm/templates';
import { loadTenantMessaging } from '../notifications/branding-loader.js';
import { notificationDeps } from '../notifications/deps.js';
import { sellerParty } from '../folio/parties.js';
import { asTx } from '../folio/repository.js';
import { localStamp } from '../spa/time.js';
import type { Cell, Column, Section, TabularReport } from './reports.js';
import { formatDay, labelsFor, langOf } from './labels.js';
import type { Ctx } from './common.js';

export const FORMAT_MIME: Record<ReportFormat, string> = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

export interface RenderedReport {
  body: Buffer;
  contentType: string;
  fileName: string;
}

/** UTF-8 byte order mark: Excel opens the CSV as UTF-8. */
const BOM = String.fromCharCode(0xfeff);

const pad2 = (n: number) => String(Math.abs(n)).padStart(2, '0');

/** Basis points -> "66.67" (integer maths, dot decimal). */
export function bpText(bp: number): string {
  const sign = bp < 0 ? '-' : '';
  const a = Math.abs(bp);
  return `${sign}${Math.trunc(a / 100)}.${pad2(a % 100)}`;
}

function fileName(r: TabularReport, ext: string): string {
  const parts = [
    r.key,
    r.property?.name ?? 'all',
    r.from && r.to ? `${r.from}_${r.to}` : r.generatedAt.slice(0, 10),
  ];
  return `${parts
    .join('-')
    .normalize('NFD')
    .replace(/[^\w.-]+/g, '_')}.${ext}`;
}

// ───────────────────────────── CSV ─────────────────────────────

function csvCell(v: Cell, type: Column['type'], sep: string): string {
  if (v === null || v === undefined) return '';
  let s: string;
  if (typeof v === 'number') s = type === 'bp' ? bpText(v) : String(v);
  else s = v;
  // Spreadsheet formula injection: text starting with = + - @ is neutralised.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(r: TabularReport): RenderedReport {
  const sep = r.locale === 'en' ? ',' : ';';
  const L = labelsFor(r.locale);
  const line = (cells: string[]) => cells.join(sep);
  const out: string[] = [
    line([csvCell(r.title, 'text', sep)]),
    line([csvCell(r.subtitle, 'text', sep)]),
    line([
      csvCell(L('generatedOn'), 'text', sep),
      csvCell(localStamp(new Date(r.generatedAt), r.timezone), 'text', sep),
    ]),
  ];
  if (r.summary.length) {
    out.push('');
    for (const s of r.summary)
      out.push(line([csvCell(s.label, 'text', sep), csvCell(s.value, s.type, sep)]));
  }
  for (const s of r.sections) {
    out.push('');
    if (s.title) out.push(csvCell(s.title, 'text', sep));
    out.push(line(s.columns.map((c) => csvCell(c.label, 'text', sep))));
    for (const row of s.rows)
      out.push(line(row.map((v, i) => csvCell(v, s.columns[i]!.type, sep))));
    if (s.totals) out.push(line(s.totals.map((v, i) => csvCell(v, s.columns[i]!.type, sep))));
  }
  for (const note of r.notes) out.push('', csvCell(note, 'text', sep));
  return {
    body: Buffer.from(`${BOM}${out.join('\r\n')}\r\n`, 'utf8'),
    contentType: FORMAT_MIME.csv,
    fileName: fileName(r, 'csv'),
  };
}

// ───────────────────────────── Excel ─────────────────────────────

const XLSX_FMT: Partial<Record<Column['type'], string>> = {
  money: '#,##0',
  int: '#,##0',
  bp: '0.00',
  pct: '0.0',
  decimal: '0.0',
  date: 'yyyy-mm-dd',
};

function xlsxValue(v: Cell, type: Column['type']): ExcelJS.CellValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return type === 'bp' ? Number(bpText(v)) : v;
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(`${v}T00:00:00.000Z`);
  return v;
}

const sheetName = (s: string, used: Set<string>) => {
  let name = s.replace(/[\\/*?:[\]]/g, ' ').slice(0, 28) || 'Data';
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${name.slice(0, 25)} ${i}`;
  used.add(name.toLowerCase());
  return name;
};

export async function toXlsx(r: TabularReport): Promise<RenderedReport> {
  const L = labelsFor(r.locale);
  const wb = new ExcelJS.Workbook();
  wb.created = new Date(r.generatedAt);
  wb.creator = 'Hotel Management';
  const used = new Set<string>();
  const sections: Section[] = r.sections.length ? r.sections : [{ columns: [], rows: [] }];
  sections.forEach((s, idx) => {
    const ws = wb.addWorksheet(sheetName(s.title ?? r.title, used));
    if (idx === 0) {
      ws.addRow([r.title]).font = { bold: true, size: 14 };
      ws.addRow([r.subtitle]);
      ws.addRow([L('generatedOn'), localStamp(new Date(r.generatedAt), r.timezone)]);
      for (const x of r.summary) {
        const row = ws.addRow([x.label, xlsxValue(x.value, x.type)]);
        const fmt = XLSX_FMT[x.type];
        if (fmt) row.getCell(2).numFmt = fmt;
      }
      ws.addRow([]);
    }
    if (s.title && idx > 0) ws.addRow([s.title]).font = { bold: true };
    const head = ws.addRow(s.columns.map((c) => c.label));
    head.font = { bold: true };
    head.eachCell((c) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } };
    });
    const put = (cells: Cell[], bold = false) => {
      const row = ws.addRow(cells.map((v, i) => xlsxValue(v, s.columns[i]!.type)));
      row.eachCell({ includeEmpty: false }, (cell, n) => {
        const fmt = XLSX_FMT[s.columns[n - 1]?.type ?? 'text'];
        if (fmt) cell.numFmt = fmt;
      });
      if (bold) row.font = { bold: true };
    };
    for (const row of s.rows) put(row);
    if (s.totals) put(s.totals, true);
    s.columns.forEach((c, i) => {
      ws.getColumn(i + 1).width = Math.max(12, Math.min(40, c.label.length + 4));
    });
    if (idx === sections.length - 1 && r.notes.length) {
      ws.addRow([]);
      for (const note of r.notes) ws.addRow([note]).font = { italic: true };
    }
  });
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  return { body: buf, contentType: FORMAT_MIME.xlsx, fileName: fileName(r, 'xlsx') };
}

// ───────────────────────────── PDF ─────────────────────────────

function pdfCell(v: Cell, type: Column['type'], currency: string, lang: 'fr' | 'en'): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return type === 'date' ? formatDay(v, lang, 'short') : v;
  const comma = (s: string) => (lang === 'fr' ? s.replace('.', ',') : s);
  switch (type) {
    case 'money':
      return formatMoney(money(v, currency));
    case 'bp':
      return `${comma(bpText(v))} %`;
    case 'int':
      return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    case 'decimal':
    case 'pct':
      return comma(String(v));
    default:
      return String(v);
  }
}

function toSection(s: Section, r: TabularReport, lang: 'fr' | 'en'): ReportSection {
  const f = (cells: Cell[]) =>
    cells.map((v, i) => pdfCell(v, s.columns[i]!.type, r.currency, lang));
  return {
    ...(s.title ? { title: s.title } : {}),
    columns: s.columns.map((c) => ({
      label: c.label,
      align: c.type === 'text' || c.type === 'date' ? ('left' as const) : ('right' as const),
    })),
    rows: s.rows.map(f),
    ...(s.totals ? { totals: f(s.totals) } : {}),
  };
}

/** « Hôtel | 1 déc. 2026 - 5 déc. 2026 »: the sub-title with readable dates (the files keep ISO). */
function pdfSubtitle(r: TabularReport, lang: 'fr' | 'en'): string {
  if (!r.from || !r.to) return r.subtitle;
  const L = labelsFor(r.locale);
  return [
    r.property?.name ?? L('allProperties'),
    `${formatDay(r.from, lang)} - ${formatDay(r.to, lang)}`,
  ].join(' | ');
}

export async function reportDocument(ctx: Ctx, r: TabularReport): Promise<ReportDocumentData> {
  const lang = langOf(r.locale);
  const propertyId =
    r.property?.id ??
    (await ctx.db.property.findFirst({ where: { deletedAt: null }, select: { id: true } }))?.id;
  const hotel = propertyId
    ? await sellerParty(ctx.services, asTx(ctx.db), ctx.tenantId, propertyId)
    : { name: r.property?.name ?? '' };
  return {
    hotel,
    title: r.title,
    subtitle: pdfSubtitle(r, lang),
    generatedAt: r.generatedAt,
    summary: r.summary.map((s) => ({
      label: s.label,
      value: pdfCell(s.value, s.type, r.currency, lang),
    })),
    sections: r.sections.map((s) => toSection(s, r, lang)),
    notes: r.notes,
  };
}

export async function toPdf(ctx: Ctx, r: TabularReport): Promise<RenderedReport> {
  const data = await reportDocument(ctx, r);
  const tm = await loadTenantMessaging(ctx.services, ctx.tenantId);
  const html = renderDocumentHtml('report', data, normalizeBranding(tm.branding), r.locale);
  const pdf = await notificationDeps(ctx.services).providers.pdf.renderHtml(html, {
    paper: 'A4',
    marginsMm: 0,
  });
  return { body: pdf, contentType: FORMAT_MIME.pdf, fileName: fileName(r, 'pdf') };
}

export async function renderReport(
  ctx: Ctx,
  r: TabularReport,
  format: ReportFormat,
): Promise<RenderedReport> {
  if (format === 'csv') return toCsv(r);
  if (format === 'xlsx') return toXlsx(r);
  return toPdf(ctx, r);
}
