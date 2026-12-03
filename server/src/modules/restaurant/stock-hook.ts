import type { Ctx, OutletRow, Tx } from './common.js';

/**
 * Stock hook (lot L12): the recipes of the lines of an order are drawn from the stock when the
 * lines are SENT to the kitchen (the food is then being prepared), and put back by counter-entry
 * when a sent line or the whole order is cancelled. The restaurant itself holds no stock logic;
 * the hook runs inside the same transaction as the status change, so a refused movement (stock
 * shortage) rolls the whole step back.
 */
export interface StockOrderRef {
  id: string;
  number: string;
  propertyId: string;
  outlet: OutletRow;
}

export interface StockLine {
  id: string;
  menuItemId: string | null;
  qty: number;
}

export interface OrderStockHook {
  onSent(ctx: Ctx, tx: Tx, order: StockOrderRef, lines: readonly StockLine[]): Promise<void>;
  onVoided(
    ctx: Ctx,
    tx: Tx,
    order: StockOrderRef,
    lineIds: readonly string[],
    reason: string,
  ): Promise<void>;
}

let hook: OrderStockHook | null = null;
export function setOrderStockHook(h: OrderStockHook | null): void {
  hook = h;
}

export async function stockOnSent(
  ctx: Ctx,
  tx: Tx,
  order: StockOrderRef,
  lines: readonly StockLine[],
) {
  if (hook && lines.length) await hook.onSent(ctx, tx, order, lines);
}

export async function stockOnVoided(
  ctx: Ctx,
  tx: Tx,
  order: StockOrderRef,
  lineIds: readonly string[],
  reason: string,
) {
  if (hook && lineIds.length) await hook.onVoided(ctx, tx, order, lineIds, reason);
}
