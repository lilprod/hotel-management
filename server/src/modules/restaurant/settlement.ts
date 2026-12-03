import type { z } from 'zod';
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
import { issueInvoice } from '../invoicing/index.js';
import { renderPdf } from '../notifications/jobs.js';
import { notificationDeps } from '../notifications/deps.js';
import { sellerParty } from '../folio/parties.js';
import { conflict, formatDay, invalid, num, parseDay } from '../property/common.js';
import { SRC_ORDER, requirePermission, TX_OPTS, type Ctx, type Tx } from './common.js';
import {
  activeStay,
  freeTableIfIdle,
  getOrder,
  loadOrder,
  lockOrder,
  moneyOf,
  orderEvent,
  orderInclude,
  specsOf,
  type OrderRow,
} from './orders.js';
import type { payBody, roomChargeBody, voidBody } from './schemas.js';
import { stockOnVoided } from './stock-hook.js';

type FolioRowT = Awaited<ReturnType<typeof lockFolio>>;

const noPending = (o: OrderRow) => {
  if (o.orderItems.some((i) => i.status === 'PENDING'))
    throw conflict('Send or remove the items not yet sent to the kitchen first', {
      reason: 'UNSENT_ITEMS',
    });
};

/** Posts the live lines of an order on a folio (one POS charge per line, its taxes beneath). */
async function postOrderLines(ctx: Ctx, tx: Tx, folio: FolioRowT, o: OrderRow) {
  const prop = await loadProperty(tx, folio.propertyId);
  const specs = await specsOf(tx, o.orderItems);
  let posted = 0;
  for (const i of o.orderItems) {
    const m = moneyOf(i, specs);
    if (i.status === 'VOID' || m.gross <= 0n) continue;
    await insertCharge(ctx, tx, folio, {
      type: 'POS',
      label: `${o.outlet.name} ${o.number} — ${i.label}`.slice(0, 250),
      departmentCode: i.departmentCode,
      qtyMilli: BigInt(i.qty) * 1000n,
      gross: m.gross,
      taxes: i.taxId && specs.get(i.taxId) ? [specs.get(i.taxId)!] : [],
      sourceType: SRC_ORDER,
      sourceId: o.id,
      orderId: o.id,
      businessDate: prop.businessDate,
    });
    posted += 1;
  }
  return { posted, businessDate: prop.businessDate };
}

async function closeOrder(
  ctx: Ctx,
  tx: Tx,
  o: OrderRow,
  status: 'PAID' | 'CHARGED_TO_ROOM',
  data: { folioId: string | null; stayId?: string | null; businessDate: string },
) {
  const closed = await tx.order.update({
    where: { id: o.id },
    data: {
      status,
      folioId: data.folioId,
      ...(data.stayId ? { stayId: data.stayId } : {}),
      businessDate: parseDay(data.businessDate),
      closedAt: new Date(),
      closedBy: ctx.userId,
    },
    include: orderInclude,
  });
  await freeTableIfIdle(tx, o.tableId);
  await orderEvent(tx, closed, status === 'PAID' ? 'paid' : 'charged_to_room', closed);
  return closed;
}

// ───────────────────────────── room charge ─────────────────────────────

/**
 * Imputation on the room (OP-52): the guest must be in house; one POS line per order line goes on
 * the folio of the stay, in the outlet's department and the current business date. Idempotent:
 * an order already charged is returned as is and nothing is posted twice.
 */
export async function chargeToRoom(ctx: Ctx, id: string, input: z.infer<typeof roomChargeBody>) {
  requirePermission(ctx, 'folio.charge_room', 'Charging a room needs folio.charge_room');
  const o0 = await loadOrder(ctx, id);
  if (o0.status === 'CHARGED_TO_ROOM')
    return { order: await getOrder(ctx, id), folioId: o0.folioId, alreadyCharged: true };
  const done = await ctx.db.$transaction(async (tx) => {
    const o = await lockOrder(tx, id);
    if (o.status === 'CHARGED_TO_ROOM') return { replay: true as const, order: o };
    if (o.status === 'PAID' || o.status === 'VOID')
      throw conflict('The order is closed', { reason: 'ORDER_CLOSED', status: o.status });
    if (o.folioId) throw conflict('The order is being settled', { reason: 'ORDER_BEING_SETTLED' });
    noPending(o);
    if (!o.orderItems.some((i) => i.status !== 'VOID'))
      throw conflict('The order is empty', { reason: 'EMPTY_ORDER' });
    const stayId = input.stayId ?? o.stayId;
    if (!stayId) throw invalid('stayId', 'A stay is required to charge a room', 'STAY_REQUIRED');
    const stay = await activeStay(tx, { stayId });
    if (!stay || stay.propertyId !== o.propertyId)
      throw conflict('The guest is not in house', { reason: 'NO_ACTIVE_STAY', stayId });
    if (o.guestId && !stay.guestIds.includes(o.guestId))
      throw conflict('The order guest is not part of this stay', { reason: 'GUEST_NOT_IN_STAY' });
    const folio0 = await ensureRoomFolio(ctx, tx, stay.reservationRoomId);
    const folio = await lockFolio(tx, folio0.id);
    assertOpen(folio);
    if (folio.currency !== o.currency)
      throw conflict('The folio currency differs from the order', { reason: 'CURRENCY_MISMATCH' });
    const { posted, businessDate } = await postOrderLines(ctx, tx, folio, o);
    await finishPosting(ctx, tx, folio, 'line_posted', { orderId: o.id });
    const closed = await closeOrder(ctx, tx, o, 'CHARGED_TO_ROOM', {
      folioId: folio.id,
      stayId: stay.stayId,
      businessDate,
    });
    await ctx.audit({
      action: 'restaurant.order.charge_room',
      entity: 'order',
      entityId: o.id,
      after: { folioId: folio.id, stayId: stay.stayId, lines: posted, total: num(o.total) },
    });
    return { replay: false as const, order: closed, folioId: folio.id };
  }, TX_OPTS);
  return {
    order: await getOrder(ctx, id),
    folioId: done.replay ? done.order.folioId : done.folioId,
    alreadyCharged: done.replay,
  };
}

// ───────────────────────────── immediate payment ─────────────────────────────

/**
 * Immediate settlement through the cashier (OP-52): the order is posted on a walk-in folio, then
 * each payment goes through the folio payment service (cash session, change, loyalty points,
 * receipt number). When the balance reaches zero the order is closed (PAID). A partial payment
 * leaves the order open on its folio so the remaining modes can follow.
 */
export async function payOrder(ctx: Ctx, id: string, input: z.infer<typeof payBody>) {
  requirePermission(ctx, 'pos.pay', 'Taking a payment needs pos.pay');
  if (input.invoice)
    requirePermission(ctx, 'invoices.issue', 'Issuing an invoice needs invoices.issue');
  const o0 = await loadOrder(ctx, id);
  if (o0.status === 'PAID')
    return { order: await getOrder(ctx, id), folioId: o0.folioId, remaining: 0, alreadyPaid: true };
  const prep = await ctx.db.$transaction(async (tx) => {
    const o = await lockOrder(tx, id);
    if (o.status === 'PAID') return { alreadyPaid: true as const, folioId: o.folioId };
    if (o.status === 'CHARGED_TO_ROOM' || o.status === 'VOID')
      throw conflict('The order is closed', { reason: 'ORDER_CLOSED', status: o.status });
    noPending(o);
    if (!o.orderItems.some((i) => i.status !== 'VOID'))
      throw conflict('The order is empty', { reason: 'EMPTY_ORDER' });
    const prop = await loadProperty(tx, o.propertyId);
    // Everything offered: nothing to collect, the order closes at once.
    if (o.total === 0n && !o.folioId) {
      await closeOrder(ctx, tx, o, 'PAID', { folioId: null, businessDate: prop.businessDate });
      await ctx.audit({
        action: 'restaurant.order.pay',
        entity: 'order',
        entityId: o.id,
        after: { total: 0 },
      });
      return { alreadyPaid: true as const, folioId: null };
    }
    let folioId = o.folioId;
    if (!folioId) {
      const f = await createStandaloneFolio(ctx, tx, o.propertyId);
      const folio = await lockFolio(tx, f.id);
      await postOrderLines(ctx, tx, folio, o);
      await finishPosting(ctx, tx, folio, 'line_posted', { orderId: o.id });
      await tx.order.update({ where: { id: o.id }, data: { folioId: folio.id } });
      folioId = folio.id;
    }
    return { alreadyPaid: false as const, folioId };
  }, TX_OPTS);
  if (prep.alreadyPaid)
    return {
      order: await getOrder(ctx, id),
      folioId: prep.folioId,
      remaining: 0,
      alreadyPaid: true,
    };
  const folioId = prep.folioId!;

  for (const p of input.payments) {
    const sums = await folioSums(ctx.db as unknown as Tx, folioId);
    if (sums.balance <= 0n)
      throw conflict('The order is already settled', { reason: 'ALREADY_SETTLED' });
    if (p.amount !== undefined && BigInt(p.amount) > sums.balance)
      throw invalid('amount', 'The payment exceeds the amount due', 'TOO_LARGE');
    const guestId =
      p.method === 'LOYALTY_POINTS' ? (p.guestId ?? o0.guestId ?? undefined) : undefined;
    if (p.method === 'LOYALTY_POINTS' && !guestId)
      throw invalid('guestId', 'A member is required to pay with points', 'MEMBER_REQUIRED');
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
    return {
      order: await getOrder(ctx, id),
      folioId,
      remaining: num(remaining),
      alreadyPaid: false,
    };

  await ctx.db.$transaction(async (tx) => {
    const o = await lockOrder(tx, id);
    if (o.status === 'PAID') return;
    const folio = await lockFolio(tx, folioId);
    const prop = await loadProperty(tx, o.propertyId);
    await closeOrder(ctx, tx, o, 'PAID', { folioId, businessDate: prop.businessDate });
    if (!input.invoice) {
      await tx.folio.update({
        where: { id: folio.id },
        data: { status: 'CLOSED', closedAt: new Date() },
      });
      await publishFolioChanged(tx, folio, 'settled', { orderId: o.id });
    }
    await ctx.audit({
      action: 'restaurant.order.pay',
      entity: 'order',
      entityId: o.id,
      after: { folioId, total: num(o.total), methods: input.payments.map((p) => p.method) },
    });
  }, TX_OPTS);
  let invoiceId: string | null = null;
  if (input.invoice) {
    const guestId = o0.guestId ?? input.payments.find((p) => p.guestId)?.guestId;
    const inv = await issueInvoice(ctx, {
      folioId,
      ...(guestId ? { customer: { type: 'guest' as const, guestId } } : {}),
    });
    invoiceId = (inv as { id: string }).id;
  }
  return { order: await getOrder(ctx, id), folioId, remaining: 0, alreadyPaid: false, invoiceId };
}

// ───────────────────────────── cancellation ─────────────────────────────

/**
 * Cancels an order (`pos.void`, reason, audited). An open order is simply voided; a closed one is
 * undone by counter-entries — payments reversed, folio lines reversed — never deleted. An order
 * whose folio was invoiced needs a credit note first.
 */
export async function voidOrder(ctx: Ctx, id: string, input: z.infer<typeof voidBody>) {
  requirePermission(ctx, 'pos.void', 'Cancelling an order needs pos.void');
  const o0 = await loadOrder(ctx, id);
  if (o0.status === 'VOID') return getOrder(ctx, id);
  const businessDate = (await loadProperty(ctx.db as unknown as Tx, o0.propertyId)).businessDate;
  const total = o0.total;

  if (o0.folioId) {
    const folioId = o0.folioId;
    const invoiced = await ctx.db.invoice.count({
      where: { folioId, kind: { not: 'CREDIT_NOTE' } },
    });
    if (invoiced)
      throw conflict('The order was invoiced: issue a credit note', { reason: 'ORDER_INVOICED' });
    const folio0 = await ctx.db.folio.findFirstOrThrow({ where: { id: folioId } });
    if (o0.status === 'PAID' && folio0.status === 'CLOSED')
      await ctx.db.folio.update({
        where: { id: folioId },
        data: { status: 'OPEN', closedAt: null },
      });
    const payments = await ctx.db.folioPayment.findMany({
      where: { folioId, status: 'CONFIRMED', amount: { gt: 0n }, reversedById: null },
      orderBy: { createdAt: 'asc' },
    });
    for (const p of payments) await reversePayment(ctx, folioId, p.id, input.reason);
    await ctx.db.$transaction(async (tx) => {
      const folio = await lockFolio(tx, folioId);
      assertOpen(folio);
      const lines = await tx.folioLine.findMany({
        where: {
          folioId,
          orderId: id,
          sourceType: SRC_ORDER,
          reversalOfId: null,
          reversal: { is: null },
        },
        include: { reversal: { select: { id: true } } },
      });
      for (const l of lines) {
        const group = await lineGroup(tx, folio.id, l);
        await writeReversal(
          ctx,
          tx,
          folio,
          group,
          `Annulation commande (${input.reason}) : `,
          (await loadProperty(tx, folio.propertyId)).businessDate,
          input.reason,
        );
      }
      await finishPosting(ctx, tx, folio, 'line_reversed', { orderId: id });
      if (folio.kind === 'OTHER')
        await tx.folio.update({
          where: { id: folio.id },
          data: { status: 'CLOSED', closedAt: new Date() },
        });
      await refreshBalance(tx, folio.id);
    }, TX_OPTS);
  }

  await ctx.db.$transaction(async (tx) => {
    const o = await lockOrder(tx, id);
    if (o.status === 'VOID') return;
    await tx.order.update({
      where: { id },
      data: {
        status: 'VOID',
        voidReason: input.reason,
        voidedAt: new Date(),
        voidedBy: ctx.userId,
      },
    });
    await tx.orderAdjustment.create({
      data: {
        tenantId: ctx.tenantId,
        orderId: id,
        kind: 'VOID_ORDER',
        amount: total,
        reason: input.reason,
        businessDate: parseDay(businessDate),
        createdBy: ctx.userId,
      },
    });
    // Stock (L12): every line of the order that had consumed its recipe is put back.
    await stockOnVoided(
      ctx,
      tx,
      { id: o.id, number: o.number, propertyId: o.propertyId, outlet: o.outlet },
      o.orderItems.filter((i) => i.status !== 'PENDING').map((i) => i.id),
      input.reason,
    );
    await freeTableIfIdle(tx, o.tableId);
    const fresh = await tx.order.findFirstOrThrow({ where: { id }, include: orderInclude });
    await orderEvent(tx, fresh, 'voided', fresh);
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.order.void',
    entity: 'order',
    entityId: id,
    before: { status: o0.status, total: num(total) },
    after: { reason: input.reason },
  });
  return getOrder(ctx, id);
}

// ───────────────────────────── receipt ─────────────────────────────

/** 80 mm receipt of a settled order (PDF, via the document renderer). */
export async function orderReceipt(ctx: Ctx, id: string) {
  const o = await loadOrder(ctx, id);
  if (o.status !== 'PAID' && o.status !== 'CHARGED_TO_ROOM')
    throw conflict('The order is not settled', { reason: 'ORDER_NOT_SETTLED' });
  const specs = await specsOf(ctx.db, o.orderItems);
  const currency = o.currency;
  const live = o.orderItems.filter((i) => i.status !== 'VOID');
  const lines = live.map((i) => ({
    description: i.isComplimentary ? `${i.label} (offert)` : i.label,
    quantity: i.qty,
    total: { amount: num(moneyOf(i, specs).total), currency },
  }));
  let method: string;
  if (o.status === 'CHARGED_TO_ROOM') method = `Chambre ${o.room?.number ?? ''}`.trim();
  else {
    const pays = o.folioId
      ? await ctx.db.folioPayment.findMany({
          where: { folioId: o.folioId, status: 'CONFIRMED', amount: { gt: 0n } },
          select: { method: true },
        })
      : [];
    method = [...new Set(pays.map((p) => p.method as string))].join(' + ');
  }
  const db = ctx.db as unknown as Parameters<typeof sellerParty>[1];
  const seller = await sellerParty(ctx.services, db, ctx.tenantId, o.propertyId);
  const out = await renderPdf(ctx.services, {
    type: 'ticket',
    data: {
      number: o.number,
      issuedAt: o.businessDate ? formatDay(o.businessDate) : formatDay(o.createdAt),
      seller,
      lines,
      total: { amount: num(o.total), currency },
      ...(method ? { paymentMethod: method } : {}),
    },
    fileName: `${o.number}-ticket.pdf`,
    ...(ctx.userId ? { createdBy: ctx.userId } : {}),
  });
  const url = await notificationDeps(ctx.services).storage.signedUrl(out.key);
  await ctx.audit({
    action: 'restaurant.order.receipt',
    entity: 'order',
    entityId: id,
    after: { fileId: out.fileId },
  });
  return { number: o.number, fileId: out.fileId, url };
}

export { AppError };
