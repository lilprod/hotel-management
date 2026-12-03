import { assertPropertyAccess, invalid, num, parseDay } from '../property/common.js';
import type { Ctx } from './common.js';
import { dayRange, decMilli, stockValue, type Body } from './common.js';
import { milliNumber } from './qty.js';
import { portionCost, recipeInclude } from './recipes.js';
import type { foodCostQuery, periodQuery, valuationQuery } from './schemas.js';

const MAX_DAYS = 366;

function checkRange(from: string, to: string) {
  const f = parseDay(from);
  const t = parseDay(to);
  if (t < f) throw invalid('to', 'The end precedes the start', 'BAD_RANGE');
  if ((t.getTime() - f.getTime()) / 86_400_000 >= MAX_DAYS)
    throw invalid('to', `The range is limited to ${MAX_DAYS} days`, 'RANGE_TOO_LARGE');
}

/** Stock value per store: quantity on hand x weighted average cost (integer minor units). */
export async function valuation(ctx: Ctx, q: Body<typeof valuationQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const levels = await ctx.db.stockLevel.findMany({
    where: { warehouse: { propertyId: q.propertyId, deletedAt: null } },
    include: {
      item: { select: { avgCost: true, category: true } },
      warehouse: { select: { id: true, name: true, kind: true } },
    },
  });
  const stores = new Map<
    string,
    { warehouseId: string; name: string; kind: string; items: number; value: bigint }
  >();
  for (const l of levels) {
    const v = stockValue(l.qty, l.item.avgCost);
    const s = stores.get(l.warehouseId) ?? {
      warehouseId: l.warehouseId,
      name: l.warehouse.name,
      kind: l.warehouse.kind,
      items: 0,
      value: 0n,
    };
    if (decMilli(l.qty) > 0n) s.items += 1;
    s.value += v;
    stores.set(l.warehouseId, s);
  }
  const items = [...stores.values()]
    .map((s) => ({ ...s, value: num(s.value) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { items, total: items.reduce((s, r) => s + r.value, 0), currency: 'XOF' };
}

async function movementsOf(ctx: Ctx, q: Body<typeof periodQuery>, types?: string[]) {
  assertPropertyAccess(ctx, q.propertyId);
  checkRange(q.from, q.to);
  return ctx.db.stockMovement.findMany({
    where: {
      warehouse: { propertyId: q.propertyId },
      ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
      createdAt: dayRange(q.from, q.to),
      ...(types ? { type: { in: types as never[] } } : {}),
    },
    include: {
      item: { select: { sku: true, name: true, unit: true } },
      warehouse: { select: { name: true, department: { select: { code: true, name: true } } } },
    },
  });
}

/** Movements of a period: totals per type and per item (quantities in stock units, values signed). */
export async function movementsReport(ctx: Ctx, q: Body<typeof periodQuery>) {
  const rows = await movementsOf(ctx, q);
  const byType = new Map<string, { type: string; count: number; qty: bigint; value: bigint }>();
  const byItem = new Map<
    string,
    {
      itemId: string;
      sku: string;
      name: string;
      unit: string;
      inQty: bigint;
      outQty: bigint;
      value: bigint;
    }
  >();
  for (const m of rows) {
    const qty = decMilli(m.qty);
    const value = m.totalCost ?? 0n;
    const t = byType.get(m.type) ?? { type: m.type, count: 0, qty: 0n, value: 0n };
    t.count += 1;
    t.qty += qty;
    t.value += value;
    byType.set(m.type, t);
    const i = byItem.get(m.itemId) ?? {
      itemId: m.itemId,
      sku: m.item.sku,
      name: m.item.name,
      unit: m.item.unit,
      inQty: 0n,
      outQty: 0n,
      value: 0n,
    };
    if (qty > 0n) i.inQty += qty;
    else i.outQty += -qty;
    i.value += value;
    byItem.set(m.itemId, i);
  }
  return {
    from: q.from,
    to: q.to,
    movements: rows.length,
    byType: [...byType.values()].map((t) => ({
      type: t.type,
      count: t.count,
      qty: milliNumber(t.qty),
      value: num(t.value),
    })),
    byItem: [...byItem.values()]
      .map((i) => ({
        itemId: i.itemId,
        sku: i.sku,
        name: i.name,
        unit: i.unit,
        inQty: milliNumber(i.inQty),
        outQty: milliNumber(i.outQty),
        value: num(i.value),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Consumption (CONSUMPTION movements, net of counter-entries) per department of the store. */
export async function consumptionReport(ctx: Ctx, q: Body<typeof periodQuery>) {
  const rows = await movementsOf(ctx, q, ['CONSUMPTION']);
  const depts = new Map<
    string,
    {
      code: string;
      name: string;
      value: bigint;
      lines: Map<string, { name: string; unit: string; qty: bigint; value: bigint }>;
    }
  >();
  for (const m of rows) {
    const d = m.warehouse.department;
    const key = d?.code ?? 'NONE';
    const dep = depts.get(key) ?? { code: key, name: d?.name ?? '-', value: 0n, lines: new Map() };
    // consumption is stored negative: report it as a positive amount, counter-entries net it off
    const qty = -decMilli(m.qty);
    const value = -(m.totalCost ?? 0n);
    dep.value += value;
    const l = dep.lines.get(m.itemId) ?? {
      name: m.item.name,
      unit: m.item.unit,
      qty: 0n,
      value: 0n,
    };
    l.qty += qty;
    l.value += value;
    dep.lines.set(m.itemId, l);
    depts.set(key, dep);
  }
  const items = [...depts.values()].map((d) => ({
    code: d.code,
    name: d.name,
    value: num(d.value),
    items: [...d.lines.entries()]
      .map(([itemId, l]) => ({
        itemId,
        name: l.name,
        unit: l.unit,
        qty: milliNumber(l.qty),
        value: num(l.value),
      }))
      .sort((a, b) => b.value - a.value),
  }));
  return { from: q.from, to: q.to, items, total: items.reduce((s, d) => s + d.value, 0) };
}

/** Losses (breakage, expiry, theft...) of a period, valued at the cost of the movement. */
export async function lossesReport(ctx: Ctx, q: Body<typeof periodQuery>) {
  const rows = await movementsOf(ctx, q, ['LOSS']);
  const items = rows
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((m) => ({
      id: m.id,
      createdAt: m.createdAt.toISOString(),
      itemName: m.item.name,
      unit: m.item.unit,
      warehouseName: m.warehouse.name,
      qty: milliNumber(-decMilli(m.qty)),
      value: num(-(m.totalCost ?? 0n)),
      reason: m.reason,
    }));
  return { from: q.from, to: q.to, items, total: items.reduce((s, r) => s + r.value, 0) };
}

/**
 * Restaurant food cost: for each dish with a recipe, portions sold in the period (settled orders,
 * voided lines excluded) x the current recipe cost against the sales (tax-inclusive, net of line
 * discounts). `foodCostPct` is cost / sales in percent with one decimal.
 */
export async function foodCostReport(ctx: Ctx, q: Body<typeof foodCostQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const to = q.to ?? q.from;
  const from = q.from ?? q.to;
  if (!from || !to) throw invalid('from', 'A period is required', 'RANGE_REQUIRED');
  checkRange(from, to);
  const items = await ctx.db.orderItem.findMany({
    where: {
      status: { not: 'VOID' },
      menuItem: { recipeId: { not: null } },
      order: {
        propertyId: q.propertyId,
        status: { in: ['PAID', 'CHARGED_TO_ROOM'] },
        businessDate: { gte: parseDay(from), lte: parseDay(to) },
        ...(q.outletId ? { outletId: q.outletId } : {}),
      },
    },
    select: {
      menuItemId: true,
      qty: true,
      unitPrice: true,
      discountAmount: true,
      isComplimentary: true,
      menuItem: { select: { nameI18n: true, recipeId: true, outlet: { select: { name: true } } } },
    },
  });
  const recipeIds = [...new Set(items.map((i) => i.menuItem!.recipeId!))];
  const recipes = await ctx.db.recipe.findMany({
    where: { id: { in: recipeIds } },
    include: recipeInclude,
  });
  const cost = new Map(recipes.map((r) => [r.id, portionCost(r)]));
  const by = new Map<
    string,
    {
      menuItemId: string;
      name: string;
      outlet: string;
      portions: number;
      sales: bigint;
      cost: bigint;
      portionCost: bigint;
    }
  >();
  for (const i of items) {
    const mi = i.menuItem!;
    const n = mi.nameI18n as { fr?: string; en?: string } | null;
    const row = by.get(i.menuItemId!) ?? {
      menuItemId: i.menuItemId!,
      name: n?.fr ?? n?.en ?? '',
      outlet: mi.outlet.name,
      portions: 0,
      sales: 0n,
      cost: 0n,
      portionCost: cost.get(mi.recipeId!) ?? 0n,
    };
    row.portions += i.qty;
    row.sales += i.isComplimentary ? 0n : BigInt(i.qty) * i.unitPrice - i.discountAmount;
    row.cost += row.portionCost * BigInt(i.qty);
    by.set(i.menuItemId!, row);
  }
  const pct = (c: bigint, s: bigint) => (s > 0n ? Number((c * 1000n + s / 2n) / s) / 10 : null);
  const rows = [...by.values()]
    .map((r) => ({
      menuItemId: r.menuItemId,
      name: r.name,
      outlet: r.outlet,
      portions: r.portions,
      portionCost: num(r.portionCost),
      sales: num(r.sales),
      cost: num(r.cost),
      foodCostPct: pct(r.cost, r.sales),
    }))
    .sort((a, b) => b.cost - a.cost);
  const sales = rows.reduce((s, r) => s + r.sales, 0);
  const costTotal = rows.reduce((s, r) => s + r.cost, 0);
  return {
    from,
    to,
    items: rows,
    totals: { sales, cost: costTotal, foodCostPct: pct(BigInt(costTotal), BigInt(sales)) },
  };
}
