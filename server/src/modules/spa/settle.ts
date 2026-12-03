/**
 * Settlement shared by spa appointments and activity bookings (OP-62, OP-65), on the model of the
 * restaurant (L11): charge to the room folio of an in-house stay, or immediate payment through
 * the cashier on a walk-in folio (all modes, loyalty points included). Both are idempotent (the
 * source is stamped as settled, and `folio_lines_l13_source_key` forbids a second live posting).
 * A correction is a counter-entry: payments reversed, lines reversed, never deleted.
 */
import type { FolioLineType } from '@hm/database';
import { AppError } from '../../lib/errors.js';
import {
  assertOpen,
  folioSums,
  loadProperty,
  lockFolio,
  refreshBalance,
} from '../folio/repository.js';
import { publishFolioChanged } from '../folio/events.js';
import { recordPayment, reversePayment } from '../folio/payments.js';
import {
  createStandaloneFolio,
  ensureRoomFolio,
  finishPosting,
  insertCharge,
  lineGroup,
  writeReversal,
} from '../folio/service.js';
import type { FolioTaxSpec } from '../folio/tax-math.js';
import { issueInvoice } from '../invoicing/index.js';
import { conflict, invalid, num } from '../property/common.js';
import { activeStay, type StayInfo } from '../restaurant/orders.js';
import { requirePermission, TX_OPTS, type Ctx, type Tx } from './common.js';

export interface ChargeLine {
  type: FolioLineType;
  label: string;
  departmentCode: string;
  qty: number;
  gross: bigint;
  taxes: readonly FolioTaxSpec[];
  sourceType: string;
}

/** What a settleable source (appointment, activity booking) exposes to the settlement. */
export interface SettleState {
  id: string;
  propertyId: string;
  guestId: string;
  currency: string;
  folioId: string | null;
  settledAt: Date | null;
  stayId: string | null;
}

export interface SettleOps {
  /** Audit / message prefix (`spa.appointment`, `activities.booking`). */
  name: string;
  /** Locks the source row (`SELECT … FOR UPDATE`) and returns its state. */
  lock(tx: Tx): Promise<SettleState>;
  /** Throws when the source cannot be settled now; returns the lines to post. */
  lines(tx: Tx, s: SettleState): Promise<ChargeLine[]>;
  setFolio(tx: Tx, folioId: string): Promise<void>;
  markSettled(
    tx: Tx,
    data: {
      folioId: string | null;
      settlement: 'ROOM' | 'PAID';
      businessDate: string;
      stayId?: string;
    },
  ): Promise<void>;
  changed(tx: Tx): Promise<unknown>;
}

/** Guest of the source in house (the stay given, the source's, else the guest's own stay). */
export async function stayFor(
  tx: Tx,
  s: Pick<SettleState, 'guestId' | 'propertyId' | 'stayId'>,
  stayId?: string | null,
): Promise<StayInfo | null> {
  const id = stayId ?? s.stayId;
  if (id) return activeStay(tx, { stayId: id });
  const stay = await tx.stay.findFirst({
    where: {
      propertyId: s.propertyId,
      checkedOutAt: null,
      reservationRoom: {
        status: 'CHECKED_IN',
        reservationGuests: { some: { guestId: s.guestId } },
      },
    },
    orderBy: { checkedInAt: 'desc' },
    select: { id: true },
  });
  return stay ? activeStay(tx, { stayId: stay.id }) : null;
}

async function post(ctx: Ctx, tx: Tx, folioId: string, s: SettleState, lines: ChargeLine[]) {
  const folio = await lockFolio(tx, folioId);
  assertOpen(folio);
  if (folio.currency !== s.currency)
    throw conflict('The folio currency differs', { reason: 'CURRENCY_MISMATCH' });
  const prop = await loadProperty(tx, folio.propertyId);
  for (const l of lines)
    await insertCharge(ctx, tx, folio, {
      type: l.type,
      label: l.label.slice(0, 250),
      departmentCode: l.departmentCode,
      qtyMilli: BigInt(l.qty) * 1000n,
      gross: l.gross,
      taxes: l.taxes,
      sourceType: l.sourceType,
      sourceId: s.id,
      businessDate: prop.businessDate,
    });
  await finishPosting(ctx, tx, folio, 'line_posted', { sourceId: s.id });
  return { folio, businessDate: prop.businessDate };
}

/** Charge to the room folio of the in-house guest (idempotent). */
export async function chargeToRoom(ctx: Ctx, ops: SettleOps, stayId?: string) {
  requirePermission(ctx, 'folio.charge_room', 'Charging a room needs folio.charge_room');
  return ctx.db.$transaction(async (tx) => {
    const s = await ops.lock(tx);
    if (s.settledAt) return { folioId: s.folioId, alreadySettled: true };
    if (s.folioId)
      throw conflict('A payment is in progress on a walk-in folio', { reason: 'BEING_SETTLED' });
    const lines = await ops.lines(tx, s);
    const stay = await stayFor(tx, s, stayId);
    if (!stay || stay.propertyId !== s.propertyId)
      throw conflict('The guest is not in house', { reason: 'NO_ACTIVE_STAY' });
    if (!stay.guestIds.includes(s.guestId))
      throw conflict('The guest is not part of this stay', { reason: 'GUEST_NOT_IN_STAY' });
    const f0 = await ensureRoomFolio(ctx, tx, stay.reservationRoomId);
    const { folio, businessDate } = await post(ctx, tx, f0.id, s, lines);
    await ops.markSettled(tx, {
      folioId: folio.id,
      settlement: 'ROOM',
      businessDate,
      stayId: stay.stayId,
    });
    await ops.changed(tx);
    await ctx.audit({
      action: `${ops.name}.charge_room`,
      entity: ops.name.split('.')[1]!,
      entityId: s.id,
      after: {
        folioId: folio.id,
        stayId: stay.stayId,
        amount: num(lines.reduce((a, l) => a + l.gross, 0n)),
      },
    });
    return { folioId: folio.id, alreadySettled: false };
  }, TX_OPTS);
}

export interface PayInput {
  payments: {
    method: 'CASH' | 'CARD' | 'MIXX' | 'MOOV_MONEY' | 'BANK_TRANSFER' | 'LOYALTY_POINTS';
    amount?: number | undefined;
    tenderedAmount?: number | undefined;
    tenderedCurrency?: string | undefined;
    reference?: string | undefined;
    points?: number | undefined;
    guestId?: string | undefined;
  }[];
  invoice: boolean;
}

/**
 * Immediate payment: the charges go on a walk-in folio, each payment through the folio payment
 * service (cash session, change, loyalty points, receipt). A partial payment leaves the source
 * open on its folio; the last one settles it.
 */
export async function payNow(ctx: Ctx, ops: SettleOps, input: PayInput) {
  requirePermission(ctx, 'pos.pay', 'Taking a payment needs pos.pay');
  if (input.invoice)
    requirePermission(ctx, 'invoices.issue', 'Issuing an invoice needs invoices.issue');
  const prep = await ctx.db.$transaction(async (tx) => {
    const s = await ops.lock(tx);
    if (s.settledAt) return { done: true as const, folioId: s.folioId, guestId: s.guestId };
    if (s.folioId) return { done: false as const, folioId: s.folioId, guestId: s.guestId };
    const lines = await ops.lines(tx, s);
    const f = await createStandaloneFolio(ctx, tx, s.propertyId);
    await post(ctx, tx, f.id, s, lines);
    await ops.setFolio(tx, f.id);
    return { done: false as const, folioId: f.id, guestId: s.guestId };
  }, TX_OPTS);
  if (prep.done)
    return { folioId: prep.folioId, remaining: 0, alreadySettled: true, invoiceId: null };
  const folioId = prep.folioId;
  for (const p of input.payments) {
    const sums = await folioSums(ctx.db as unknown as Tx, folioId);
    if (sums.balance <= 0n) throw conflict('Already settled', { reason: 'ALREADY_SETTLED' });
    if (p.amount !== undefined && BigInt(p.amount) > sums.balance)
      throw invalid('amount', 'The payment exceeds the amount due', 'TOO_LARGE');
    const guestId = p.method === 'LOYALTY_POINTS' ? (p.guestId ?? prep.guestId) : undefined;
    await recordPayment(ctx, folioId, {
      method: p.method,
      amount: p.amount,
      tenderedAmount: p.tenderedAmount,
      tenderedCurrency: p.tenderedCurrency,
      reference: p.reference,
      points: p.points,
      guestId,
      isDeposit: false,
    });
  }
  const remaining = (await folioSums(ctx.db as unknown as Tx, folioId)).balance;
  if (remaining > 0n)
    return { folioId, remaining: num(remaining), alreadySettled: false, invoiceId: null };
  await ctx.db.$transaction(async (tx) => {
    const s = await ops.lock(tx);
    if (s.settledAt) return;
    const folio = await lockFolio(tx, folioId);
    const prop = await loadProperty(tx, s.propertyId);
    await ops.markSettled(tx, { folioId, settlement: 'PAID', businessDate: prop.businessDate });
    if (!input.invoice) {
      await tx.folio.update({
        where: { id: folio.id },
        data: { status: 'CLOSED', closedAt: new Date() },
      });
      await publishFolioChanged(tx, folio, 'settled', { sourceId: s.id });
    }
    await ops.changed(tx);
    await ctx.audit({
      action: `${ops.name}.pay`,
      entity: ops.name.split('.')[1]!,
      entityId: s.id,
      after: { folioId, methods: input.payments.map((p) => p.method) },
    });
  }, TX_OPTS);
  let invoiceId: string | null = null;
  if (input.invoice) {
    const inv = await issueInvoice(ctx, {
      folioId,
      customer: { type: 'guest' as const, guestId: prep.guestId },
    });
    invoiceId = (inv as { id: string }).id;
  }
  return { folioId, remaining: 0, alreadySettled: false, invoiceId };
}

/**
 * Counter-entry of everything posted for a source: its payments are reversed, then its folio lines
 * (and their taxes). A folio already invoiced needs a credit note first.
 */
export async function reversePostings(
  ctx: Ctx,
  folioId: string,
  sourceId: string,
  sourceTypes: readonly string[],
  reason: string,
) {
  const invoiced = await ctx.db.invoice.count({ where: { folioId, kind: { not: 'CREDIT_NOTE' } } });
  const folio0 = await ctx.db.folio.findFirstOrThrow({ where: { id: folioId } });
  if (invoiced && folio0.kind === 'OTHER')
    throw conflict('The settlement was invoiced: issue a credit note', { reason: 'INVOICED' });
  if (folio0.kind === 'OTHER') {
    if (folio0.status === 'CLOSED')
      await ctx.db.folio.update({
        where: { id: folioId },
        data: { status: 'OPEN', closedAt: null },
      });
    const payments = await ctx.db.folioPayment.findMany({
      where: { folioId, status: 'CONFIRMED', amount: { gt: 0n }, reversedById: null },
      orderBy: { createdAt: 'asc' },
    });
    for (const p of payments) await reversePayment(ctx, folioId, p.id, reason);
  }
  let reversed = 0;
  await ctx.db.$transaction(async (tx) => {
    const folio = await lockFolio(tx, folioId);
    assertOpen(folio);
    const prop = await loadProperty(tx, folio.propertyId);
    const lines = await tx.folioLine.findMany({
      where: {
        folioId,
        sourceId,
        sourceType: { in: [...sourceTypes] },
        reversalOfId: null,
        reversal: { is: null },
      },
      include: { reversal: { select: { id: true } } },
    });
    for (const l of lines) {
      const group = await lineGroup(tx, folio.id, l);
      const map = await writeReversal(
        ctx,
        tx,
        folio,
        group,
        `Contre-passation (${reason}) : `,
        prop.businessDate,
        reason,
      );
      reversed += map.size;
    }
    await finishPosting(ctx, tx, folio, 'line_reversed', { sourceId });
    if (folio.kind === 'OTHER')
      await tx.folio.update({
        where: { id: folio.id },
        data: { status: 'CLOSED', closedAt: new Date() },
      });
    await refreshBalance(tx, folio.id);
  }, TX_OPTS);
  return { reversed };
}

export { AppError };
