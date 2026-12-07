import { randomUUID } from 'node:crypto';
import type { StockMovementType, TransactionClient } from '@hm/database';
import { notFound } from '../../lib/errors.js';
import { conflict, invalid, must } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { publishLowStock } from './events.js';
import { MILLI, milliNumber, milliString, toMilli, valueOf, weightedAverage } from './qty.js';
import { inventorySettings } from './settings.js';

export type Tx = TransactionClient;

/**
 * Movement engine (OP-71). Every change of a stock level goes through `applyMovement`:
 *
 * 1. the item row is locked (`FOR UPDATE`): the weighted average cost is shared by all the stores
 *    of an item, so two concurrent movements of the same item are serialised;
 * 2. the level row of the store is locked too (`FOR UPDATE`) and read;
 * 3. an outgoing movement that would take the level below zero is refused (`INSUFFICIENT_STOCK`)
 *    unless the setting `inventory.allow_negative_stock` is on;
 * 4. the immutable movement row is written with the quantity after, the unit cost and the signed
 *    value; the level and (for goods coming in at a known cost) the average cost are updated.
 *
 * Signs: IN > 0, OUT / LOSS / CONSUMPTION < 0, TRANSFER and ADJUST either way; a counter-entry
 * has the opposite sign of the movement it cancels (database CHECK + trigger).
 * Callers that touch several items sort them (`applyMany`) so locks are always taken in the same
 * order and cannot deadlock.
 */
export interface MoveInput {
  itemId: string;
  warehouseId: string;
  type: StockMovementType;
  /** Signed quantity in thousandths of a stock unit. */
  qtyMilli: bigint;
  /** Cost of the goods coming in (minor units per stock unit): feeds the weighted average. */
  unitCost?: bigint | undefined;
  /** Keep the average cost as is (transfers, inventory gains). */
  keepAverage?: boolean | undefined;
  sourceType?: string | undefined;
  sourceId?: string | undefined;
  reason?: string | undefined;
  transferGroupId?: string | undefined;
  reversalOfId?: string | undefined;
  allowNegative?: boolean | undefined;
}

export interface MoveResult {
  id: string;
  itemId: string;
  warehouseId: string;
  qtyMilli: bigint;
  balanceMilli: bigint;
  unitCost: bigint;
  totalCost: bigint;
  /** The movement of this source already existed: nothing was written. */
  replay: boolean;
}

export const insufficient = (
  item: { id: string; sku: string },
  warehouseId: string,
  available: bigint,
  requested: bigint,
) =>
  conflict('Insufficient stock', {
    reason: 'INSUFFICIENT_STOCK',
    itemId: item.id,
    sku: item.sku,
    warehouseId,
    available: milliNumber(available),
    requested: milliNumber(requested),
  });

export async function allowNegativeAt(ctx: RCtx, propertyId: string): Promise<boolean> {
  return ctx.services.settings.get(inventorySettings.allowNegative, {
    tenantId: ctx.tenantId,
    propertyId,
  });
}

export async function applyMovement(ctx: RCtx, tx: Tx, m: MoveInput): Promise<MoveResult> {
  if (m.qtyMilli === 0n) throw invalid('qty', 'A movement needs a non-zero quantity', 'zero_qty');

  // Idempotency: one movement per business source, item and store.
  if (m.sourceType && m.sourceId && !m.reversalOfId) {
    const ex = await tx.stockMovement.findFirst({
      where: {
        sourceType: m.sourceType,
        sourceId: m.sourceId,
        itemId: m.itemId,
        warehouseId: m.warehouseId,
        type: m.type,
        reversalOfId: null,
      },
    });
    if (ex)
      return {
        id: ex.id,
        itemId: ex.itemId,
        warehouseId: ex.warehouseId,
        qtyMilli: toMilli(ex.qty.toFixed(3)),
        balanceMilli: ex.balanceAfter ? toMilli(ex.balanceAfter.toFixed(3)) : 0n,
        unitCost: ex.unitCost ?? 0n,
        totalCost: ex.totalCost ?? 0n,
        replay: true,
      };
  }

  await tx.$queryRaw`SELECT id FROM inventory_items WHERE id = ${m.itemId}::uuid FOR UPDATE`;
  const item = must(
    await tx.inventoryItem.findFirst({ where: { id: m.itemId, deletedAt: null } }),
    'Item',
  );
  const wh = must(
    await tx.warehouse.findFirst({
      where: { id: m.warehouseId, deletedAt: null },
      include: { department: { select: { code: true } } },
    }),
    'Warehouse',
  );

  await tx.$executeRaw`
    INSERT INTO stock_levels (id, tenant_id, item_id, warehouse_id, qty, updated_at)
    VALUES (${randomUUID()}::uuid, ${ctx.tenantId}::uuid, ${m.itemId}::uuid, ${m.warehouseId}::uuid, 0, now())
    ON CONFLICT (item_id, warehouse_id) DO NOTHING`;
  const [lock] = await tx.$queryRaw<{ qty: string }[]>`
    SELECT qty::text AS qty FROM stock_levels
    WHERE item_id = ${m.itemId}::uuid AND warehouse_id = ${m.warehouseId}::uuid FOR UPDATE`;
  const before = toMilli(lock?.qty ?? '0');
  const after = before + m.qtyMilli;

  if (m.qtyMilli < 0n && after < 0n) {
    const allowed = m.allowNegative ?? (await allowNegativeAt(ctx, wh.propertyId));
    if (!allowed) throw insufficient(item, m.warehouseId, before, -m.qtyMilli);
  }

  const increasing = m.qtyMilli > 0n;
  const unitCost = increasing ? (m.unitCost ?? item.avgCost) : item.avgCost;
  const totalCost = valueOf(m.qtyMilli, unitCost);

  if (increasing && m.unitCost !== undefined && !m.keepAverage) {
    const [sum] = await tx.$queryRaw<{ qty: string }[]>`
      SELECT COALESCE(SUM(qty), 0)::text AS qty FROM stock_levels WHERE item_id = ${m.itemId}::uuid`;
    const avg = weightedAverage(toMilli(sum?.qty ?? '0'), item.avgCost, m.qtyMilli, m.unitCost);
    if (avg !== item.avgCost)
      await tx.inventoryItem.update({ where: { id: item.id }, data: { avgCost: avg } });
  }

  await tx.$executeRaw`
    UPDATE stock_levels SET qty = ${milliString(after)}::numeric, updated_at = now()
    WHERE item_id = ${m.itemId}::uuid AND warehouse_id = ${m.warehouseId}::uuid`;

  const row = await tx.stockMovement.create({
    data: {
      tenantId: ctx.tenantId,
      itemId: m.itemId,
      warehouseId: m.warehouseId,
      type: m.type,
      qty: milliString(m.qtyMilli),
      currency: item.currency,
      unitCost,
      totalCost,
      balanceAfter: milliString(after),
      transferGroupId: m.transferGroupId ?? null,
      sourceType: m.sourceType ?? null,
      sourceId: m.sourceId ?? null,
      reason: m.reason ?? null,
      reversalOfId: m.reversalOfId ?? null,
      createdBy: ctx.actorId,
    },
  });

  // Low-stock alert: the level crosses its minimum on the way down.
  if (m.qtyMilli < 0n) {
    const level = await tx.stockLevel.findFirst({
      where: { itemId: m.itemId, warehouseId: m.warehouseId },
      select: { minQty: true },
    });
    const min = toMilli((level?.minQty ?? item.minQty).toFixed(3));
    if (min > 0n && before > min && after <= min)
      await publishLowStock(
        tx,
        {
          propertyId: wh.propertyId,
          warehouseId: wh.id,
          warehouseName: wh.name,
          itemId: item.id,
          itemName: item.name,
          sku: item.sku,
          unit: item.unit,
          qty: milliNumber(after),
          minQty: milliNumber(min),
          movementId: row.id,
        },
        wh.department?.code ?? null,
      );
  }

  return {
    id: row.id,
    itemId: m.itemId,
    warehouseId: m.warehouseId,
    qtyMilli: m.qtyMilli,
    balanceMilli: after,
    unitCost,
    totalCost,
    replay: false,
  };
}

/** Applies several movements in a stable (item, store) order so concurrent callers never deadlock. */
export async function applyMany(ctx: RCtx, tx: Tx, moves: readonly MoveInput[]) {
  const sorted = [...moves].sort(
    (a, b) => a.itemId.localeCompare(b.itemId) || a.warehouseId.localeCompare(b.warehouseId),
  );
  const out: MoveResult[] = [];
  for (const m of sorted) out.push(await applyMovement(ctx, tx, m));
  return out;
}

/**
 * Counter-entry of a movement (the only correction of an immutable ledger). A transfer is
 * cancelled as a whole (both legs). Goods that go back into stock re-enter at the cost they left.
 */
export async function reverseMovements(
  ctx: RCtx,
  tx: Tx,
  ids: readonly string[],
  reason: string,
  allowNegative?: boolean,
): Promise<MoveResult[]> {
  const rows = await tx.stockMovement.findMany({
    where: { id: { in: [...ids] } },
    include: { reversal: { select: { id: true } } },
  });
  if (rows.length !== new Set(ids).size) throw notFound('Movement not found: some of the movements to reverse do not exist');
  const groups = [...new Set(rows.flatMap((r) => (r.transferGroupId ? [r.transferGroupId] : [])))];
  const all = groups.length
    ? await tx.stockMovement.findMany({
        where: { OR: [{ id: { in: [...ids] } }, { transferGroupId: { in: groups } }] },
        include: { reversal: { select: { id: true } } },
      })
    : rows;
  const unique = [...new Map(all.map((r) => [r.id, r])).values()];
  const todo = unique.filter((r) => !r.reversal);
  for (const r of unique)
    if (r.reversalOfId)
      throw conflict('A counter-entry cannot be cancelled', { reason: 'IS_REVERSAL' });
  if (!todo.length)
    throw conflict('Already cancelled', { reason: 'ALREADY_REVERSED', ids: [...ids] });
  const sorted = [...todo].sort(
    (a, b) => a.itemId.localeCompare(b.itemId) || a.warehouseId.localeCompare(b.warehouseId),
  );
  const out: MoveResult[] = [];
  for (const r of sorted) {
    const q = toMilli(r.qty.toFixed(3));
    out.push(
      await applyMovement(ctx, tx, {
        itemId: r.itemId,
        warehouseId: r.warehouseId,
        type: r.type,
        qtyMilli: -q,
        ...(q < 0n && r.unitCost !== null ? { unitCost: r.unitCost } : {}),
        keepAverage: r.type === 'TRANSFER' || r.type === 'ADJUST',
        reversalOfId: r.id,
        reason,
        sourceType: r.sourceType ?? undefined,
        sourceId: r.sourceId ?? undefined,
        allowNegative,
      }),
    );
  }
  return out;
}

/** Cancels, by counter-entry, every live movement of a business source (e.g. a restaurant line). */
export async function reverseSource(
  ctx: RCtx,
  tx: Tx,
  sourceType: string,
  sourceId: string,
  reason: string,
): Promise<number> {
  const rows = await tx.stockMovement.findMany({
    where: { sourceType, sourceId, reversalOfId: null, reversal: { is: null } },
    select: { id: true },
  });
  if (!rows.length) return 0;
  // A source being cancelled must be put back even if the store went negative meanwhile.
  await reverseMovements(
    ctx,
    tx,
    rows.map((r) => r.id),
    reason,
    true,
  );
  return rows.length;
}

export { MILLI };
