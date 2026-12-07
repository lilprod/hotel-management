import { accounting, type Prisma, type TransactionClient } from '@hm/database';
import { AppError } from '../../lib/errors.js';
import { asTx } from '../folio/repository.js';
import { assertPropertyAccess, formatDay, invalid, must } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { accountingSettings } from './settings.js';

export type Ctx = RCtx;
export type Tx = TransactionClient;


/** Plan feature of the journal exports (EX-50, Medium+); the closing (EX-55) is not gated. */
export const EXPORT_FEATURE = 'accounting_export';

export interface PropertyRow {
  id: string;
  name: string;
  timezone: string;
  currency: string;
  businessDate: string;
  closedThroughDate: string | null;
}

export async function loadProperty(ctx: Ctx, propertyId: string): Promise<PropertyRow> {
  assertPropertyAccess(ctx, propertyId);
  const p = must(
    await ctx.db.property.findFirst({
      where: { id: propertyId, deletedAt: null },
      select: { id: true, name: true, timezone: true, currency: true, businessDate: true, closedThroughDate: true },
    }),
    'Property',
  );
  return {
    ...p,
    businessDate: formatDay(p.businessDate),
    closedThroughDate: p.closedThroughDate ? formatDay(p.closedThroughDate) : null,
  };
}

export interface MonthRange {
  month: string;
  from: string;
  to: string;
}

export function monthRange(month: string): MonthRange {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw invalid('month', 'Expected YYYY-MM', 'BAD_MONTH');
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { month, from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Initials of the property name: « Hôtel 2 Février » → H2F. */
export function defaultPropertyCode(name: string): string {
  const words = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  const code = words.map((w) => (/^\d+$/.test(w) ? w : w[0])).join('').slice(0, 10);
  return code || 'PROP';
}

/** Current accounting parameters of a property (settings + resolved mappings). */
export async function currentParams(ctx: Ctx, p: PropertyRow): Promise<accounting.AccountingParams> {
  const scope = { tenantId: ctx.tenantId, propertyId: p.id };
  const get = <T>(def: { key: string; default: T }) => ctx.services.settings.get(def as never, scope) as Promise<T>;
  const [recognition, journals, code] = await Promise.all([
    get(accountingSettings.recognition),
    get(accountingSettings.journals),
    get(accountingSettings.propertyCode),
  ]);
  return {
    recognition,
    journals,
    propertyCode: code ?? defaultPropertyCode(p.name),
    currency: p.currency,
    mappings: await accounting.resolveMappings(asTx(ctx.db), { tenantId: ctx.tenantId, propertyId: p.id }),
  };
}

export type ClosingRow = Prisma.PeriodClosingGetPayload<object>;

/** Latest revision of a month's closing (its state), or null when never closed. */
export async function latestClosing(ctx: Ctx, propertyId: string, from: string): Promise<ClosingRow | null> {
  return ctx.db.periodClosing.findFirst({
    where: { propertyId, periodStart: new Date(`${from}T00:00:00.000Z`) },
    orderBy: { revision: 'desc' },
  });
}

export interface ClosingSnapshot {
  version: 1;
  params: accounting.AccountingParams;
}

export const snapshotParams = (c: ClosingRow): accounting.AccountingParams =>
  (c.snapshot as unknown as ClosingSnapshot).params;

export interface PeriodEntries {
  property: PropertyRow;
  range: MonthRange;
  closing: ClosingRow | null;
  locked: boolean;
  params: accounting.AccountingParams;
  result: accounting.BuildResult;
  /** Frozen period: the entries still hash to the value recorded at closing. */
  intact: boolean | null;
}

/** Entries of a month: frozen parameters when the month is closed, current ones otherwise. */
export async function periodEntries(
  ctx: Ctx,
  property: PropertyRow,
  month: string,
  opts: { closing?: ClosingRow | null } = {},
): Promise<PeriodEntries> {
  const range = monthRange(month);
  const closing = opts.closing !== undefined ? opts.closing : await latestClosing(ctx, property.id, range.from);
  const locked = closing?.action === 'CLOSE';
  const params = locked && closing ? snapshotParams(closing) : await currentParams(ctx, property);
  const sources = await ctx.db.$transaction((tx) =>
    accounting.loadAccountingSources(tx, {
      propertyId: property.id,
      from: range.from,
      to: range.to,
      timezone: property.timezone,
      recognition: params.recognition,
    }),
  );
  const result = accounting.buildEntries(params, sources);
  const intact = locked && closing ? accounting.entriesHash(result.entries) === closing.entriesHash : null;
  return { property, range, closing, locked, params, result, intact };
}

export const n = (v: bigint | number | null | undefined) => Number(v ?? 0);

export function failed(detail: string, meta: Record<string, unknown>): AppError {
  return new AppError('CONFLICT', undefined, { detail, meta });
}
