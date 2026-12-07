/**
 * Monthly closing (L22a, EX-55, every plan). Closing a month checks that every day is closed by
 * the night audit, that no cash session opened in the month is still open, that the mappings are
 * complete and the entries balanced, and that the previous month is closed; it then locks the
 * period (append-only `period_closings` revision CLOSE with the frozen parameters and the entries
 * hash). Reopening (`accounting.reopen`, sensitive) needs a motive and is a new REOPEN revision.
 */
import { accounting, type Prisma } from '@hm/database';
import { AppError } from '../../lib/errors.js';
import { invalid } from '../property/common.js';
import {
  failed,
  latestClosing,
  loadProperty,
  monthRange,
  n,
  periodEntries,
  shiftMonth,
  type ClosingRow,
  type ClosingSnapshot,
  type Ctx,
  type PropertyRow,
} from './common.js';

const day = (d: Date) => d.toISOString().slice(0, 10);
const dateOf = (s: string) => new Date(`${s}T00:00:00.000Z`);

export interface Check {
  key:
    | 'PERIOD_ENDED'
    | 'DAYS_AUDITED'
    | 'CASH_SESSIONS'
    | 'MAPPINGS'
    | 'BALANCED'
    | 'PREVIOUS_CLOSED'
    | 'NOT_CLOSED';
  ok: boolean;
  items: unknown[];
}

const toClosing = (c: ClosingRow, author?: string | null) => ({
  id: c.id,
  month: day(c.periodStart).slice(0, 7),
  action: c.action as 'CLOSE' | 'REOPEN',
  revision: c.revision,
  reason: c.reason,
  entryCount: c.entryCount,
  totalDebit: n(c.totalDebit),
  totalCredit: n(c.totalCredit),
  entriesHash: c.entriesHash,
  at: c.closedAt.toISOString(),
  by: c.createdBy,
  author: author ?? null,
});

async function authors(ctx: Ctx, rows: ClosingRow[]) {
  const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
  const users = ids.length
    ? await ctx.db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
    : [];
  return new Map(users.map((u) => [u.id, u.name]));
}

/** Months of the property (12 last ended months and the current one) with their state and history. */
export async function listClosings(ctx: Ctx, propertyId: string) {
  const prop = await loadProperty(ctx, propertyId);
  const current = prop.businessDate.slice(0, 7);
  const rows = await ctx.db.periodClosing.findMany({
    where: { propertyId },
    orderBy: [{ periodStart: 'desc' }, { revision: 'desc' }],
  });
  const names = await authors(ctx, rows);
  const months = new Set<string>([current]);
  for (let i = 1; i <= 12; i++) months.add(shiftMonth(current, -i));
  for (const r of rows) months.add(day(r.periodStart).slice(0, 7));
  const items = [...months]
    .sort()
    .reverse()
    .map((m) => {
      const history = rows.filter((r) => day(r.periodStart).slice(0, 7) === m);
      const latest = history[0];
      const range = monthRange(m);
      return {
        month: m,
        from: range.from,
        to: range.to,
        status:
          latest?.action === 'CLOSE'
            ? ('CLOSED' as const)
            : latest
              ? ('REOPENED' as const)
              : ('OPEN' as const),
        ended: range.to < prop.businessDate,
        latest: latest
          ? toClosing(latest, latest.createdBy ? names.get(latest.createdBy) : null)
          : null,
        history: history.map((h) => toClosing(h, h.createdBy ? names.get(h.createdBy) : null)),
      };
    });
  return { propertyId, businessDate: prop.businessDate, items };
}

async function runChecks(ctx: Ctx, prop: PropertyRow, month: string) {
  const range = monthRange(month);
  const closing = await latestClosing(ctx, prop.id, range.from);
  const checks: Check[] = [];
  checks.push({ key: 'NOT_CLOSED', ok: closing?.action !== 'CLOSE', items: [] });
  checks.push({
    key: 'PERIOD_ENDED',
    ok: range.to < prop.businessDate,
    items: [{ businessDate: prop.businessDate }],
  });

  // Every day of the month closed by the night audit.
  const audits = await ctx.db.nightAudit.findMany({
    where: {
      propertyId: prop.id,
      businessDate: { gte: dateOf(range.from), lte: dateOf(range.to) },
      lockedAt: { not: null },
    },
    select: { businessDate: true },
  });
  const audited = new Set(audits.map((a) => day(a.businessDate)));
  const missingDays: string[] = [];
  for (let d = range.from; d <= range.to; d = accounting.addDays(d, 1))
    if (!audited.has(d) && !(prop.closedThroughDate && d <= prop.closedThroughDate))
      missingDays.push(d);
  checks.push({ key: 'DAYS_AUDITED', ok: missingDays.length === 0, items: missingDays });

  // No cash session opened before the end of the month still open.
  const end = accounting.zonedMidnight(accounting.addDays(range.to, 1), prop.timezone);
  const open = await ctx.db.cashSession.findMany({
    where: { propertyId: prop.id, closedAt: null, openedAt: { lt: end } },
    select: { id: true, openedAt: true, user: { select: { name: true } } },
    orderBy: { openedAt: 'asc' },
  });
  checks.push({
    key: 'CASH_SESSIONS',
    ok: open.length === 0,
    items: open.map((s) => ({ id: s.id, user: s.user.name, openedAt: s.openedAt.toISOString() })),
  });

  // The previous month must be closed once the property has started closing its months.
  const prevFrom = monthRange(shiftMonth(month, -1)).from;
  const earlier = await ctx.db.periodClosing.findFirst({
    where: { propertyId: prop.id, periodStart: { lt: dateOf(range.from) }, action: 'CLOSE' },
    select: { id: true },
  });
  const prev = earlier ? await latestClosing(ctx, prop.id, prevFrom) : null;
  checks.push({
    key: 'PREVIOUS_CLOSED',
    ok: !earlier || prev?.action === 'CLOSE',
    items: earlier && prev?.action !== 'CLOSE' ? [prevFrom.slice(0, 7)] : [],
  });

  const pe = await periodEntries(ctx, prop, month, {
    closing: closing?.action === 'CLOSE' ? closing : null,
  });
  checks.push({ key: 'MAPPINGS', ok: pe.result.missing.length === 0, items: pe.result.missing });
  checks.push({
    key: 'BALANCED',
    ok: pe.result.unbalanced.length === 0 && pe.result.totals.debit === pe.result.totals.credit,
    items: pe.result.unbalanced,
  });
  return { range, closing, checks, pe };
}

export async function checkClosing(ctx: Ctx, propertyId: string, month: string) {
  const prop = await loadProperty(ctx, propertyId);
  const { checks, pe } = await runChecks(ctx, prop, month);
  return {
    month,
    ok: checks.every((c) => c.ok),
    checks,
    entryCount: pe.result.entries.length,
    totals: { debit: n(pe.result.totals.debit), credit: n(pe.result.totals.credit) },
  };
}

export async function closePeriod(ctx: Ctx, propertyId: string, month: string) {
  const prop = await loadProperty(ctx, propertyId);
  const { range, closing, checks, pe } = await runChecks(ctx, prop, month);
  const failing = checks.filter((c) => !c.ok);
  if (failing.length)
    throw new AppError('CONFLICT', undefined, {
      detail: `The period cannot be closed: ${failing.map((c) => c.key).join(', ')}`,
      meta: { reason: 'CLOSING_CHECKS_FAILED', checks },
    });
  const snapshot: ClosingSnapshot = { version: 1, params: pe.params };
  const row = await ctx.db.periodClosing.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: prop.id,
      periodStart: dateOf(range.from),
      periodEnd: dateOf(range.to),
      action: 'CLOSE',
      revision: (closing?.revision ?? 0) + 1,
      checks: checks as unknown as Prisma.InputJsonValue,
      snapshot: snapshot as unknown as Prisma.InputJsonValue,
      entryCount: pe.result.entries.length,
      totalDebit: pe.result.totals.debit,
      totalCredit: pe.result.totals.credit,
      entriesHash: accounting.entriesHash(pe.result.entries),
      createdBy: ctx.actorId,
    },
  });
  await ctx.audit({
    action: 'accounting.period.close',
    entity: 'period_closing',
    entityId: row.id,
    after: {
      month,
      revision: row.revision,
      entries: row.entryCount,
      debit: n(row.totalDebit),
      hash: row.entriesHash,
    },
  });
  return toClosing(row);
}

export async function reopenPeriod(ctx: Ctx, propertyId: string, month: string, reason: string) {
  const prop = await loadProperty(ctx, propertyId);
  const range = monthRange(month);
  const motive = reason.trim();
  if (motive.length < 10)
    throw invalid('reason', 'A motive of at least 10 characters is required', 'too_small');
  const closing = await latestClosing(ctx, prop.id, range.from);
  if (closing?.action !== 'CLOSE')
    throw failed('The period is not closed', { reason: 'NOT_CLOSED' });
  const later = await ctx.db.periodClosing.findMany({
    where: { propertyId: prop.id, periodStart: { gt: dateOf(range.from) } },
    orderBy: [{ periodStart: 'asc' }, { revision: 'desc' }],
    distinct: ['periodStart'],
  });
  const closedLater = later
    .filter((c) => c.action === 'CLOSE')
    .map((c) => day(c.periodStart).slice(0, 7));
  if (closedLater.length)
    throw failed('Reopen the later closed months first', {
      reason: 'LATER_PERIOD_CLOSED',
      months: closedLater,
    });
  const row = await ctx.db.periodClosing.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: prop.id,
      periodStart: dateOf(range.from),
      periodEnd: dateOf(range.to),
      action: 'REOPEN',
      revision: closing.revision + 1,
      reason: motive,
      checks: {},
      snapshot: {},
      createdBy: ctx.actorId,
    },
  });
  await ctx.audit({
    action: 'accounting.period.reopen',
    entity: 'period_closing',
    entityId: row.id,
    before: { month, revision: closing.revision, hash: closing.entriesHash },
    after: { month, revision: row.revision, reason: motive },
  });
  return toClosing(row);
}
