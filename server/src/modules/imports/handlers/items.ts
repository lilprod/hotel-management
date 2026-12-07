/**
 * Stock items (L8 inventory). The SKU is the natural key. The initial stock is never written to
 * the level: it becomes an « initial stock » goods-in movement of the warehouse (immutable
 * movements, weighted average cost), only for an item created by the row.
 */
import { AppError } from '../../../lib/errors.js';
import { createItemBody, updateItemBody } from '../../inventory/schemas.js';
import { createItem, updateItem } from '../../inventory/catalog.js';
import { entry } from '../../inventory/movements.js';
import { fold } from '../normalize.js';
import { lookupRef, readValues, recordRef } from '../read.js';
import { issue, issuesOfZod, newPlan, type Handler } from '../types.js';

interface State {
  /** Warehouses of the property: lower-cased name → id; `first` is the default. */
  warehouses: Map<string, string>;
  first: string | null;
  skus: Set<string>;
}

const num = (d: { toString(): string } | null | undefined): number => (d ? Number(d.toString()) : 0);

export const itemsHandler: Handler<State> = {
  entity: 'items',
  async prepare(ctx, run) {
    if (!run.propertyId) throw new AppError('BAD_REQUEST', undefined, { detail: 'A property is required' });
    const ws = await ctx.db.warehouse.findMany({
      where: { propertyId: run.propertyId, deletedAt: null, isActive: true },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    });
    return {
      warehouses: new Map(ws.map((w) => [fold(w.name), w.id])),
      first: ws[0]?.id ?? null,
      skus: new Set(),
    };
  },

  async plan(ctx, raw, st, run) {
    const p = newPlan();
    readValues('items', raw, p);
    if (p.errors.length) return p;
    const v = p.values;
    const sku = String(v.sku);
    p.key = sku.toLowerCase();
    const fields = {
      name: v.name,
      unit: v.unit,
      category: v.category,
      purchaseUnit: v.purchaseUnit,
      purchaseFactor: v.purchaseFactor,
      consumptionUnit: v.consumptionUnit,
      consumptionFactor: v.consumptionFactor,
      minQty: v.minQty,
      reorderQty: v.reorderQty,
      safetyQty: v.safetyQty,
      salePrice: v.salePrice,
    };
    const clear = Object.fromEntries(Object.entries(fields).filter(([, x]) => x !== undefined));
    const refId = await lookupRef(ctx, 'items', v.externalRef as string | undefined);
    const existing =
      (refId ? await ctx.db.inventoryItem.findFirst({ where: { id: refId } }) : null) ??
      (await ctx.db.inventoryItem.findFirst({ where: { sku } }));
    const initial = v.initialQty as number | undefined;

    // Warehouse of the initial stock: named by the row, chosen for the import, or the first one.
    let warehouseId: string | null = null;
    if (initial !== undefined && initial > 0) {
      if (v.warehouse !== undefined) {
        warehouseId = st.warehouses.get(fold(String(v.warehouse))) ?? null;
        if (!warehouseId) p.errors.push(issue('warehouse', 'WAREHOUSE_UNKNOWN', { value: String(v.warehouse) }));
      } else warehouseId = run.options.warehouseId ?? st.first;
      if (!warehouseId && !p.errors.length) p.errors.push(issue('warehouse', 'NO_WAREHOUSE'));
      if (p.errors.length) return p;
    }

    if (existing) {
      p.entityId = existing.id;
      if (initial !== undefined && initial > 0) p.warnings.push(issue('initialQty', 'INITIAL_STOCK_IGNORED'));
      if (run.options.existing === 'SKIP') {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'EXISTS_LEFT_AS_IS'));
        return p;
      }
      const current: Record<string, unknown> = {
        name: existing.name,
        unit: existing.unit,
        category: existing.category,
        purchaseUnit: existing.purchaseUnit,
        purchaseFactor: existing.purchaseFactor,
        consumptionUnit: existing.consumptionUnit,
        consumptionFactor: existing.consumptionFactor,
        minQty: num(existing.minQty),
        reorderQty: num(existing.reorderQty),
        safetyQty: num(existing.safetyQty),
        salePrice: existing.salePrice === null ? null : Number(existing.salePrice),
      };
      const patch = Object.fromEntries(Object.entries(clear).filter(([k, x]) => current[k] !== x));
      if (!Object.keys(patch).length) {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'UNCHANGED'));
        return p;
      }
      const parsed = updateItemBody.safeParse(patch);
      if (!parsed.success) {
        p.errors.push(...issuesOfZod(parsed.error));
        return p;
      }
      if (!Object.keys(patch).length) {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'UNCHANGED'));
        return p;
      }
      p.action = 'UPDATE';
      p.data = { patch: parsed.data };
      return p;
    }
    if (st.skus.has(sku.toLowerCase())) p.warnings.push(issue('sku', 'DUPLICATE_IN_FILE'));
    st.skus.add(sku.toLowerCase());
    const parsed = createItemBody.safeParse({ sku, ...clear, ...(v.unitCost !== undefined ? { avgCost: v.unitCost } : {}) });
    if (!parsed.success) {
      p.errors.push(...issuesOfZod(parsed.error));
      return p;
    }
    p.data = { input: parsed.data, warehouseId, initial: initial && initial > 0 ? initial : 0, unitCost: Number(v.unitCost ?? 0) };
    return p;
  },

  async commit(ctx, p, _st, run) {
    const d = p.data as {
      input?: Parameters<typeof createItem>[1];
      patch?: Parameters<typeof updateItem>[2];
      warehouseId?: string | null;
      initial?: number;
      unitCost?: number;
    };
    if (p.action === 'UPDATE' && p.entityId) {
      await updateItem(ctx, p.entityId, d.patch!);
      return { result: 'UPDATED', entityId: p.entityId };
    }
    const item = await createItem(ctx, d.input!);
    await recordRef(ctx, 'items', p.values.externalRef as string | undefined, item.id, run.jobId);
    if (d.initial && d.warehouseId) {
      await entry(ctx, {
        warehouseId: d.warehouseId,
        itemId: item.id,
        qty: d.initial,
        unitCost: d.unitCost ?? 0,
        reason: 'Stock initial (import)',
      });
    }
    return { result: 'CREATED', entityId: item.id };
  },
};
