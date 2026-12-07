/** Preview of a month's journal entries and trial balance (L22a). */
import { accounting } from '@hm/database';
import { loadProperty, n, periodEntries, type Ctx, type PeriodEntries } from './common.js';

export const toEntry = (e: accounting.Entry) => ({
  journal: e.journal,
  date: e.date,
  piece: e.piece,
  label: e.label,
  reference: e.reference,
  sourceType: e.sourceType,
  lines: e.lines.map((l) => ({
    account: l.account,
    aux: l.aux,
    label: l.label,
    debit: n(l.debit),
    credit: n(l.credit),
    analytic: l.analytic,
  })),
});

export function summary(pe: PeriodEntries) {
  const journals = new Map<
    string,
    { code: string; entries: number; debit: number; credit: number }
  >();
  for (const e of pe.result.entries) {
    const j = journals.get(e.journal) ?? { code: e.journal, entries: 0, debit: 0, credit: 0 };
    j.entries += 1;
    for (const l of e.lines) {
      j.debit += n(l.debit);
      j.credit += n(l.credit);
    }
    journals.set(e.journal, j);
  }
  return {
    propertyId: pe.property.id,
    month: pe.range.month,
    from: pe.range.from,
    to: pe.range.to,
    currency: pe.params.currency,
    status: pe.locked ? ('CLOSED' as const) : ('OPEN' as const),
    source: pe.locked ? ('FROZEN' as const) : ('LIVE' as const),
    intact: pe.intact,
    recognition: pe.params.recognition,
    journalCodes: pe.params.journals,
    propertyCode: pe.params.propertyCode,
    journals: [...journals.values()].sort((a, b) => a.code.localeCompare(b.code)),
    entryCount: pe.result.entries.length,
    totals: { debit: n(pe.result.totals.debit), credit: n(pe.result.totals.credit) },
    balanced:
      pe.result.unbalanced.length === 0 && pe.result.totals.debit === pe.result.totals.credit,
    unbalanced: pe.result.unbalanced,
    missing: pe.result.missing,
  };
}

export async function previewEntries(
  ctx: Ctx,
  q: {
    propertyId: string;
    month: string;
    journal?: string | undefined;
    limit: number;
    offset: number;
  },
) {
  const prop = await loadProperty(ctx, q.propertyId);
  const pe = await periodEntries(ctx, prop, q.month);
  const names = new Map(
    (
      await ctx.db.ledgerAccount.findMany({
        where: { deletedAt: null },
        select: { code: true, name: true, toConfirm: true },
      })
    ).map((a) => [a.code, a]),
  );
  const filtered = q.journal
    ? pe.result.entries.filter((e) => e.journal === q.journal)
    : pe.result.entries;
  const balance = accounting.trialBalance(pe.result.entries).map((r) => ({
    account: r.account,
    name: names.get(r.account)?.name ?? null,
    toConfirm: names.get(r.account)?.toConfirm ?? false,
    aux: r.aux,
    debit: n(r.debit),
    credit: n(r.credit),
    balance: n(r.debit - r.credit),
  }));
  return {
    ...summary(pe),
    balance,
    entries: filtered.slice(q.offset, q.offset + q.limit).map(toEntry),
    filteredCount: filtered.length,
  };
}
