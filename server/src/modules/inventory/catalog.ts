import { Prisma } from '@hm/database';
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
import { dec, decMilli, iso, loadWarehouse, stockValue, type Body } from './common.js';
import { milliString, toMilli } from './qty.js';
import type {
  alertsQuery,
  createItemBody,
  createWarehouseBody,
  listItemsQuery,
  listLevelsQuery,
  listWarehousesQuery,
  updateItemBody,
  updateLevelBody,
  updateWarehouseBody,
} from './schemas.js';

// ───────────────────────────── items ─────────────────────────────

type ItemRow = Prisma.InventoryItemGetPayload<{
  include: { supplier: { select: { name: true } } };
}>;
const itemInclude = { supplier: { select: { name: true } } } as const;

export function toItem(i: ItemRow, onHand?: { qty: bigint; value: bigint }) {
  return {
    id: i.id,
    sku: i.sku,
    name: i.name,
    unit: i.unit,
    purchaseUnit: i.purchaseUnit,
    purchaseFactor: i.purchaseFactor,
    consumptionUnit: i.consumptionUnit,
    consumptionFactor: i.consumptionFactor,
    category: i.category,
    minQty: dec(i.minQty),
    reorderQty: dec(i.reorderQty),
    safetyQty: dec(i.safetyQty),
    currency: i.currency,
    avgCost: num(i.avgCost),
    salePrice: i.salePrice === null ? null : num(i.salePrice),
    supplierId: i.supplierId,
    supplierName: i.supplier?.name ?? null,
    leadTimeDays: i.leadTimeDays,
    isActive: i.isActive,
    ...(onHand ? { onHand: Number(onHand.qty) / 1000, value: num(onHand.value) } : {}),
  };
}

async function totalsOf(ctx: Ctx, ids: string[]) {
  const rows = ids.length
    ? await ctx.db.stockLevel.groupBy({
        by: ['itemId'],
        where: { itemId: { in: ids } },
        _sum: { qty: true },
      })
    : [];
  return new Map(rows.map((r) => [r.itemId, r._sum.qty]));
}

export async function listItems(ctx: Ctx, q: Body<typeof listItemsQuery>) {
  const where: Prisma.InventoryItemWhereInput = {
    deletedAt: null,
    ...(q.category ? { category: q.category } : {}),
    ...(q.supplierId ? { supplierId: q.supplierId } : {}),
    ...(q.active !== undefined ? { isActive: q.active } : {}),
    ...(q.q
      ? {
          OR: [
            { name: { contains: q.q, mode: 'insensitive' } },
            { sku: { contains: q.q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const rows = await ctx.db.inventoryItem.findMany({
    where,
    include: itemInclude,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    ...pageArgs(q),
  });
  const p = toPage(rows, q.limit);
  const totals = await totalsOf(
    ctx,
    p.items.map((i) => i.id),
  );
  return {
    ...p,
    items: p.items.map((i) => {
      const qty = decMilli(totals.get(i.id));
      return toItem(i, {
        qty,
        value: stockValue(totals.get(i.id) ?? new Prisma.Decimal(0), i.avgCost),
      });
    }),
  };
}

export async function categories(ctx: Ctx) {
  const rows = await ctx.db.inventoryItem.findMany({
    where: { deletedAt: null, category: { not: null } },
    distinct: ['category'],
    select: { category: true },
    orderBy: { category: 'asc' },
  });
  return { items: rows.map((r) => r.category as string) };
}

async function assertSupplier(ctx: Ctx, id: string | null | undefined) {
  if (!id) return;
  const s = await ctx.db.supplier.findFirst({
    where: { id, deletedAt: null },
    select: { id: true },
  });
  if (!s) throw invalid('supplierId', 'Unknown supplier', 'not_found');
}

export async function getItem(ctx: Ctx, id: string) {
  const i = must(
    await ctx.db.inventoryItem.findFirst({ where: { id, deletedAt: null }, include: itemInclude }),
    'Item',
  );
  const levels = await ctx.db.stockLevel.findMany({
    where: { itemId: id },
    include: { warehouse: { select: { id: true, name: true, propertyId: true, kind: true } } },
    orderBy: { warehouse: { name: 'asc' } },
  });
  const visible = levels.filter((l) => {
    try {
      assertPropertyAccess(ctx, l.warehouse.propertyId);
      return true;
    } catch {
      return false;
    }
  });
  const total = visible.reduce((s, l) => s + decMilli(l.qty), 0n);
  return {
    ...toItem(i, {
      qty: total,
      value: stockValue(new Prisma.Decimal(milliString(total)), i.avgCost),
    }),
    levels: visible.map((l) => ({
      warehouseId: l.warehouse.id,
      warehouseName: l.warehouse.name,
      kind: l.warehouse.kind,
      qty: dec(l.qty),
      minQty: l.minQty === null ? null : dec(l.minQty),
      reorderQty: l.reorderQty === null ? null : dec(l.reorderQty),
    })),
  };
}

export async function createItem(ctx: Ctx, input: Body<typeof createItemBody>) {
  await assertSupplier(ctx, input.supplierId);
  try {
    const created = await ctx.db.inventoryItem.create({
      data: {
        tenantId: ctx.tenantId,
        sku: input.sku,
        name: input.name,
        unit: input.unit,
        purchaseUnit: input.purchaseUnit ?? null,
        purchaseFactor: input.purchaseFactor,
        consumptionUnit: input.consumptionUnit ?? null,
        consumptionFactor: input.consumptionFactor,
        category: input.category ?? null,
        minQty: milliString(toMilli(input.minQty)),
        reorderQty: milliString(toMilli(input.reorderQty)),
        safetyQty: milliString(toMilli(input.safetyQty)),
        salePrice: input.salePrice ?? null,
        supplierId: input.supplierId ?? null,
        leadTimeDays: input.leadTimeDays ?? null,
        avgCost: BigInt(input.avgCost),
      },
      include: itemInclude,
    });
    await ctx.audit({
      action: 'inventory.item_create',
      entity: 'inventory_item',
      entityId: created.id,
      after: { sku: created.sku },
    });
    return toItem(created);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
      throw conflict('This SKU already exists', { reason: 'SKU_TAKEN', sku: input.sku });
    throw e;
  }
}

export async function updateItem(ctx: Ctx, id: string, input: Body<typeof updateItemBody>) {
  const before = must(
    await ctx.db.inventoryItem.findFirst({ where: { id, deletedAt: null } }),
    'Item',
  );
  if (input.supplierId) await assertSupplier(ctx, input.supplierId);
  const data: Prisma.InventoryItemUncheckedUpdateInput = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.unit !== undefined ? { unit: input.unit } : {}),
    ...(input.purchaseUnit !== undefined ? { purchaseUnit: input.purchaseUnit } : {}),
    ...(input.purchaseFactor !== undefined ? { purchaseFactor: input.purchaseFactor } : {}),
    ...(input.consumptionUnit !== undefined ? { consumptionUnit: input.consumptionUnit } : {}),
    ...(input.consumptionFactor !== undefined
      ? { consumptionFactor: input.consumptionFactor }
      : {}),
    ...(input.category !== undefined ? { category: input.category } : {}),
    ...(input.minQty !== undefined ? { minQty: milliString(toMilli(input.minQty)) } : {}),
    ...(input.reorderQty !== undefined
      ? { reorderQty: milliString(toMilli(input.reorderQty)) }
      : {}),
    ...(input.safetyQty !== undefined ? { safetyQty: milliString(toMilli(input.safetyQty)) } : {}),
    ...(input.salePrice !== undefined ? { salePrice: input.salePrice } : {}),
    ...(input.supplierId !== undefined ? { supplierId: input.supplierId } : {}),
    ...(input.leadTimeDays !== undefined ? { leadTimeDays: input.leadTimeDays } : {}),
    ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
  };
  const row = await ctx.db.inventoryItem.update({ where: { id }, data, include: itemInclude });
  await ctx.audit({
    action: 'inventory.item_update',
    entity: 'inventory_item',
    entityId: id,
    before: { name: before.name, minQty: dec(before.minQty), isActive: before.isActive },
    after: input as Prisma.InputJsonValue,
  });
  return toItem(row);
}

// ───────────────────────────── warehouses ─────────────────────────────

type WarehouseRow = Prisma.WarehouseGetPayload<{
  include: {
    department: { select: { code: true; name: true } };
    outlet: { select: { name: true } };
  };
}>;
const whInclude = {
  department: { select: { code: true, name: true } },
  outlet: { select: { name: true } },
} as const;

const toWarehouse = (w: WarehouseRow) => ({
  id: w.id,
  propertyId: w.propertyId,
  name: w.name,
  kind: w.kind,
  departmentId: w.departmentId,
  departmentCode: w.department?.code ?? null,
  outletId: w.outletId,
  outletName: w.outlet?.name ?? null,
  isActive: w.isActive,
});

export async function listWarehouses(ctx: Ctx, q: Body<typeof listWarehousesQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.warehouse.findMany({
    where: { propertyId: q.propertyId, deletedAt: null },
    include: whInclude,
    orderBy: [{ kind: 'asc' }, { name: 'asc' }],
  });
  return { items: rows.map(toWarehouse) };
}

async function assertLinks(
  ctx: Ctx,
  propertyId: string,
  departmentId?: string | null,
  outletId?: string | null,
) {
  if (departmentId) {
    const d = await ctx.db.department.findFirst({
      where: { id: departmentId, propertyId, deletedAt: null },
    });
    if (!d) throw invalid('departmentId', 'Unknown department in this property', 'not_found');
  }
  if (outletId) {
    const o = await ctx.db.outlet.findFirst({
      where: { id: outletId, propertyId, deletedAt: null },
    });
    if (!o) throw invalid('outletId', 'Unknown outlet in this property', 'not_found');
  }
}

export async function createWarehouse(ctx: Ctx, input: Body<typeof createWarehouseBody>) {
  assertPropertyAccess(ctx, input.propertyId);
  await assertLinks(ctx, input.propertyId, input.departmentId, input.outletId);
  const w = await ctx.db.warehouse.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: input.propertyId,
      name: input.name,
      kind: input.kind,
      departmentId: input.departmentId ?? null,
      outletId: input.outletId ?? null,
    },
    include: whInclude,
  });
  await ctx.audit({
    action: 'inventory.warehouse_create',
    entity: 'warehouse',
    entityId: w.id,
    after: { name: w.name, kind: w.kind },
  });
  return toWarehouse(w);
}

export async function updateWarehouse(
  ctx: Ctx,
  id: string,
  input: Body<typeof updateWarehouseBody>,
) {
  const w0 = await loadWarehouse(ctx, id);
  await assertLinks(ctx, w0.propertyId, input.departmentId, input.outletId);
  const w = await ctx.db.warehouse.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.departmentId !== undefined ? { departmentId: input.departmentId } : {}),
      ...(input.outletId !== undefined ? { outletId: input.outletId } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    },
    include: whInclude,
  });
  await ctx.audit({
    action: 'inventory.warehouse_update',
    entity: 'warehouse',
    entityId: id,
    after: input as Prisma.InputJsonValue,
  });
  return toWarehouse(w);
}

// ───────────────────────────── levels and alerts ─────────────────────────────

type LevelStatus = 'OK' | 'LOW' | 'OUT';

export function levelStatus(qty: bigint, min: bigint): LevelStatus {
  if (qty <= 0n) return 'OUT';
  return min > 0n && qty <= min ? 'LOW' : 'OK';
}

const levelInclude = {
  item: { include: { supplier: { select: { name: true } } } },
  warehouse: { select: { id: true, name: true, kind: true, propertyId: true } },
} as const;
type LevelRow = Prisma.StockLevelGetPayload<{ include: typeof levelInclude }>;

export function toLevel(l: LevelRow) {
  const qty = decMilli(l.qty);
  const min = decMilli(l.minQty ?? l.item.minQty);
  const reorder = decMilli(l.reorderQty ?? l.item.reorderQty);
  return {
    itemId: l.itemId,
    sku: l.item.sku,
    itemName: l.item.name,
    unit: l.item.unit,
    category: l.item.category,
    warehouseId: l.warehouseId,
    warehouseName: l.warehouse.name,
    kind: l.warehouse.kind,
    qty: Number(qty) / 1000,
    minQty: Number(min) / 1000,
    reorderQty: Number(reorder) / 1000,
    avgCost: num(l.item.avgCost),
    value: num(stockValue(l.qty, l.item.avgCost)),
    supplierId: l.item.supplierId,
    supplierName: l.item.supplier?.name ?? null,
    status: levelStatus(qty, min),
  };
}

export async function listLevels(ctx: Ctx, q: Body<typeof listLevelsQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.stockLevel.findMany({
    where: {
      warehouse: { propertyId: q.propertyId, deletedAt: null },
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      ...(q.itemId ? { itemId: q.itemId } : {}),
      item: {
        deletedAt: null,
        ...(q.q
          ? {
              OR: [
                { name: { contains: q.q, mode: 'insensitive' } },
                { sku: { contains: q.q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
    },
    include: levelInclude,
    orderBy: [{ item: { name: 'asc' } }, { id: 'asc' }],
  });
  const all = rows.map(toLevel).filter((l) => !q.status || l.status === q.status);
  const start = q.cursor
    ? all.findIndex((l) => `${l.itemId}:${l.warehouseId}` === q.cursor) + 1
    : 0;
  const slice = all.slice(start, start + q.limit);
  const next = start + q.limit < all.length ? slice[slice.length - 1] : undefined;
  return {
    items: slice,
    nextCursor: next ? `${next.itemId}:${next.warehouseId}` : null,
    totalValue: all.reduce((s, l) => s + l.value, 0),
  };
}

export async function updateLevel(
  ctx: Ctx,
  itemId: string,
  warehouseId: string,
  input: Body<typeof updateLevelBody>,
) {
  await loadWarehouse(ctx, warehouseId);
  must(await ctx.db.inventoryItem.findFirst({ where: { id: itemId, deletedAt: null } }), 'Item');
  const data = {
    ...(input.minQty !== undefined
      ? { minQty: input.minQty === null ? null : milliString(toMilli(input.minQty)) }
      : {}),
    ...(input.reorderQty !== undefined
      ? { reorderQty: input.reorderQty === null ? null : milliString(toMilli(input.reorderQty)) }
      : {}),
  };
  const row = await ctx.db.stockLevel.upsert({
    where: { itemId_warehouseId: { itemId, warehouseId } },
    create: { tenantId: ctx.tenantId, itemId, warehouseId, ...data },
    update: data,
    include: levelInclude,
  });
  await ctx.audit({
    action: 'inventory.level_update',
    entity: 'stock_level',
    entityId: row.id,
    after: input as Prisma.InputJsonValue,
  });
  return toLevel(row);
}

/** Alerts board (OP-73): every level at or below its minimum, worst first. */
export async function alerts(ctx: Ctx, q: Body<typeof alertsQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.stockLevel.findMany({
    where: {
      warehouse: { propertyId: q.propertyId, deletedAt: null, isActive: true },
      item: { deletedAt: null, isActive: true },
    },
    include: levelInclude,
  });
  const out = rows
    .map(toLevel)
    .filter((l) => l.minQty > 0 && l.status !== 'OK')
    .sort((a, b) =>
      a.status === b.status
        ? a.qty / (a.minQty || 1) - b.qty / (b.minQty || 1)
        : a.status === 'OUT'
          ? -1
          : 1,
    );
  return { items: out, count: out.length, updatedAt: iso(new Date()) };
}
