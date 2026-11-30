/**
 * Loyalty (OP-31, L9b): program and tiers, accounts, immutable points ledger, earning on invoices,
 * proportional reversal on credit notes, points as a payment method, FIFO expiry and tiers.
 *
 * Invariants:
 * - the ledger is append-only (trigger + hm_app grants); corrections are REVERSAL or ADJUST lines;
 * - `balance` and `lifetime_points` move only through `appendTx`, in the transaction that writes
 *   the ledger line, the account row locked `FOR UPDATE` (lock order: folio, then account);
 * - one earning per invoice, one redemption per folio payment (partial unique indexes).
 */
import { LOYALTY_SOURCES } from '@hm/shared';
import type { Prisma } from '@hm/database';
import type { z } from 'zod';
import { isUniqueViolation } from '../availability/inventory.js';
import { conflict, invalid, must, num, pageArgs, toPage } from '../property/common.js';
import { now, type RCtx } from '../reservations/context.js';
import { TX_OPTS } from '../reservations/service.js';
import {
  activeProgram,
  appendTx,
  earnedSince,
  ensureAccount,
  inactive,
  ledgerOf,
  lockAccount,
  rulesOf,
  type AccountRow,
  type ProgramRow,
  type TierRow,
  type Tx,
  type TxRow,
} from './repository.js';
import {
  computeEarn,
  creditNoteShare,
  dueLots,
  expiryOf,
  nextTier,
  progressOf,
  replayLots,
  type EarnLine,
} from './rules.js';
import type { adjustBody, programBody, tierBody, tierPatch, transactionsQuery } from './schemas.js';

const SRC = LOYALTY_SOURCES;
/** Typed view of the RLS app client (same delegates as a transaction client). */
const dbOf = (ctx: RCtx): Tx => ctx.db as unknown as Tx;
const asJson = (v: unknown) => v as Prisma.InputJsonValue;

// ─────────────────────────────── DTOs ───────────────────────────────

const toTier = (t: TierRow, accounts = 0) => ({
  id: t.id,
  programId: t.programId,
  code: t.code,
  name: t.name,
  minPoints: t.minPoints,
  discountPercent: Number(t.discountPercent),
  perks: Array.isArray(t.perks) ? (t.perks as string[]) : [],
  sort: t.sort,
  vip: t.vip,
  accounts,
});

const toTx = (t: TxRow & { reversal?: { id: string } | null }) => ({
  id: t.id,
  accountId: t.accountId,
  type: t.type,
  points: t.points,
  sourceType: t.sourceType,
  sourceId: t.sourceId,
  expiresAt: t.expiresAt?.toISOString() ?? null,
  lotId: t.lotId,
  reversalOfId: t.reversalOfId,
  reversedById: t.reversal?.id ?? null,
  note: t.note,
  meta: t.meta ?? null,
  createdAt: t.createdAt.toISOString(),
  createdBy: t.createdBy,
});

async function toProgram(db: Pick<Tx, 'loyaltyAccount'>, p: ProgramRow) {
  const counts = await db.loyaltyAccount.groupBy({
    by: ['tierId'],
    where: { programId: p.id },
    _count: { _all: true },
  });
  const count = (id: string) => counts.find((c) => c.tierId === id)?._count._all ?? 0;
  return {
    id: p.id,
    name: p.name,
    currency: p.currency,
    pointsPerUnit: p.pointsPerUnit,
    unitAmount: num(p.unitAmount),
    pointValue: num(p.pointValue),
    expiryMonths: p.expiryMonths,
    rules: rulesOf(p),
    autoEnroll: p.autoEnroll,
    isActive: p.isActive,
    tiers: [...p.loyaltyTiers]
      .sort((a, b) => a.minPoints - b.minPoints || a.sort - b.sort)
      .map((t) => toTier(t, count(t.id))),
    updatedAt: p.updatedAt.toISOString(),
  };
}

/** Points counting for the tier: rolling window (default 12 months) or lifetime. */
async function qualifyingOf(
  db: Pick<Tx, 'loyaltyTransaction'>,
  acc: AccountRow,
  program: ProgramRow,
  at: Date,
) {
  const policy = rulesOf(program).tierPolicy;
  if (policy.basis === 'LIFETIME') return acc.lifetimePoints;
  return Math.max(0, await earnedSince(db, acc.id, expiryOf(at, -policy.months)));
}

async function accountView(
  db: Pick<Tx, 'loyaltyTransaction'>,
  acc: AccountRow,
  program: ProgramRow,
  at: Date = now(),
) {
  const tiers = program.loyaltyTiers;
  const qualifying = await qualifyingOf(db, acc, program, at);
  const tier = tiers.find((t) => t.id === acc.tierId) ?? null;
  const { next, missing } = progressOf(tiers, acc.tierId, qualifying);
  const lots = replayLots(await ledgerOf(db, acc.id))
    .filter((l) => l.remaining > 0 && l.expiresAt)
    .sort((a, b) => a.expiresAt!.getTime() - b.expiresAt!.getTime())
    .slice(0, 5);
  return {
    id: acc.id,
    programId: acc.programId,
    guestId: acc.guestId,
    balance: acc.balance,
    balanceValue: acc.balance * num(program.pointValue),
    lifetimePoints: acc.lifetimePoints,
    qualifyingPoints: qualifying,
    tier: tier ? (({ accounts: _a, ...t }) => t)(toTier(tier)) : null,
    nextTier: next ? { id: next.id, name: next.name, minPoints: next.minPoints, missing } : null,
    expiringSoon: lots.map((l) => ({ points: l.remaining, expiresAt: l.expiresAt!.toISOString() })),
    createdAt: acc.createdAt.toISOString(),
  };
}
export type AccountView = Awaited<ReturnType<typeof accountView>>;

async function programOfAccount(
  db: Pick<Tx, 'loyaltyProgram'>,
  programId: string,
): Promise<ProgramRow> {
  return must(
    await db.loyaltyProgram.findFirst({
      where: { id: programId },
      include: { loyaltyTiers: { orderBy: [{ minPoints: 'asc' }, { sort: 'asc' }] } },
    }),
    'Loyalty program',
  );
}

// ─────────────────────────────── program and tiers ───────────────────────────────

/** The program shown in the settings: the active one, otherwise the last edited. */
async function currentProgram(db: Pick<Tx, 'loyaltyProgram'>) {
  return db.loyaltyProgram.findFirst({
    orderBy: [{ isActive: 'desc' }, { updatedAt: 'desc' }],
    include: { loyaltyTiers: { orderBy: [{ minPoints: 'asc' }, { sort: 'asc' }] } },
  });
}

export async function getProgram(ctx: RCtx) {
  const p = await currentProgram(dbOf(ctx));
  return { program: p ? await toProgram(dbOf(ctx), p) : null };
}

const oneActive = (err: unknown) =>
  isUniqueViolation(err)
    ? conflict('Another loyalty program is already active', { reason: 'ONE_ACTIVE_PROGRAM' })
    : err;

/** Creates or updates the tenant's program (one active program per tenant). */
export async function saveProgram(ctx: RCtx, body: z.infer<typeof programBody>) {
  const existing = await currentProgram(dbOf(ctx));
  const data = {
    name: body.name,
    currency: body.currency,
    pointsPerUnit: body.pointsPerUnit,
    unitAmount: BigInt(body.unitAmount),
    pointValue: BigInt(body.pointValue),
    expiryMonths: body.expiryMonths,
    rules: asJson(body.rules),
    autoEnroll: body.autoEnroll,
    isActive: body.isActive,
  };
  const saved = await (
    existing
      ? ctx.db.loyaltyProgram.update({ where: { id: existing.id }, data })
      : ctx.db.loyaltyProgram.create({ data: { ...data, tenantId: ctx.tenantId } })
  ).catch((err: unknown) => {
    throw oneActive(err);
  });
  await ctx.audit({
    action: existing ? 'loyalty.program.update' : 'loyalty.program.create',
    entity: 'loyalty_program',
    entityId: saved.id,
    ...(existing ? { before: asJson((await toProgram(dbOf(ctx), existing)) as unknown) } : {}),
    after: asJson({ ...body }),
  });
  return getProgram(ctx);
}

const tierData = (b: Partial<z.infer<typeof tierBody>>) => ({
  ...(b.code !== undefined ? { code: b.code } : {}),
  ...(b.name !== undefined ? { name: b.name } : {}),
  ...(b.minPoints !== undefined ? { minPoints: b.minPoints } : {}),
  ...(b.discountPercent !== undefined ? { discountPercent: b.discountPercent.toFixed(2) } : {}),
  ...(b.perks !== undefined ? { perks: asJson(b.perks) } : {}),
  ...(b.sort !== undefined ? { sort: b.sort } : {}),
  ...(b.vip !== undefined ? { vip: b.vip } : {}),
});

const duplicateCode = (err: unknown) =>
  isUniqueViolation(err)
    ? conflict('A tier with this code already exists', { reason: 'DUPLICATE_CODE' })
    : err;

export async function createTier(ctx: RCtx, body: z.infer<typeof tierBody>) {
  const p = await currentProgram(dbOf(ctx));
  if (!p) throw conflict('Create the loyalty program first', { reason: 'NO_PROGRAM' });
  const t = await ctx.db.loyaltyTier
    .create({
      data: {
        tenantId: ctx.tenantId,
        programId: p.id,
        ...tierData(body),
        code: body.code,
        name: body.name,
        minPoints: body.minPoints,
      },
    })
    .catch((err: unknown) => {
      throw duplicateCode(err);
    });
  await ctx.audit({
    action: 'loyalty.tier.create',
    entity: 'loyalty_tier',
    entityId: t.id,
    after: asJson(toTier(t)),
  });
  return toTier(t);
}

export async function updateTier(ctx: RCtx, id: string, body: z.infer<typeof tierPatch>) {
  const before = must(await ctx.db.loyaltyTier.findFirst({ where: { id } }), 'Tier');
  const t = await ctx.db.loyaltyTier
    .update({ where: { id }, data: tierData(body) })
    .catch((err: unknown) => {
      throw duplicateCode(err);
    });
  const accounts = await ctx.db.loyaltyAccount.count({ where: { tierId: id } });
  await ctx.audit({
    action: 'loyalty.tier.update',
    entity: 'loyalty_tier',
    entityId: id,
    before: asJson(toTier(before)),
    after: asJson(toTier(t)),
  });
  return toTier(t, accounts);
}

export async function deleteTier(ctx: RCtx, id: string) {
  const t = must(await ctx.db.loyaltyTier.findFirst({ where: { id } }), 'Tier');
  const accounts = await ctx.db.loyaltyAccount.count({ where: { tierId: id } });
  if (accounts > 0)
    throw conflict('Members hold this tier: change its threshold instead', {
      reason: 'TIER_IN_USE',
      accounts,
    });
  await ctx.db.loyaltyTier.delete({ where: { id } });
  await ctx.audit({
    action: 'loyalty.tier.delete',
    entity: 'loyalty_tier',
    entityId: id,
    before: asJson(toTier(t)),
  });
  return { deleted: true };
}

// ─────────────────────────────── accounts ───────────────────────────────

async function requireGuest(db: Pick<Tx, 'guest'>, guestId: string) {
  return must(await db.guest.findFirst({ where: { id: guestId } }), 'Guest');
}

/** Loyalty block of the guest file: active program, account (balance, tier, next tier, expiries). */
export async function guestLoyalty(ctx: RCtx, guestId: string) {
  await requireGuest(dbOf(ctx), guestId);
  const program = await activeProgram(dbOf(ctx));
  if (!program) return { program: null, account: null };
  const acc = await ctx.db.loyaltyAccount.findUnique({
    where: { programId_guestId: { programId: program.id, guestId } },
  });
  return {
    program: {
      id: program.id,
      name: program.name,
      currency: program.currency,
      pointValue: num(program.pointValue),
      autoEnroll: program.autoEnroll,
    },
    account: acc ? await accountView(dbOf(ctx), acc, program) : null,
  };
}

/** Manual enrolment (idempotent). */
export async function enroll(ctx: RCtx, guestId: string) {
  const g = await requireGuest(dbOf(ctx), guestId);
  if (g.deletedAt || g.anonymizedAt)
    throw conflict('A merged or anonymized guest cannot be enrolled', { reason: 'GUEST_INACTIVE' });
  const program = await activeProgram(dbOf(ctx));
  if (!program) throw inactive();
  const acc = await ctx.db.$transaction(
    (tx) => ensureAccount(tx, ctx.tenantId, program.id, guestId),
    TX_OPTS,
  );
  await ctx.audit({
    action: 'loyalty.enroll',
    entity: 'loyalty_account',
    entityId: acc.id,
    after: { guestId, programId: program.id },
  });
  return guestLoyalty(ctx, guestId);
}

async function loadAccount(db: Pick<Tx, 'loyaltyAccount'>, id: string) {
  return must(await db.loyaltyAccount.findFirst({ where: { id } }), 'Loyalty account');
}

export async function listTransactions(
  ctx: RCtx,
  accountId: string,
  q: z.infer<typeof transactionsQuery>,
) {
  await loadAccount(dbOf(ctx), accountId);
  const rows = await ctx.db.loyaltyTransaction.findMany({
    where: { accountId, ...(q.type ? { type: q.type } : {}) },
    include: { reversal: { select: { id: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...pageArgs(q),
  });
  return toPage(rows.map(toTx), q.limit);
}

/** Manual adjustment (`loyalty.adjust`, reason mandatory, audited). Credits expire like earnings. */
export async function adjust(ctx: RCtx, accountId: string, body: z.infer<typeof adjustBody>) {
  const a0 = await loadAccount(dbOf(ctx), accountId);
  const program = await programOfAccount(dbOf(ctx), a0.programId);
  const at = now();
  const out = await ctx.db.$transaction(async (tx) => {
    const acc = await lockAccount(tx, a0.id);
    const r = await appendTx(tx, ctx, acc, {
      type: 'ADJUST',
      points: body.points,
      sourceType: SRC.manual,
      note: body.reason,
      expiresAt: body.points > 0 ? expiryOf(at, program.expiryMonths) : null,
    });
    await ctx.audit({
      action: 'loyalty.adjust',
      entity: 'loyalty_transaction',
      entityId: r.row.id,
      before: { balance: acc.balance },
      after: {
        accountId: acc.id,
        points: body.points,
        balance: r.account.balance,
        reason: body.reason,
      },
    });
    return r;
  }, TX_OPTS);
  return {
    transaction: toTx(out.row),
    account: await accountView(dbOf(ctx), out.account, program),
  };
}

/**
 * Exact counter-entry of a ledger line (`loyalty.adjust`, reason). A redemption is reversed by
 * reversing its folio payment; an earning already partly reversed by a credit note cannot be.
 */
export async function reverseTransaction(ctx: RCtx, txId: string, reason: string) {
  const t0 = must(
    await ctx.db.loyaltyTransaction.findFirst({
      where: { id: txId },
      include: { reversal: { select: { id: true } } },
    }),
    'Loyalty transaction',
  );
  if (t0.type === 'REVERSAL')
    throw conflict('A reversal cannot be reversed', { reason: 'IS_REVERSAL' });
  if (t0.reversal)
    throw conflict('The transaction is already reversed', { reason: 'ALREADY_REVERSED' });
  if (t0.type === 'REDEEM' && t0.sourceType === SRC.folioPayment)
    throw conflict('Reverse the folio payment to give the points back', {
      reason: 'REVERSE_PAYMENT',
    });
  if (
    t0.type === 'EARN' &&
    (await ctx.db.loyaltyTransaction.count({ where: { lotId: t0.id, type: 'REVERSAL' } }))
  )
    throw conflict('A credit note already reversed part of this earning', {
      reason: 'PARTIALLY_REVERSED',
    });
  const a0 = await loadAccount(dbOf(ctx), t0.accountId);
  const program = await programOfAccount(dbOf(ctx), a0.programId);
  const at = now();
  const out = await ctx.db
    .$transaction(async (tx) => {
      const acc = await lockAccount(tx, a0.id);
      const r = await appendTx(tx, ctx, acc, {
        type: 'REVERSAL',
        points: -t0.points,
        reversalOfId: t0.id,
        sourceType: SRC.manual,
        note: reason,
        expiresAt: t0.points < 0 ? expiryOf(at, program.expiryMonths) : null,
        lifetimeDelta: t0.type === 'EARN' ? -t0.points : 0,
      });
      await ctx.audit({
        action: 'loyalty.reverse',
        entity: 'loyalty_transaction',
        entityId: t0.id,
        before: asJson(toTx(t0)),
        after: { reversalId: r.row.id, points: -t0.points, balance: r.account.balance, reason },
      });
      return r;
    }, TX_OPTS)
    .catch((err: unknown) => {
      if (isUniqueViolation(err))
        throw conflict('The transaction is already reversed', { reason: 'ALREADY_REVERSED' });
      throw err;
    });
  return {
    transaction: toTx(out.row),
    account: await accountView(dbOf(ctx), out.account, program),
  };
}

// ─────────────────────────────── tiers and VIP ───────────────────────────────

/**
 * Recomputes the tier of a locked account: upgrades are immediate (`upgrade`, after an earning),
 * downgrades happen in the daily job (`full`) when the policy allows them. A VIP tier sets
 * `guests.vip`; leaving it for a non-VIP tier clears the flag.
 */
export async function recalcTier(
  ctx: RCtx,
  tx: Tx,
  acc: AccountRow,
  program: ProgramRow,
  mode: 'upgrade' | 'full',
  at: Date = now(),
): Promise<{ account: AccountRow; changed: boolean }> {
  const tiers = program.loyaltyTiers;
  if (!tiers.length) return { account: acc, changed: false };
  const q = await qualifyingOf(tx, acc, program, at);
  const target = nextTier(tiers, acc.tierId, q, mode, rulesOf(program).tierPolicy.downgrade);
  const targetId = target?.id ?? null;
  if (targetId === acc.tierId) return { account: acc, changed: false };
  const before = tiers.find((t) => t.id === acc.tierId) ?? null;
  const updated = await tx.loyaltyAccount.update({
    where: { id: acc.id },
    data: { tierId: targetId },
  });
  const vip = target?.vip ?? false;
  if (vip !== (before?.vip ?? false))
    await tx.guest.update({ where: { id: acc.guestId }, data: { vip } });
  await ctx.audit({
    action: 'loyalty.tier.change',
    entity: 'loyalty_account',
    entityId: acc.id,
    before: { tierId: acc.tierId, tier: before?.code ?? null },
    after: { tierId: targetId, tier: target?.code ?? null, qualifyingPoints: q, vip, mode },
  });
  return { account: updated, changed: true };
}

// ─────────────────────────────── earning (invoices) ───────────────────────────────

interface CustomerRef {
  type?: string;
  id?: string | null;
}

/** Guest that earns: the invoice customer, followed through merges; none once anonymized. */
async function earningGuest(tx: Tx, snapshot: unknown): Promise<string | null> {
  const c = (snapshot ?? {}) as CustomerRef;
  if (c.type !== 'guest' || !c.id) return null;
  let id: string | null = c.id;
  for (let i = 0; id && i < 5; i++) {
    const g: { id: string; mergedIntoId: string | null; anonymizedAt: Date | null } | null =
      await tx.guest.findFirst({
        where: { id },
        select: { id: true, mergedIntoId: true, anonymizedAt: true },
      });
    if (!g || g.anonymizedAt) return null;
    if (!g.mergedIntoId) return g.id;
    id = g.mergedIntoId;
  }
  return null;
}

const asEarnLine = (l: {
  id: string;
  type: string;
  departmentCode: string | null;
  amount: bigint;
  sourceType: string | null;
  sourceId: string | null;
  reversalOfId: string | null;
}): EarnLine => ({
  id: l.id,
  type: l.type,
  departmentCode: l.departmentCode,
  amount: l.amount,
  sourceType: l.sourceType,
  sourceId: l.sourceId,
  reversalOfId: l.reversalOfId,
});

interface EarnMeta {
  invoiceNumber?: string;
  paidWithPoints?: number;
}

/** Part of the folio settled with points that earlier earnings of the folio did not exclude yet. */
async function pointsShareOf(tx: Tx, folioId: string, invoiceId: string): Promise<bigint> {
  const paid = await tx.folioPayment.aggregate({
    where: { folioId, method: 'LOYALTY_POINTS', status: { in: ['CONFIRMED', 'REVERSED'] } },
    _sum: { amount: true },
  });
  const others = await tx.invoice.findMany({
    where: { folioId, id: { not: invoiceId }, kind: { not: 'CREDIT_NOTE' } },
    select: { id: true },
  });
  const earlier = others.length
    ? await tx.loyaltyTransaction.findMany({
        where: { type: 'EARN', sourceType: SRC.invoice, sourceId: { in: others.map((o) => o.id) } },
        select: { meta: true },
      })
    : [];
  const excluded = earlier.reduce(
    (s, e) => s + BigInt((e.meta as EarnMeta | null)?.paidWithPoints ?? 0),
    0n,
  );
  const net = (paid._sum.amount ?? 0n) - excluded;
  return net > 0n ? net : 0n;
}

/**
 * Earning of an issued invoice (interim or final; credit notes and company invoices never earn),
 * in the issuing transaction (folio locked). Deterministic: lines excluding taxes × the program
 * rules, minus the share paid with points. Idempotent: one EARN per invoice.
 */
export async function earnForInvoice(ctx: RCtx, tx: Tx, invoiceId: string) {
  const program = await activeProgram(tx);
  if (!program) return null;
  const inv = await tx.invoice.findFirst({ where: { id: invoiceId } });
  if (
    !inv ||
    inv.kind === 'CREDIT_NOTE' ||
    inv.kind === 'COMPANY' ||
    inv.currency !== program.currency
  )
    return null;
  const guestId = await earningGuest(tx, inv.customerSnapshot);
  if (!guestId) return null;
  const done = await tx.loyaltyTransaction.findFirst({
    where: { type: 'EARN', sourceType: SRC.invoice, sourceId: inv.id },
  });
  if (done) return done;
  const lineIds = ((inv.totals as { lineIds?: string[] } | null)?.lineIds ?? []).filter(Boolean);
  if (!lineIds.length) return null;
  const sel = {
    id: true,
    type: true,
    departmentCode: true,
    amount: true,
    sourceType: true,
    sourceId: true,
    reversalOfId: true,
  } as const;
  const lines = (await tx.folioLine.findMany({ where: { id: { in: lineIds } }, select: sel })).map(
    asEarnLine,
  );
  const known = new Set(lines.map((l) => l.id));
  const missing = [
    ...new Set(
      lines
        .flatMap((l) => [l.reversalOfId, l.type === 'DISCOUNT' ? l.sourceId : null])
        .filter((x): x is string => !!x && !known.has(x)),
    ),
  ];
  const related = new Map(
    (missing.length
      ? await tx.folioLine.findMany({ where: { id: { in: missing } }, select: sel })
      : []
    ).map((l) => [l.id, asEarnLine(l)]),
  );
  const paidWithPoints = await pointsShareOf(tx, inv.folioId, inv.id);
  const rules = rulesOf(program);
  const res = computeEarn({
    lines,
    related,
    program: { pointsPerUnit: program.pointsPerUnit, unitAmount: program.unitAmount },
    rules,
    total: inv.total,
    paidWithPoints,
  });
  if (res.points <= 0) return null;
  let account = await tx.loyaltyAccount.findUnique({
    where: { programId_guestId: { programId: program.id, guestId } },
  });
  if (!account) {
    if (!program.autoEnroll) return null;
    account = await ensureAccount(tx, ctx.tenantId, program.id, guestId);
  }
  const at = now();
  const acc = await lockAccount(tx, account.id);
  const excluded = paidWithPoints > inv.total ? inv.total : paidWithPoints;
  const r = await appendTx(tx, ctx, acc, {
    type: 'EARN',
    points: res.points,
    sourceType: SRC.invoice,
    sourceId: inv.id,
    expiresAt: expiryOf(at, program.expiryMonths),
    lifetimeDelta: res.points,
    note: `Facture ${inv.number}`,
    meta: asJson({
      invoiceNumber: inv.number,
      folioId: inv.folioId,
      total: num(inv.total),
      paidWithPoints: num(excluded),
      weightedBase: res.weightedBase,
      base: res.base,
      byDepartment: res.byDepartment,
      pointsPerUnit: program.pointsPerUnit,
      unitAmount: num(program.unitAmount),
    }),
  });
  await recalcTier(ctx, tx, r.account, program, 'upgrade', at);
  await ctx.audit({
    action: 'loyalty.earn',
    entity: 'loyalty_transaction',
    entityId: r.row.id,
    after: { accountId: acc.id, invoiceId: inv.id, points: res.points, base: res.base },
  });
  return r.row;
}

/**
 * Credit note on an invoice that earned points: the earning is reversed proportionally to the
 * credited share (cumulated over the invoice's credit notes; all of it once fully credited). The
 * balance never goes negative: points already spent are not taken back (shortfall audited).
 */
export async function reverseForCreditNote(
  ctx: RCtx,
  tx: Tx,
  invoiceId: string,
  creditNoteId: string,
) {
  const earn = await tx.loyaltyTransaction.findFirst({
    where: { type: 'EARN', sourceType: SRC.invoice, sourceId: invoiceId },
    include: { reversal: { select: { id: true } } },
  });
  if (!earn || earn.reversal) return null;
  const inv = must(await tx.invoice.findFirst({ where: { id: invoiceId } }), 'Invoice');
  const notes = await tx.invoice.findMany({
    where: { creditNoteOfId: invoiceId },
    select: { total: true },
  });
  const credited = notes.reduce((s, n) => s + (n.total < 0n ? -n.total : n.total), 0n);
  const previous = await tx.loyaltyTransaction.findMany({
    where: { type: 'REVERSAL', sourceType: SRC.creditNote, lotId: earn.id },
    select: { points: true, meta: true },
  });
  const already = previous.reduce(
    (s, p) => s + -p.points + ((p.meta as { shortfall?: number } | null)?.shortfall ?? 0),
    0,
  );
  const share = creditNoteShare({
    earned: earn.points,
    alreadyReversed: already,
    invoiceTotal: inv.total,
    creditedTotal: credited,
    fullyCredited: inv.status === 'CREDITED',
  });
  if (share <= 0) return null;
  const acc = await lockAccount(tx, earn.accountId);
  const take = Math.min(share, acc.balance);
  const shortfall = share - take;
  let row: TxRow | null = null;
  if (take > 0) {
    row = (
      await appendTx(tx, ctx, acc, {
        type: 'REVERSAL',
        points: -take,
        lotId: earn.id,
        sourceType: SRC.creditNote,
        sourceId: creditNoteId,
        lifetimeDelta: -take,
        note: `Avoir sur la facture ${inv.number}`,
        meta: asJson({ invoiceId, share, shortfall }),
      })
    ).row;
  }
  await ctx.audit({
    action: 'loyalty.credit_note_reversal',
    entity: 'loyalty_account',
    entityId: acc.id,
    after: { invoiceId, creditNoteId, earned: earn.points, reversed: take, shortfall },
  });
  return row;
}

// ─────────────────────────────── redemption (payments) ───────────────────────────────

export interface RedemptionPlan {
  account: AccountRow;
  program: ProgramRow;
  points: number;
  amount: bigint;
}

/**
 * Prepares a payment with points, inside the payment transaction after the folio lock: active
 * program, guest account, points ↔ amount (points × point value), due lots expired first, then the
 * balance checked with the account locked `FOR UPDATE` (two concurrent redemptions serialise).
 */
export async function planRedemption(
  ctx: RCtx,
  tx: Tx,
  input: {
    guestId: string | null;
    points?: number | undefined;
    amount?: bigint | undefined;
    currency: string;
    due: bigint;
  },
): Promise<RedemptionPlan> {
  const program = await activeProgram(tx);
  if (!program) throw inactive();
  if (input.currency !== program.currency)
    throw invalid('method', `Loyalty points pay ${program.currency} folios only`, 'CURRENCY');
  if (!input.guestId)
    throw invalid('guestId', 'The folio has no guest: name the loyalty member', 'GUEST_REQUIRED');
  const value = program.pointValue;
  let points: number;
  if (input.points !== undefined) points = input.points;
  else if (input.amount !== undefined) {
    if (input.amount % value !== 0n)
      throw invalid(
        'amount',
        `The amount must be a multiple of the point value (${value})`,
        'POINT_MULTIPLE',
      );
    points = Number(input.amount / value);
  } else throw invalid('points', 'points or amount is required');
  if (points <= 0) throw invalid('points', 'Nothing to pay', 'NOTHING_TO_PAY');
  const amount = BigInt(points) * value;
  if (input.amount !== undefined && input.amount !== amount)
    throw invalid('amount', 'amount does not match points × point value', 'POINT_MULTIPLE');
  if (amount > input.due)
    throw invalid('points', 'Points cannot pay more than the folio balance', 'TOO_LARGE');
  const a0 = await tx.loyaltyAccount.findUnique({
    where: { programId_guestId: { programId: program.id, guestId: input.guestId } },
  });
  if (!a0) throw conflict('The guest is not a loyalty member', { reason: 'NO_LOYALTY_ACCOUNT' });
  const locked = await lockAccount(tx, a0.id);
  const { account } = await expireDue(ctx, tx, locked, now());
  if (account.balance < points)
    throw conflict('Not enough loyalty points', {
      reason: 'INSUFFICIENT_POINTS',
      balance: account.balance,
      requested: points,
    });
  return { account, program, points, amount };
}

/** Writes the REDEEM line of a recorded points payment (same transaction). */
export async function writeRedemption(
  ctx: RCtx,
  tx: Tx,
  plan: RedemptionPlan,
  paymentId: string,
  folioId: string,
) {
  const r = await appendTx(tx, ctx, plan.account, {
    type: 'REDEEM',
    points: -plan.points,
    sourceType: SRC.folioPayment,
    sourceId: paymentId,
    note: 'Paiement par points',
    meta: asJson({ folioId, amount: num(plan.amount), pointValue: num(plan.program.pointValue) }),
  });
  await ctx.audit({
    action: 'loyalty.redeem',
    entity: 'loyalty_transaction',
    entityId: r.row.id,
    after: { accountId: plan.account.id, paymentId, points: plan.points, amount: num(plan.amount) },
  });
  return r.row;
}

/** Reversal of a points payment: the points come back (REVERSAL of the REDEEM, fresh expiry). */
export async function reverseRedemption(
  ctx: RCtx,
  tx: Tx,
  paymentId: string,
  reversalPaymentId: string,
  reason: string,
) {
  const redeem = await tx.loyaltyTransaction.findFirst({
    where: { type: 'REDEEM', sourceType: SRC.folioPayment, sourceId: paymentId },
    include: { reversal: { select: { id: true } } },
  });
  if (!redeem || redeem.reversal) return null;
  const acc = await lockAccount(tx, redeem.accountId);
  const program = await programOfAccount(tx, acc.programId);
  const r = await appendTx(tx, ctx, acc, {
    type: 'REVERSAL',
    points: -redeem.points,
    reversalOfId: redeem.id,
    sourceType: SRC.paymentReversal,
    sourceId: reversalPaymentId,
    expiresAt: expiryOf(now(), program.expiryMonths),
    note: reason,
  });
  await ctx.audit({
    action: 'loyalty.redeem.reverse',
    entity: 'loyalty_transaction',
    entityId: redeem.id,
    after: { reversalId: r.row.id, paymentId, points: -redeem.points, reason },
  });
  return r.row;
}

// ─────────────────────────────── expiry ───────────────────────────────

/** Expires the due lots of a locked account (FIFO replay of its ledger): one EXPIRE per lot. */
export async function expireDue(ctx: RCtx, tx: Tx, acc: AccountRow, at: Date) {
  const due = dueLots(replayLots(await ledgerOf(tx, acc.id)), at);
  let account = acc;
  const expired: TxRow[] = [];
  for (const lot of due) {
    const points = Math.min(lot.remaining, account.balance);
    if (points <= 0) continue;
    const r = await appendTx(tx, ctx, account, {
      type: 'EXPIRE',
      points: -points,
      lotId: lot.id,
      sourceType: SRC.expiry,
      note: `Expiration des points du ${lot.createdAt.toISOString().slice(0, 10)}`,
      meta: asJson({ expiresAt: lot.expiresAt?.toISOString() ?? null }),
    });
    account = r.account;
    expired.push(r.row);
  }
  if (expired.length)
    await ctx.audit({
      action: 'loyalty.expire',
      entity: 'loyalty_account',
      entityId: acc.id,
      after: {
        lots: expired.length,
        points: expired.reduce((s, e) => s - e.points, 0),
        balance: account.balance,
      },
    });
  return { account, expired };
}

/**
 * Daily run of a tenant (job `loyalty-expiry`): expires the due lots of every member of the active
 * program and recomputes the tiers (downgrades included). One transaction per account; re-running
 * the same day changes nothing.
 */
export async function runExpiry(ctx: RCtx, at: Date = now()) {
  const program = await activeProgram(dbOf(ctx));
  const out = { accounts: 0, expired: 0, points: 0, tiersChanged: 0 };
  if (!program) return out;
  const ids = await ctx.db.loyaltyAccount.findMany({
    where: { programId: program.id },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  for (const { id } of ids) {
    await ctx.db.$transaction(async (tx) => {
      const acc = await lockAccount(tx, id);
      const { account, expired } = await expireDue(ctx, tx, acc, at);
      const t = await recalcTier(ctx, tx, account, program, 'full', at);
      out.accounts += 1;
      out.expired += expired.length;
      out.points += expired.reduce((s, e) => s - e.points, 0);
      if (t.changed) out.tiersChanged += 1;
    }, TX_OPTS);
  }
  return out;
}
