import { setPartsConsumer } from '../maintenance/service.js';
import { setMenuAvailabilityProvider, setOrderStockHook } from '../restaurant/index.js';
import type { AvailabilityProvider } from '../restaurant/index.js';
import type { OrderStockHook } from '../restaurant/stock-hook.js';
import type { RCtx } from '../reservations/context.js';
import { setSpaStockHook, type SpaStockHook } from '../spa/stock-hook.js';
import { SRC, decMilli, type Tx } from './common.js';
import { lineStockMilli } from './recipes.js';
import { toMilli } from './qty.js';
import { inventorySettings } from './settings.js';
import { applyMany, reverseSource, type MoveInput } from './stock.js';

export const INVENTORY_FEATURE = 'inventory';

const hasInventory = (ctx: RCtx) => ctx.services.entitlements.has(ctx.tenantId, INVENTORY_FEATURE);

/**
 * Store a point of sale draws from: the warehouse linked to the outlet, else the first active
 * KITCHEN (BAR for a bar) store of the property. `null` = no store configured: nothing is drawn.
 */
export async function warehouseForOutlet(
  db: Pick<Tx, 'warehouse'>,
  outlet: { id: string; propertyId: string; type: string },
) {
  const linked = await db.warehouse.findFirst({
    where: { outletId: outlet.id, isActive: true, deletedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  if (linked) return linked;
  return db.warehouse.findFirst({
    where: {
      propertyId: outlet.propertyId,
      isActive: true,
      deletedAt: null,
      kind: outlet.type === 'BAR' ? 'BAR' : 'KITCHEN',
    },
    orderBy: { createdAt: 'asc' },
  });
}

/**
 * Menu availability (OP-72): a dish is out of stock when one ingredient of its recipe is not
 * covered, for one portion, by the store of its outlet. Parameter
 * `inventory.menu_auto_unavailable` (default on) switches the rule off.
 */
export const inventoryAvailability: AvailabilityProvider = async (ctx, outlet, probes) => {
  const result = new Map<string, boolean>();
  if (!probes.length || !(await hasInventory(ctx))) return result;
  const auto = await ctx.services.settings.get(inventorySettings.autoUnavailable, {
    tenantId: ctx.tenantId,
    propertyId: outlet.propertyId,
  });
  if (!auto) return result;
  const wh = await warehouseForOutlet(ctx.db as unknown as Pick<Tx, 'warehouse'>, outlet);
  if (!wh) return result;
  const recipes = await ctx.db.recipe.findMany({
    where: { id: { in: [...new Set(probes.map((p) => p.recipeId))] } },
    include: {
      recipeLines: { include: { item: { select: { id: true, consumptionFactor: true } } } },
    },
  });
  const levels = await ctx.db.stockLevel.findMany({
    where: {
      warehouseId: wh.id,
      itemId: { in: recipes.flatMap((r) => r.recipeLines.map((l) => l.itemId)) },
    },
    select: { itemId: true, qty: true },
  });
  const onHand = new Map(levels.map((l) => [l.itemId, decMilli(l.qty)]));
  const byRecipe = new Map(recipes.map((r) => [r.id, r]));
  for (const p of probes) {
    const r = byRecipe.get(p.recipeId);
    if (!r || !r.recipeLines.length) continue;
    const y = decMilli(r.yieldQty);
    result.set(
      p.menuItemId,
      r.recipeLines.every(
        (l) =>
          (onHand.get(l.itemId) ?? 0n) >=
          lineStockMilli(decMilli(l.qty), y, l.item.consumptionFactor, 1),
      ),
    );
  }
  return result;
};

/**
 * Restaurant consumption: when lines are SENT to the kitchen, the recipes are drawn from the
 * store of the outlet (one CONSUMPTION movement per line and ingredient, idempotent). Cancelling
 * a sent line, or the whole order, writes the counter-entries.
 */
export const restaurantStock: OrderStockHook = {
  async onSent(ctx, tx, order, lines) {
    if (!(await hasInventory(ctx))) return;
    const wh = await warehouseForOutlet(tx, order.outlet);
    if (!wh) return;
    const menuIds = [...new Set(lines.flatMap((l) => (l.menuItemId ? [l.menuItemId] : [])))];
    if (!menuIds.length) return;
    const menu = await tx.menuItem.findMany({
      where: { id: { in: menuIds } },
      select: { id: true, recipeId: true },
    });
    const recipeIds = [...new Set(menu.flatMap((m) => (m.recipeId ? [m.recipeId] : [])))];
    if (!recipeIds.length) return;
    const recipes = await tx.recipe.findMany({
      where: { id: { in: recipeIds } },
      include: { recipeLines: { include: { item: { select: { consumptionFactor: true } } } } },
    });
    const recipeOf = new Map(menu.map((m) => [m.id, recipes.find((r) => r.id === m.recipeId)]));
    const moves: MoveInput[] = [];
    for (const l of lines) {
      const r = l.menuItemId ? recipeOf.get(l.menuItemId) : undefined;
      if (!r) continue;
      for (const rl of r.recipeLines) {
        const q = lineStockMilli(
          decMilli(rl.qty),
          decMilli(r.yieldQty),
          rl.item.consumptionFactor,
          l.qty,
        );
        if (q <= 0n) continue;
        moves.push({
          itemId: rl.itemId,
          warehouseId: wh.id,
          type: 'CONSUMPTION',
          qtyMilli: -q,
          sourceType: SRC.orderItem,
          sourceId: l.id,
          reason: `Commande ${order.number}`,
        });
      }
    }
    if (moves.length) await applyMany(ctx, tx, moves);
  },
  async onVoided(ctx, tx, order, lineIds, reason) {
    if (!(await hasInventory(ctx))) return;
    for (const id of lineIds)
      await reverseSource(
        ctx,
        tx,
        SRC.orderItem,
        id,
        `Annulation commande ${order.number} : ${reason}`,
      );
  },
};

/**
 * Maintenance parts (OP-80 x OP-72): the parts of a completed work order that reference a stock
 * item leave the maintenance store of the property (CONSUMPTION, idempotent per work order).
 */
export async function consumeParts(
  ctx: RCtx,
  tx: Tx,
  wo: { id: string; requestId: string; propertyId: string },
  parts: readonly { quantity: number; stockItemId?: string | undefined }[],
) {
  if (!(await hasInventory(ctx))) return;
  const wh = await tx.warehouse.findFirst({
    where: { propertyId: wo.propertyId, kind: 'MAINTENANCE', isActive: true, deletedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  if (!wh) return;
  const totals = new Map<string, bigint>();
  for (const p of parts) {
    if (!p.stockItemId || !(p.quantity > 0)) continue;
    totals.set(p.stockItemId, (totals.get(p.stockItemId) ?? 0n) + toMilli(p.quantity));
  }
  if (!totals.size) return;
  await applyMany(
    ctx,
    tx,
    [...totals].map(([itemId, q]) => ({
      itemId,
      warehouseId: wh.id,
      type: 'CONSUMPTION' as const,
      qtyMilli: -q,
      sourceType: SRC.workOrder,
      sourceId: wo.id,
      reason: 'Pièces - intervention de maintenance',
    })),
  );
}

/**
 * Spa products (L13 x OP-72): a completed treatment whose service has a recipe draws its products
 * (one portion) from the SPA store of the property (CONSUMPTION, idempotent per appointment).
 */
export const spaStock: SpaStockHook = async (ctx, tx, a) => {
  if (!(await hasInventory(ctx))) return;
  const service = await tx.spaService.findFirst({
    where: { id: a.serviceId },
    select: { recipeId: true },
  });
  if (!service?.recipeId) return;
  const wh = await tx.warehouse.findFirst({
    where: { propertyId: a.propertyId, kind: 'SPA', isActive: true, deletedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  if (!wh) return;
  const done = await tx.stockMovement.count({
    where: { sourceType: SRC.spaAppointment, sourceId: a.id },
  });
  if (done) return;
  const r = await tx.recipe.findFirst({
    where: { id: service.recipeId },
    include: { recipeLines: { include: { item: { select: { consumptionFactor: true } } } } },
  });
  if (!r) return;
  const moves: MoveInput[] = [];
  for (const rl of r.recipeLines) {
    const q = lineStockMilli(decMilli(rl.qty), decMilli(r.yieldQty), rl.item.consumptionFactor, 1);
    if (q <= 0n) continue;
    moves.push({
      itemId: rl.itemId,
      warehouseId: wh.id,
      type: 'CONSUMPTION',
      qtyMilli: -q,
      sourceType: SRC.spaAppointment,
      sourceId: a.id,
      reason: `Soin ${a.label}`,
    });
  }
  if (moves.length) await applyMany(ctx, tx, moves);
};

let installed = false;
/** Plugs the stock lot into the restaurant and maintenance hooks (idempotent). */
export function installInventoryHooks(): void {
  if (installed) return;
  installed = true;
  setMenuAvailabilityProvider(inventoryAvailability);
  setOrderStockHook(restaurantStock);
  setPartsConsumer(consumeParts);
  setSpaStockHook(spaStock);
}
