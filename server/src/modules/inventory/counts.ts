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
import { SRC, TX_OPTS, decMilli, iso, loadWarehouse, type Body } from './common.js';
import { milliNumber, milliString, toMilli, valueOf } from './qty.js';
import type { countLinesBody, createCountBody, listCountsQuery } from './schemas.js';
import { applyMovement } from './stock.js';

/**
 * Physical inventory (OP-76). A session freezes the expected quantity of each item of a store;
 * counters enter what they find; the variance (counted - expected) is valued at the average cost.
 * Validation posts one ADJUST movement per counted line that brings the level to the counted
 * quantity (difference against the level at validation time, so movements made during the count
 * are kept), then the session is closed for good (VALIDATED sessions are never edited).
 */
const include = {
  warehouse: { select: { name: true, propertyId: true } },
  stockCountLines: {
    include: { item: { select: { sku: true, name: true, unit: true, avgCost: true } } },
    orderBy: { item: { name: 'asc' } },
  },
} satisfies Prisma.StockCountInclude;
type Row = Prisma.StockCountGetPayload<{ include: typeof include }>;

export function toCount(c: Row) {
  const done = c.status === 'VALIDATED';
  const lines = c.stockCountLines.map((l) => {
    const expected = decMilli(l.expectedQty);
    const counted = l.countedQty === null ? null : decMilli(l.countedQty);
    const cost = done ? l.unitCost : l.item.avgCost;
    const variance = counted === null ? null : counted - expected;
    return {
      itemId: l.itemId,
      sku: l.item.sku,
      itemName: l.item.name,
      unit: l.item.unit,
      expectedQty: milliNumber(expected),
      countedQty: counted === null ? null : milliNumber(counted),
      variance: variance === null ? null : milliNumber(variance),
      unitCost: num(cost),
      varianceValue: variance === null ? null : num(valueOf(variance, cost)),
    };
  });
  return {
    id: c.id,
    warehouseId: c.warehouseId,
    warehouseName: c.warehouse.name,
    propertyId: c.warehouse.propertyId,
    status: c.status,
    notes: c.notes,
    countedAt: iso(c.countedAt),
    validatedAt: iso(c.validatedAt),
    validatedBy: c.validatedBy,
    createdAt: iso(c.createdAt),
    lines,
    summary: {
      lines: lines.length,
      counted: lines.filter((l) => l.countedQty !== null).length,
      withVariance: lines.filter((l) => l.variance !== null && l.variance !== 0).length,
      varianceValue: lines.reduce((s, l) => s + (l.varianceValue ?? 0), 0),
    },
  };
}

async function load(ctx: Ctx, id: string, db: Pick<Ctx['db'], 'stockCount'> = ctx.db) {
  const c = must(await db.stockCount.findFirst({ where: { id }, include }), 'Count');
  assertPropertyAccess(ctx, c.warehouse.propertyId);
  return c;
}

export const getCount = async (ctx: Ctx, id: string) => toCount(await load(ctx, id));

export async function listCounts(ctx: Ctx, q: Body<typeof listCountsQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.stockCount.findMany({
    where: {
      warehouse: { propertyId: q.propertyId },
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      ...(q.status ? { status: q.status } : {}),
    },
    include,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...pageArgs(q),
  });
  const p = toPage(rows, q.limit);
  return { ...p, items: p.items.map(toCount) };
}

export async function createCount(ctx: Ctx, i: Body<typeof createCountBody>) {
  const w = await loadWarehouse(ctx, i.warehouseId);
  const open = await ctx.db.stockCount.count({
    where: { warehouseId: w.id, status: { in: ['DRAFT', 'IN_PROGRESS'] } },
  });
  if (open) throw conflict('A count is already open for this store', { reason: 'COUNT_OPEN' });
  const id = await ctx.db.$transaction(async (tx) => {
    const levels = await tx.stockLevel.findMany({
      where: { warehouseId: w.id, item: { deletedAt: null, isActive: true } },
      select: { itemId: true, qty: true },
    });
    const c = await tx.stockCount.create({
      data: {
        tenantId: ctx.tenantId,
        warehouseId: w.id,
        notes: i.notes ?? null,
        createdBy: ctx.actorId,
        stockCountLines: {
          create: levels.map((l) => ({
            tenantId: ctx.tenantId,
            itemId: l.itemId,
            expectedQty: l.qty.toFixed(3),
          })),
        },
      },
    });
    return c.id;
  }, TX_OPTS);
  await ctx.audit({
    action: 'inventory.count_create',
    entity: 'stock_count',
    entityId: id,
    after: { warehouseId: w.id },
  });
  return getCount(ctx, id);
}

export async function saveCountLines(ctx: Ctx, id: string, i: Body<typeof countLinesBody>) {
  const c0 = await load(ctx, id);
  if (c0.status !== 'DRAFT' && c0.status !== 'IN_PROGRESS')
    throw conflict('The count is closed', { reason: 'COUNT_CLOSED', status: c0.status });
  const ids = i.lines.map((l) => l.itemId);
  if (new Set(ids).size !== ids.length)
    throw invalid('lines', 'An item appears twice', 'duplicate');
  const items = await ctx.db.inventoryItem.count({ where: { id: { in: ids }, deletedAt: null } });
  if (items !== ids.length) throw invalid('lines', 'Unknown item', 'not_found');
  await ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM stock_counts WHERE id = ${id}::uuid FOR UPDATE`;
    const cur = await tx.stockCount.findFirstOrThrow({ where: { id } });
    if (cur.status !== 'DRAFT' && cur.status !== 'IN_PROGRESS')
      throw conflict('The count is closed', { reason: 'COUNT_CLOSED' });
    for (const l of i.lines)
      await tx.stockCountLine.upsert({
        where: { countId_itemId: { countId: id, itemId: l.itemId } },
        create: {
          tenantId: ctx.tenantId,
          countId: id,
          itemId: l.itemId,
          expectedQty: '0.000',
          countedQty: milliString(toMilli(l.countedQty)),
        },
        update: { countedQty: milliString(toMilli(l.countedQty)) },
      });
    await tx.stockCount.update({
      where: { id },
      data: { status: 'IN_PROGRESS', countedAt: cur.countedAt ?? new Date() },
    });
  }, TX_OPTS);
  return getCount(ctx, id);
}

export async function validateCount(ctx: Ctx, id: string) {
  const c0 = await load(ctx, id);
  if (c0.status === 'VALIDATED') return toCount(c0);
  if (c0.status === 'CANCELLED')
    throw conflict('The count was cancelled', { reason: 'COUNT_CLOSED' });
  if (!c0.stockCountLines.some((l) => l.countedQty !== null))
    throw conflict('Nothing has been counted yet', { reason: 'NOTHING_COUNTED' });
  const adjusted = await ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM stock_counts WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.stockCount.findFirstOrThrow({
      where: { id },
      include: { stockCountLines: true },
    });
    if (c.status === 'VALIDATED') return 0;
    if (c.status === 'CANCELLED')
      throw conflict('The count was cancelled', { reason: 'COUNT_CLOSED' });
    let n = 0;
    const lines = [...c.stockCountLines].sort((a, b) => a.itemId.localeCompare(b.itemId));
    for (const l of lines) {
      if (l.countedQty === null) continue;
      await tx.$queryRaw`SELECT id FROM inventory_items WHERE id = ${l.itemId}::uuid FOR UPDATE`;
      const item = await tx.inventoryItem.findFirstOrThrow({ where: { id: l.itemId } });
      const level = await tx.stockLevel.findFirst({
        where: { itemId: l.itemId, warehouseId: c.warehouseId },
      });
      const diff = decMilli(l.countedQty) - (level ? decMilli(level.qty) : 0n);
      await tx.stockCountLine.update({ where: { id: l.id }, data: { unitCost: item.avgCost } });
      if (diff === 0n) continue;
      await applyMovement(ctx, tx, {
        itemId: l.itemId,
        warehouseId: c.warehouseId,
        type: 'ADJUST',
        qtyMilli: diff,
        keepAverage: true,
        sourceType: SRC.count,
        sourceId: c.id,
        reason: 'Inventaire physique',
        allowNegative: true,
      });
      n += 1;
    }
    await tx.stockCount.update({
      where: { id },
      data: { status: 'VALIDATED', validatedAt: new Date(), validatedBy: ctx.actorId },
    });
    return n;
  }, TX_OPTS);
  const out = await getCount(ctx, id);
  await ctx.audit({
    action: 'inventory.count_validate',
    entity: 'stock_count',
    entityId: id,
    after: { adjustments: adjusted, varianceValue: out.summary.varianceValue },
  });
  return out;
}

export async function cancelCount(ctx: Ctx, id: string) {
  const c = await load(ctx, id);
  if (c.status === 'CANCELLED') return toCount(c);
  if (c.status === 'VALIDATED')
    throw conflict('A validated count cannot be cancelled', { reason: 'COUNT_VALIDATED' });
  await ctx.db.stockCount.update({ where: { id }, data: { status: 'CANCELLED' } });
  await ctx.audit({ action: 'inventory.count_cancel', entity: 'stock_count', entityId: id });
  return getCount(ctx, id);
}
