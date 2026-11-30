import { DEFAULT_LOYALTY_RULES, loyaltyRulesSchema, type LoyaltyRules } from '@hm/shared';
import type { Prisma, TransactionClient } from '@hm/database';
import { AppError } from '../../lib/errors.js';
import { conflict, must } from '../property/common.js';
import type { LedgerEntry } from './rules.js';

export type Tx = TransactionClient;
export type ProgramRow = Prisma.LoyaltyProgramGetPayload<{ include: { loyaltyTiers: true } }>;
export type TierRow = Prisma.LoyaltyTierGetPayload<object>;
export type AccountRow = Prisma.LoyaltyAccountGetPayload<object>;
export type TxRow = Prisma.LoyaltyTransactionGetPayload<object>;

/** Validated rules of a program; stored rules that no longer parse fall back to the defaults. */
export function rulesOf(p: Pick<ProgramRow, 'rules'>): LoyaltyRules {
  const r = loyaltyRulesSchema.safeParse(p.rules ?? {});
  return r.success ? r.data : DEFAULT_LOYALTY_RULES;
}

/** The tenant's active program with its tiers (one at most, partial unique index). */
export async function activeProgram(db: Pick<Tx, 'loyaltyProgram'>): Promise<ProgramRow | null> {
  return db.loyaltyProgram.findFirst({
    where: { isActive: true },
    include: { loyaltyTiers: { orderBy: [{ minPoints: 'asc' }, { sort: 'asc' }] } },
  });
}

export function inactive(): AppError {
  return new AppError('PRECONDITION_FAILED', undefined, {
    detail: 'No active loyalty program',
    meta: { reason: 'LOYALTY_PROGRAM_INACTIVE' },
  });
}

/** Locks the account row until the end of the transaction (`SELECT … FOR UPDATE`). */
export async function lockAccount(tx: Tx, id: string): Promise<AccountRow> {
  await tx.$queryRaw`SELECT id FROM loyalty_accounts WHERE id = ${id}::uuid FOR UPDATE`;
  return must(await tx.loyaltyAccount.findUnique({ where: { id } }), 'Loyalty account');
}

/** Account of a guest in a program, created when missing (concurrent enrolments converge). */
export async function ensureAccount(tx: Tx, tenantId: string, programId: string, guestId: string) {
  return tx.loyaltyAccount.upsert({
    where: { programId_guestId: { programId, guestId } },
    create: { tenantId, programId, guestId },
    update: {},
  });
}

export async function ledgerOf(
  tx: Pick<Tx, 'loyaltyTransaction'>,
  accountId: string,
): Promise<LedgerEntry[]> {
  const rows = await tx.loyaltyTransaction.findMany({
    where: { accountId },
    select: {
      id: true,
      type: true,
      points: true,
      createdAt: true,
      expiresAt: true,
      lotId: true,
      reversalOfId: true,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows;
}

export interface AppendInput {
  type: TxRow['type'];
  points: number;
  sourceType?: string | null;
  sourceId?: string | null;
  expiresAt?: Date | null;
  lotId?: string | null;
  reversalOfId?: string | null;
  meta?: Prisma.InputJsonValue;
  note?: string | null;
  /** Change of `lifetime_points` (earnings and their reversals only). */
  lifetimeDelta?: number;
  createdAt?: Date;
}

/**
 * Appends one ledger line and moves the cached balance / lifetime points of the (locked) account
 * in the same transaction. A debit beyond the balance is refused (the CHECK balance >= 0 is the
 * last line of defence).
 */
export async function appendTx(
  tx: Tx,
  ctx: { tenantId: string; actorId: string | null },
  account: AccountRow,
  input: AppendInput,
): Promise<{ row: TxRow; account: AccountRow }> {
  if (!Number.isSafeInteger(input.points) || input.points === 0)
    throw new Error('loyalty: invalid points');
  const balance = account.balance + input.points;
  if (balance < 0)
    throw conflict('Not enough loyalty points', {
      reason: 'INSUFFICIENT_POINTS',
      balance: account.balance,
      requested: -input.points,
    });
  const lifetime = Math.max(0, account.lifetimePoints + (input.lifetimeDelta ?? 0));
  const row = await tx.loyaltyTransaction.create({
    data: {
      tenantId: ctx.tenantId,
      accountId: account.id,
      type: input.type,
      points: input.points,
      sourceType: input.sourceType ?? null,
      sourceId: input.sourceId ?? null,
      expiresAt: input.expiresAt ?? null,
      lotId: input.lotId ?? null,
      reversalOfId: input.reversalOfId ?? null,
      ...(input.meta !== undefined ? { meta: input.meta } : {}),
      note: input.note ?? null,
      createdBy: ctx.actorId,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    },
  });
  const updated = await tx.loyaltyAccount.update({
    where: { id: account.id },
    data: { balance, lifetimePoints: lifetime },
  });
  return { row, account: updated };
}

/** Points earned (and earnings reversed) since `from`: the qualifying points of a rolling window. */
export async function earnedSince(
  tx: Pick<Tx, 'loyaltyTransaction'>,
  accountId: string,
  from: Date | null,
) {
  const rows = await tx.loyaltyTransaction.findMany({
    where: {
      accountId,
      ...(from ? { createdAt: { gte: from } } : {}),
      OR: [
        { type: 'EARN' },
        { type: 'REVERSAL', lot: { is: { type: 'EARN' } } },
        { type: 'REVERSAL', reversalOf: { is: { type: 'EARN' } } },
      ],
    },
    select: { points: true },
  });
  return rows.reduce((s, r) => s + r.points, 0);
}
