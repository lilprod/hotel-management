import type { z } from 'zod';
import { conflict, invalid, must, num, parseDay } from '../property/common.js';
import { mulDivRound } from '../folio/tax-math.js';
import { businessDateOf, requirePermission, TX_OPTS, type Ctx } from './common.js';
import {
  assertEditable,
  fullOf,
  getOrder,
  loadOrder,
  lockOrder,
  moneyOf,
  orderEvent,
  orderInclude,
  recalc,
  specsOf,
} from './orders.js';
import type { compBody, discountBody } from './schemas.js';

/**
 * Discount on one line or on the whole order (OP-54): `restaurant.discounts.apply`, mandatory
 * reason, audited and kept in the append-only `order_adjustments`. Amounts are TTC integers;
 * an order-wide discount is shared over the lines in proportion to what they still charge.
 */
export async function applyDiscount(ctx: Ctx, id: string, input: z.infer<typeof discountBody>) {
  requirePermission(
    ctx,
    'restaurant.discounts.apply',
    'Applying a discount needs restaurant.discounts.apply',
  );
  const o = await loadOrder(ctx, id);
  assertEditable(o);
  const live = o.orderItems.filter((i) => i.status !== 'VOID' && !i.isComplimentary);
  const targets = input.itemId
    ? [
        must(
          live.find((i) => i.id === input.itemId),
          'Order item',
        ),
      ]
    : live;
  const open = targets
    .map((i) => ({ i, left: fullOf(i) - i.discountAmount }))
    .filter((t) => t.left > 0n);
  const capacity = open.reduce((s, t) => s + t.left, 0n);
  if (!open.length) throw conflict('Nothing left to discount', { reason: 'NOTHING_TO_DISCOUNT' });
  const total =
    input.percent !== undefined
      ? open.reduce((s, t) => s + mulDivRound(t.left, BigInt(input.percent!), 100n), 0n)
      : BigInt(input.amount!);
  if (total > capacity)
    throw invalid('amount', 'The discount exceeds what the order charges', 'DISCOUNT_TOO_LARGE');
  if (total <= 0n) throw invalid('amount', 'Nothing to discount', 'NOTHING_TO_DISCOUNT');

  // Largest-remainder split so the lines add up exactly to the discount.
  const shares = open.map((t) => ({
    t,
    share:
      input.percent !== undefined
        ? mulDivRound(t.left, BigInt(input.percent), 100n)
        : (t.left * total) / capacity,
    frac: input.percent !== undefined ? 0n : (t.left * total) % capacity,
  }));
  if (input.percent === undefined) {
    let rest = total - shares.reduce((s, x) => s + x.share, 0n);
    for (const x of [...shares].sort((a, b) => (b.frac > a.frac ? 1 : b.frac < a.frac ? -1 : 0))) {
      if (rest <= 0n) break;
      if (x.share < x.t.left) {
        x.share += 1n;
        rest -= 1n;
      }
    }
  }
  const businessDate = await businessDateOf(ctx.db, o.propertyId);
  await ctx.db.$transaction(async (tx) => {
    await lockOrder(tx, id);
    for (const x of shares)
      if (x.share > 0n)
        await tx.orderItem.update({
          where: { id: x.t.i.id },
          data: {
            discountAmount: x.t.i.discountAmount + x.share,
            discountReason: input.reason,
          },
        });
    await tx.orderAdjustment.create({
      data: {
        tenantId: ctx.tenantId,
        orderId: id,
        orderItemId: input.itemId ?? null,
        kind: 'DISCOUNT',
        amount: total,
        percent: input.percent ?? null,
        reason: input.reason,
        businessDate: parseDay(businessDate),
        createdBy: ctx.userId,
      },
    });
    await recalc(tx, id);
    const fresh = await tx.order.findFirstOrThrow({ where: { id }, include: orderInclude });
    await orderEvent(tx, fresh, 'discount', fresh);
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.order.discount',
    entity: 'order',
    entityId: id,
    after: {
      amount: num(total),
      percent: input.percent ?? null,
      itemId: input.itemId ?? null,
      reason: input.reason,
    },
  });
  return getOrder(ctx, id);
}

/** Offers a line (`restaurant.comps.apply`, reason): it stays on the order at no charge. */
export async function applyComp(
  ctx: Ctx,
  orderId: string,
  itemId: string,
  input: z.infer<typeof compBody>,
) {
  requirePermission(ctx, 'restaurant.comps.apply', 'Offering an item needs restaurant.comps.apply');
  const o = await loadOrder(ctx, orderId);
  assertEditable(o);
  const i = must(
    o.orderItems.find((x) => x.id === itemId),
    'Order item',
  );
  if (i.status === 'VOID') throw conflict('The line is cancelled', { reason: 'ITEM_VOID' });
  if (i.isComplimentary) return getOrder(ctx, orderId);
  const specs = await specsOf(ctx.db, [i]);
  const value = moneyOf(i, specs).gross;
  const businessDate = await businessDateOf(ctx.db, o.propertyId);
  await ctx.db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    await tx.orderItem.update({
      where: { id: itemId },
      data: {
        isComplimentary: true,
        compReason: input.reason,
        discountAmount: fullOf(i),
      },
    });
    await tx.orderAdjustment.create({
      data: {
        tenantId: ctx.tenantId,
        orderId,
        orderItemId: itemId,
        kind: 'COMP',
        amount: value,
        reason: input.reason,
        businessDate: parseDay(businessDate),
        createdBy: ctx.userId,
      },
    });
    await recalc(tx, orderId);
    const fresh = await tx.order.findFirstOrThrow({
      where: { id: orderId },
      include: orderInclude,
    });
    await orderEvent(tx, fresh, 'comp', fresh);
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.order.comp',
    entity: 'order_item',
    entityId: itemId,
    after: { amount: num(value), reason: input.reason },
  });
  return getOrder(ctx, orderId);
}
