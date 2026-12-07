/**
 * Journal exports (L22a, EX-50, feature `accounting_export`): CSV or Excel in a format profile,
 * stored (S3, 5-minute signed URL), recorded in `accounting_exports` (period, journals, profile,
 * totals, SHA-256 of the file, author). A closed month is exported from its frozen parameters:
 * re-exporting it gives the same bytes (same hash).
 */
import { randomUUID } from 'node:crypto';
import { accounting, type Prisma } from '@hm/database';
import type { z } from 'zod';
import { notificationDeps } from '../notifications/deps.js';
import { must } from '../property/common.js';
import {
  failed,
  loadProperty,
  monthRange,
  n,
  periodEntries,
  type Ctx,
  type PeriodEntries,
  type PropertyRow,
} from './common.js';
import type { exportBody, exportsQuery } from './schemas.js';
import { renderXlsx } from './xlsx.js';

export const MIME = {
  CSV: 'text/csv; charset=utf-8',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;

type ExportRow = Prisma.AccountingExportGetPayload<object>;

const toExport = (e: ExportRow, author?: string | null) => ({
  id: e.id,
  propertyId: e.propertyId,
  from: e.periodStart.toISOString().slice(0, 10),
  to: e.periodEnd.toISOString().slice(0, 10),
  month: e.periodStart.toISOString().slice(0, 7),
  format: e.format as 'CSV' | 'XLSX',
  profile: e.profile as accounting.ExportProfile,
  journals: e.journals,
  currency: e.currency,
  entryCount: e.entryCount,
  lineCount: e.lineCount,
  totalDebit: n(e.totalDebit),
  totalCredit: n(e.totalCredit),
  fileHash: e.fileHash,
  fileName: e.fileName,
  stored: !!e.fileId,
  frozen: !!e.closingId,
  status: e.status,
  createdAt: e.createdAt.toISOString(),
  createdBy: e.createdBy,
  author: author ?? null,
});

interface Rendered {
  body: Buffer;
  hash: string;
  fileName: string;
  entries: accounting.Entry[];
}

/** Renders the selected journals of a month (deterministic). */
async function render(
  ctx: Ctx,
  pe: PeriodEntries,
  input: { journals: string[]; profile: accounting.ExportProfile; format: 'CSV' | 'XLSX' },
): Promise<Rendered> {
  const wanted = new Set(input.journals);
  const entries = wanted.size
    ? pe.result.entries.filter((e) => wanted.has(e.journal))
    : pe.result.entries;
  const ext = input.format === 'CSV' ? 'csv' : 'xlsx';
  const fileName = accounting.exportFileName(
    pe.params.propertyCode,
    pe.range.from,
    pe.range.to,
    input.profile,
    ext,
  );
  let body: Buffer;
  if (input.format === 'CSV')
    body = accounting.renderCsv(entries, input.profile, pe.params.currency);
  else {
    const names = new Map(
      (await ctx.db.ledgerAccount.findMany({ select: { code: true, name: true } })).map((a) => [
        a.code,
        a.name,
      ]),
    );
    body = await renderXlsx(entries, input.profile, pe.params.currency, {
      title: fileName,
      date: pe.range.to,
      balance: accounting
        .trialBalance(entries)
        .map((r) => ({ ...r, name: names.get(r.account) ?? null })),
    });
  }
  return { body, hash: accounting.sha256(body), fileName, entries };
}

function assertExportable(pe: PeriodEntries) {
  if (pe.result.missing.length)
    throw failed('Some account mappings are missing: complete them before exporting', {
      reason: 'MISSING_MAPPINGS',
      missing: pe.result.missing,
    });
  if (pe.result.unbalanced.length || pe.result.totals.debit !== pe.result.totals.credit)
    throw failed('Unbalanced entries', { reason: 'UNBALANCED', pieces: pe.result.unbalanced });
  if (pe.locked && pe.intact === false)
    throw failed('The closed period no longer matches its closing: reopen and close it again', {
      reason: 'CLOSING_MISMATCH',
    });
}

async function store(ctx: Ctx, key: string, r: Rendered, mime: string) {
  const stored = await notificationDeps(ctx.services).storage.put({
    key,
    body: r.body,
    contentType: mime,
    fileName: r.fileName,
  });
  return stored;
}

export async function createExport(ctx: Ctx, input: z.infer<typeof exportBody>) {
  const prop = await loadProperty(ctx, input.propertyId);
  const pe = await periodEntries(ctx, prop, input.month);
  assertExportable(pe);
  const journals = [...new Set(input.journals ?? [])].sort();
  const r = await render(ctx, pe, { journals, profile: input.profile, format: input.format });
  if (!r.entries.length)
    throw failed('No entry to export for this period and these journals', { reason: 'NO_ENTRIES' });
  const mime = MIME[input.format];
  const stored = await store(ctx, `accounting/exports/${randomUUID()}-${r.fileName}`, r, mime);
  const debit = r.entries.reduce((t, e) => t + e.lines.reduce((s, l) => s + l.debit, 0n), 0n);
  const credit = r.entries.reduce((t, e) => t + e.lines.reduce((s, l) => s + l.credit, 0n), 0n);
  const row = await ctx.db.$transaction(async (tx) => {
    const file = await tx.file.create({
      data: {
        tenantId: ctx.tenantId,
        key: stored.key,
        originalName: r.fileName,
        mime: mime.split(';')[0]!,
        size: BigInt(stored.size),
        checksum: r.hash,
        isSensitive: true,
        scanStatus: 'CLEAN',
        createdBy: ctx.actorId,
      },
    });
    return tx.accountingExport.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: prop.id,
        periodStart: new Date(`${pe.range.from}T00:00:00.000Z`),
        periodEnd: new Date(`${pe.range.to}T00:00:00.000Z`),
        format: input.format,
        profile: input.profile,
        journals,
        currency: pe.params.currency,
        entryCount: r.entries.length,
        lineCount: r.entries.reduce((t, e) => t + e.lines.length, 0),
        totalDebit: debit,
        totalCredit: credit,
        fileId: file.id,
        fileHash: r.hash,
        fileName: r.fileName,
        closingId: pe.locked ? (pe.closing?.id ?? null) : null,
        status: 'GENERATED',
        createdBy: ctx.actorId,
      },
    });
  });
  await ctx.audit({
    action: 'accounting.export',
    entity: 'accounting_export',
    entityId: row.id,
    after: {
      month: pe.range.month,
      profile: input.profile,
      format: input.format,
      journals,
      hash: r.hash,
      frozen: pe.locked,
    },
  });
  const url = await notificationDeps(ctx.services).storage.signedUrl(stored.key, 300);
  return { ...toExport(row), url };
}

export async function listExports(ctx: Ctx, q: z.infer<typeof exportsQuery>) {
  await loadProperty(ctx, q.propertyId);
  const rows = await ctx.db.accountingExport.findMany({
    where: {
      propertyId: q.propertyId,
      ...(q.month ? { periodStart: new Date(`${monthRange(q.month).from}T00:00:00.000Z`) } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: q.limit,
  });
  const userIds = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
  const users = userIds.length
    ? await ctx.db.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true },
      })
    : [];
  const name = new Map(users.map((u) => [u.id, u.name]));
  return { items: rows.map((r) => toExport(r, r.createdBy ? name.get(r.createdBy) : null)) };
}

/** Re-renders an export from its frozen closing (or the live period) — for preview and seeded rows. */
async function rerender(ctx: Ctx, row: ExportRow, prop: PropertyRow) {
  const closing = row.closingId
    ? must(await ctx.db.periodClosing.findFirst({ where: { id: row.closingId } }), 'Closing')
    : undefined;
  const pe = await periodEntries(
    ctx,
    prop,
    row.periodStart.toISOString().slice(0, 7),
    closing ? { closing } : {},
  );
  return render(ctx, pe, {
    journals: row.journals,
    profile: row.profile as accounting.ExportProfile,
    format: row.format as 'CSV' | 'XLSX',
  });
}

async function loadExport(ctx: Ctx, id: string) {
  const row = must(await ctx.db.accountingExport.findFirst({ where: { id } }), 'Export');
  const prop = await loadProperty(ctx, row.propertyId!);
  return { row, prop };
}

/** Signed URL of the stored file; a seeded (frozen) export is rebuilt and checked by its hash. */
export async function downloadExport(ctx: Ctx, id: string) {
  const { row, prop } = await loadExport(ctx, id);
  const storage = notificationDeps(ctx.services).storage;
  let key: string;
  if (row.fileId)
    key = must(await ctx.db.file.findFirst({ where: { id: row.fileId } }), 'File').key;
  else {
    if (!row.closingId)
      throw failed('The file of this export is not available', { reason: 'FILE_MISSING' });
    const r = await rerender(ctx, row, prop);
    if (r.hash !== row.fileHash)
      throw failed('The rebuilt file does not match the recorded hash', {
        reason: 'HASH_MISMATCH',
      });
    key = (
      await store(
        ctx,
        `accounting/exports/${row.id}/${r.fileName}`,
        r,
        MIME[row.format as 'CSV' | 'XLSX'],
      )
    ).key;
  }
  await ctx.audit({
    action: 'accounting.export.download',
    entity: 'accounting_export',
    entityId: row.id,
  });
  return { url: await storage.signedUrl(key, 300), name: row.fileName, hash: row.fileHash };
}

/** Table preview of an export's file (header + first rows) and whether it still has the same hash. */
export async function previewExport(ctx: Ctx, id: string, limit: number) {
  const { row, prop } = await loadExport(ctx, id);
  const r = await rerender(ctx, row, prop);
  const profile = row.profile as accounting.ExportProfile;
  const rows = accounting.exportRows(r.entries, profile, row.currency);
  return {
    export: toExport(row),
    columns: accounting.PROFILES[profile].columns,
    header: accounting.PROFILES[profile].header !== null,
    separator: accounting.PROFILES[profile].separator,
    encoding: accounting.PROFILES[profile].encoding,
    rows: rows.slice(0, limit),
    rowCount: rows.length,
    hash: r.hash,
    matches: r.hash === row.fileHash,
  };
}
