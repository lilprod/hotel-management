import type { Prisma, TransactionClient } from '@hm/database';
import type { z } from 'zod';
import { assertPropertyAccess, must } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { TX_OPTS } from '../reservations/service.js';
import { milliNumber, toMilli, valueOf } from './qty.js';

export type Ctx = RCtx;
export type Tx = TransactionClient;
export { TX_OPTS };

export const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
export const dec = (d: { toFixed(n: number): string } | null | undefined): number =>
  d ? milliNumber(toMilli(d.toFixed(3))) : 0;
export const decMilli = (d: { toFixed(n: number): string } | null | undefined): bigint =>
  d ? toMilli(d.toFixed(3)) : 0n;

/** Source types written on movements (idempotency and reports). */
export const SRC = {
  orderItem: 'pos_order_item',
  workOrder: 'work_order',
  goodsReceiptLine: 'goods_receipt_line',
  count: 'stock_count',
  minibar: 'minibar_count',
  manual: 'manual',
  spaAppointment: 'spa_appointment',
} as const;

/** Warehouse of the tenant within the caller's property scope. */
export async function loadWarehouse(
  ctx: Ctx,
  id: string,
  db: Pick<Tx, 'warehouse'> = ctx.db as unknown as Pick<Tx, 'warehouse'>,
) {
  const w = must(
    await db.warehouse.findFirst({
      where: { id, deletedAt: null },
      include: { department: { select: { code: true, name: true } } },
    }),
    'Warehouse',
  );
  assertPropertyAccess(ctx, w.propertyId);
  return w;
}

export const itemSelect = {
  id: true,
  sku: true,
  name: true,
  unit: true,
} satisfies Prisma.InventoryItemSelect;

export type Body<T extends z.ZodType> = z.infer<T>;

/** Stock value of a quantity at the average cost (integer minor units). */
export const stockValue = (qty: { toFixed(n: number): string }, avgCost: bigint): bigint =>
  valueOf(toMilli(qty.toFixed(3)), avgCost);

export const dayRange = (from: string, to: string) => ({
  gte: new Date(`${from}T00:00:00.000Z`),
  lt: new Date(new Date(`${to}T00:00:00.000Z`).getTime() + 86_400_000),
});
