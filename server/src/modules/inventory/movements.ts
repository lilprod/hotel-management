import { randomUUID } from 'node:crypto';
import type { Prisma } from '@hm/database';
import {
  assertPropertyAccess,
  conflict,
  invalid,
  must,
  num,
  pageArgs,
  toPage,
} from '../property/common.js';
import type { Ctx } from './common.js';
import { SRC, TX_OPTS, dayRange, dec, iso, loadWarehouse, type Body } from './common.js';
import { milliNumber, milliString, toMilli } from './qty.js';
import { applyMany, applyMovement, reverseMovements, type MoveResult } from './stock.js';
import type {
  adjustBody,
  consumablesQuery,
  consumeBody,
  entryBody,
  exitBody,
  listMovementsQuery,
  lossBody,
  reverseBody,
  transferBody,
} from './schemas.js';

const include = {
  item: { select: { sku: true, name: true, unit: true } },
  warehouse: { select: { name: true, propertyId: true } },
  reversal: { select: { id: true } },
} as const;
type Row = Prisma.StockMovementGetPayload<{ include: typeof include }>;

export const toMovement = (m: Row) => ({
  id: m.id,
  type: m.type,
  itemId: m.itemId,
  sku: m.item.sku,
  itemName: m.item.name,
  unit: m.item.unit,
  warehouseId: m.warehouseId,
  warehouseName: m.warehouse.name,
  qty: dec(m.qty),
  unitCost: m.unitCost === null ? null : num(m.unitCost),
  totalCost: m.totalCost === null ? null : num(m.totalCost),
  balanceAfter: m.balanceAfter === null ? null : dec(m.balanceAfter),
  currency: m.currency,
  sourceType: m.sourceType,
  sourceId: m.sourceId,
  transferGroupId: m.transferGroupId,
  reversalOfId: m.reversalOfId,
  reversedById: m.reversal?.id ?? null,
  reason: m.reason,
  createdAt: iso(m.createdAt),
  createdBy: m.createdBy,
});

export async function listMovements(ctx: Ctx, q: Body<typeof listMovementsQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.stockMovement.findMany({
    where: {
      warehouse: { propertyId: q.propertyId },
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      ...(q.itemId ? { itemId: q.itemId } : {}),
      ...(q.type ? { type: q.type } : {}),
      ...(q.sourceType ? { sourceType: q.sourceType } : {}),
      ...(q.from || q.to
        ? {
            createdAt: {
              ...(q.from ? { gte: dayRange(q.from, q.from).gte } : {}),
              ...(q.to ? { lt: dayRange(q.to, q.to).lt } : {}),
            },
          }
        : {}),
    },
    include,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...pageArgs(q),
  });
  const p = toPage(rows, q.limit);
  return { ...p, items: p.items.map(toMovement) };
}

const out = (r: MoveResult) => ({
  movementId: r.id,
  itemId: r.itemId,
  warehouseId: r.warehouseId,
  qty: milliNumber(r.qtyMilli),
  balance: milliNumber(r.balanceMilli),
  unitCost: num(r.unitCost),
  totalCost: num(r.totalCost),
  replay: r.replay,
});

async function single(
  ctx: Ctx,
  warehouseId: string,
  itemId: string,
  action: string,
  run: (tx: Parameters<Parameters<Ctx['db']['$transaction']>[0]>[0]) => Promise<MoveResult>,
) {
  await loadWarehouse(ctx, warehouseId);
  const r = await ctx.db.$transaction(run, TX_OPTS);
  await ctx.audit({
    action,
    entity: 'stock_movement',
    entityId: r.id,
    after: { itemId, warehouseId, qty: milliNumber(r.qtyMilli), totalCost: num(r.totalCost) },
  });
  return out(r);
}

/** Goods received outside a purchase order (OP-71): feeds the weighted average cost. */
export function entry(ctx: Ctx, i: Body<typeof entryBody>) {
  return single(ctx, i.warehouseId, i.itemId, 'inventory.entry', (tx) =>
    applyMovement(ctx, tx, {
      itemId: i.itemId,
      warehouseId: i.warehouseId,
      type: 'IN',
      qtyMilli: toMilli(i.qty),
      unitCost: BigInt(i.unitCost),
      sourceType: SRC.manual,
      reason: i.reason,
    }),
  );
}

export function exit(ctx: Ctx, i: Body<typeof exitBody>) {
  return single(ctx, i.warehouseId, i.itemId, 'inventory.exit', (tx) =>
    applyMovement(ctx, tx, {
      itemId: i.itemId,
      warehouseId: i.warehouseId,
      type: 'OUT',
      qtyMilli: -toMilli(i.qty),
      sourceType: SRC.manual,
      reason: i.reason,
    }),
  );
}

/** Loss / breakage: audited and listed in the losses report. */
export function loss(ctx: Ctx, i: Body<typeof lossBody>) {
  return single(ctx, i.warehouseId, i.itemId, 'inventory.loss', (tx) =>
    applyMovement(ctx, tx, {
      itemId: i.itemId,
      warehouseId: i.warehouseId,
      type: 'LOSS',
      qtyMilli: -toMilli(i.qty),
      reason: i.reason,
    }),
  );
}

/** Simple consumption (housekeeping amenities, cleaning products) from the mobile view. */
export async function consume(ctx: Ctx, i: Body<typeof consumeBody>) {
  const w = await loadWarehouse(ctx, i.warehouseId);
  const ids = i.items.map((x) => x.itemId);
  if (new Set(ids).size !== ids.length) throw invalid('items', 'Duplicate item', 'duplicate');
  let roomLabel: string | null = null;
  if (i.roomId) {
    const room = must(
      await ctx.db.room.findFirst({
        where: { id: i.roomId, propertyId: w.propertyId, deletedAt: null },
      }),
      'Room',
    );
    roomLabel = `Chambre ${room.number}`;
  }
  const results = await ctx.db.$transaction(
    (tx) =>
      applyMany(
        ctx,
        tx,
        i.items.map((x) => ({
          itemId: x.itemId,
          warehouseId: i.warehouseId,
          type: 'CONSUMPTION' as const,
          qtyMilli: -toMilli(x.qty),
          reason: [roomLabel, i.reason].filter(Boolean).join(' - ') || undefined,
        })),
      ),
    TX_OPTS,
  );
  await ctx.audit({
    action: 'inventory.consume',
    entity: 'warehouse',
    entityId: i.warehouseId,
    after: { items: results.length, roomId: i.roomId ?? null },
  });
  return { items: results.map(out) };
}

export async function transfer(ctx: Ctx, i: Body<typeof transferBody>) {
  const from = await loadWarehouse(ctx, i.fromWarehouseId);
  const to = await loadWarehouse(ctx, i.toWarehouseId);
  if (from.propertyId !== to.propertyId)
    throw conflict('Stores belong to different properties', { reason: 'CROSS_PROPERTY_TRANSFER' });
  const ids = i.items.map((x) => x.itemId);
  if (new Set(ids).size !== ids.length) throw invalid('items', 'Duplicate item', 'duplicate');
  const groupId = randomUUID();
  const results = await ctx.db.$transaction(async (tx) => {
    const items = await tx.inventoryItem.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, avgCost: true },
    });
    if (items.length !== ids.length) throw invalid('items', 'Unknown item', 'not_found');
    const avg = new Map(items.map((x) => [x.id, x.avgCost]));
    return applyMany(
      ctx,
      tx,
      i.items.flatMap((x) => {
        const q = toMilli(x.qty);
        const base = {
          itemId: x.itemId,
          type: 'TRANSFER' as const,
          transferGroupId: groupId,
          reason: i.reason,
          keepAverage: true,
        };
        return [
          { ...base, warehouseId: from.id, qtyMilli: -q },
          { ...base, warehouseId: to.id, qtyMilli: q, unitCost: avg.get(x.itemId) ?? 0n },
        ];
      }),
    );
  }, TX_OPTS);
  await ctx.audit({
    action: 'inventory.transfer',
    entity: 'warehouse',
    entityId: from.id,
    after: { to: to.id, items: i.items.length, groupId },
  });
  return { transferGroupId: groupId, movements: results.map(out) };
}

/** Brings a level to the counted quantity (ADJUST, valued at the average cost). */
export async function adjust(ctx: Ctx, i: Body<typeof adjustBody>) {
  await loadWarehouse(ctx, i.warehouseId);
  const target = toMilli(i.countedQty);
  const r = await ctx.db.$transaction(async (tx) => {
    // Lock first, then compute the difference against the locked level.
    await tx.$queryRaw`SELECT id FROM inventory_items WHERE id = ${i.itemId}::uuid FOR UPDATE`;
    const level = await tx.stockLevel.findFirst({
      where: { itemId: i.itemId, warehouseId: i.warehouseId },
    });
    const current = level ? toMilli(level.qty.toFixed(3)) : 0n;
    const diff = target - current;
    if (diff === 0n) return null;
    return applyMovement(ctx, tx, {
      itemId: i.itemId,
      warehouseId: i.warehouseId,
      type: 'ADJUST',
      qtyMilli: diff,
      keepAverage: true,
      reason: i.reason,
      allowNegative: true,
    });
  }, TX_OPTS);
  await ctx.audit({
    action: 'inventory.adjust',
    entity: 'stock_level',
    entityId: i.itemId,
    after: { warehouseId: i.warehouseId, countedQty: i.countedQty, reason: i.reason },
  });
  return r ? out(r) : { unchanged: true, balance: i.countedQty };
}

/** Cancels a movement (or a whole transfer) by counter-entry: nothing is edited or deleted. */
export async function reverse(ctx: Ctx, id: string, input: Body<typeof reverseBody>) {
  const m = must(
    await ctx.db.stockMovement.findFirst({
      where: { id },
      include: { warehouse: { select: { propertyId: true } } },
    }),
    'Movement',
  );
  assertPropertyAccess(ctx, m.warehouse.propertyId);
  const results = await ctx.db.$transaction(
    (tx) => reverseMovements(ctx, tx, [id], input.reason),
    TX_OPTS,
  );
  await ctx.audit({
    action: 'inventory.reverse',
    entity: 'stock_movement',
    entityId: id,
    after: { reason: input.reason, counterEntries: results.map((r) => r.id) },
  });
  return { items: results.map(out) };
}

/** Mobile view: the housekeeping stores of the property with the items available in them. */
export async function consumables(ctx: Ctx, q: Body<typeof consumablesQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const stores = await ctx.db.warehouse.findMany({
    where: {
      propertyId: q.propertyId,
      deletedAt: null,
      isActive: true,
      kind: { in: ['HOUSEKEEPING', 'MAINTENANCE'] },
    },
    include: {
      stockLevels: {
        where: { qty: { gt: 0 }, item: { deletedAt: null, isActive: true } },
        include: { item: { select: { id: true, sku: true, name: true, unit: true } } },
      },
    },
    orderBy: { name: 'asc' },
  });
  return {
    items: stores.map((w) => ({
      warehouseId: w.id,
      name: w.name,
      kind: w.kind,
      items: w.stockLevels
        .map((l) => ({ ...l.item, qty: dec(l.qty) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    })),
  };
}

export { milliString };
