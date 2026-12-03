import { randomUUID } from 'node:crypto';
import type { Prisma } from '@hm/database';
import {
  assertPropertyAccess,
  conflict,
  formatDay,
  invalid,
  num,
  parseDay,
} from '../property/common.js';
import type { Ctx } from './common.js';
import { TX_OPTS, decMilli, iso, type Body } from './common.js';
import { MILLI, milliNumber, milliString, mulDivRound } from './qty.js';
import { createDraftPo } from './purchasing.js';
import type { listSuggestionsQuery, suggestionsToPoBody } from './schemas.js';
import { inventorySettings } from './settings.js';

/**
 * Reorder suggestions (OP-75). For one item in one store:
 *
 *   avg_daily = net consumption over the last N days / N        (CONSUMPTION + OUT, net of counter-entries)
 *   target    = avg_daily x lead time (days) + safety stock
 *   need      = target - on hand - on order                      (on order = DRAFT / SENT / PARTIAL purchase orders)
 *
 * If there is no demand history but the store is at or under its minimum, the need is the reorder
 * quantity (or the gap to the minimum). The need is then rounded up to a multiple of the reorder
 * quantity (a lot size) and to a whole number of purchase units. Nothing is suggested when the
 * need is not positive. Every figure is kept on the suggestion so the buyer can read why.
 */
export interface SuggestInput {
  onHandMilli: bigint;
  onOrderMilli: bigint;
  /** Net quantity consumed over the window (>= 0), thousandths of a stock unit. */
  consumedMilli: bigint;
  windowDays: number;
  leadDays: number;
  safetyMilli: bigint;
  minMilli: bigint;
  reorderMilli: bigint;
  purchaseFactor: number;
}

export interface SuggestResult {
  suggestedMilli: bigint;
  avgDailyMilli: bigint;
  targetMilli: bigint;
  reason: string;
}

const ceilTo = (v: bigint, unit: bigint) => (unit > 0n ? ((v + unit - 1n) / unit) * unit : v);

export function computeSuggestion(i: SuggestInput): SuggestResult {
  const avgDaily = mulDivRound(i.consumedMilli, 1n, BigInt(Math.max(1, i.windowDays)));
  const target = avgDaily * BigInt(i.leadDays) + i.safetyMilli;
  let need = target - i.onHandMilli - i.onOrderMilli;
  let reason = 'DEMAND';
  if (need <= 0n && i.minMilli > 0n && i.onHandMilli + i.onOrderMilli <= i.minMilli) {
    need = i.reorderMilli > 0n ? i.reorderMilli : i.minMilli - i.onHandMilli - i.onOrderMilli;
    reason = 'BELOW_MIN';
  }
  if (need <= 0n)
    return { suggestedMilli: 0n, avgDailyMilli: avgDaily, targetMilli: target, reason: 'NONE' };
  let q = ceilTo(need, i.reorderMilli);
  q = ceilTo(q, BigInt(i.purchaseFactor) * MILLI);
  return { suggestedMilli: q, avgDailyMilli: avgDaily, targetMilli: target, reason };
}

// ───────────────────────────── daily run ─────────────────────────────

export interface RunResult {
  created: number;
  updated: number;
  removed: number;
  properties: number;
}

/** Recomputes the OPEN suggestions of one property (or all): idempotent, one OPEN row per item and store. */
export async function runSuggestions(
  ctx: Ctx,
  opts: { propertyId?: string | undefined; at?: Date } = {},
): Promise<RunResult> {
  const at = opts.at ?? new Date();
  const properties = await ctx.db.property.findMany({
    where: { ...(opts.propertyId ? { id: opts.propertyId } : {}), deletedAt: null },
    select: { id: true },
  });
  const total: RunResult = { created: 0, updated: 0, removed: 0, properties: 0 };
  for (const p of properties) {
    const r = await runForProperty(ctx, p.id, at);
    total.created += r.created;
    total.updated += r.updated;
    total.removed += r.removed;
    total.properties += 1;
  }
  return total;
}

async function runForProperty(ctx: Ctx, propertyId: string, at: Date) {
  const lookup = { tenantId: ctx.tenantId, propertyId };
  const windowDays = await ctx.services.settings.get(inventorySettings.reorderWindowDays, lookup);
  const defaultLead = await ctx.services.settings.get(
    inventorySettings.defaultLeadTimeDays,
    lookup,
  );
  const since = new Date(at.getTime() - windowDays * 86_400_000);

  const levels = await ctx.db.stockLevel.findMany({
    where: {
      warehouse: { propertyId, isActive: true, deletedAt: null },
      item: { isActive: true, deletedAt: null },
    },
    include: { item: { include: { supplier: { select: { id: true, leadTimeDays: true } } } } },
  });
  const consumed = await ctx.db.stockMovement.groupBy({
    by: ['itemId', 'warehouseId'],
    where: {
      warehouse: { propertyId },
      type: { in: ['CONSUMPTION', 'OUT'] },
      createdAt: { gte: since, lte: at },
    },
    _sum: { qty: true },
  });
  const consumedOf = new Map(
    consumed.map((c) => [`${c.itemId}:${c.warehouseId}`, -decMilli(c._sum.qty)]),
  );

  const pos = await ctx.db.purchaseOrder.findMany({
    where: { propertyId, status: { in: ['DRAFT', 'SENT', 'PARTIAL'] } },
    include: { purchaseOrderLines: true },
  });
  const onOrder = new Map<string, bigint>();
  const bestStore = new Map<string, { wid: string; qty: bigint }>();
  for (const l of levels) {
    const q = decMilli(l.qty);
    const cur = bestStore.get(l.itemId);
    if (!cur || q > cur.qty) bestStore.set(l.itemId, { wid: l.warehouseId, qty: q });
  }
  for (const po of pos)
    for (const l of po.purchaseOrderLines) {
      const left = (decMilli(l.qty) - decMilli(l.receivedQty)) * BigInt(l.purchaseFactor);
      if (left <= 0n) continue;
      const wid = po.warehouseId ?? bestStore.get(l.itemId)?.wid;
      if (!wid) continue;
      onOrder.set(`${l.itemId}:${wid}`, (onOrder.get(`${l.itemId}:${wid}`) ?? 0n) + left);
    }

  const existing = await ctx.db.reorderSuggestion.findMany({
    where: { warehouse: { propertyId }, status: 'OPEN' },
    select: { id: true, itemId: true, warehouseId: true },
  });
  const existingOf = new Map(existing.map((e) => [`${e.itemId}:${e.warehouseId}`, e.id]));

  let created = 0;
  let updated = 0;
  let removed = 0;
  const keep = new Set<string>();
  await ctx.db.$transaction(async (tx) => {
    for (const l of levels) {
      const key = `${l.itemId}:${l.warehouseId}`;
      const lead = l.item.leadTimeDays ?? l.item.supplier?.leadTimeDays ?? defaultLead;
      const s = computeSuggestion({
        onHandMilli: decMilli(l.qty),
        onOrderMilli: onOrder.get(key) ?? 0n,
        consumedMilli: consumedOf.get(key) && consumedOf.get(key)! > 0n ? consumedOf.get(key)! : 0n,
        windowDays,
        leadDays: lead,
        safetyMilli: decMilli(l.item.safetyQty),
        minMilli: decMilli(l.minQty ?? l.item.minQty),
        reorderMilli: decMilli(l.reorderQty ?? l.item.reorderQty),
        purchaseFactor: l.item.purchaseFactor,
      });
      if (s.suggestedMilli <= 0n) continue;
      keep.add(key);
      const data = {
        supplierId: l.item.supplierId,
        suggestedQty: milliString(s.suggestedMilli),
        currentQty: l.qty.toFixed(3),
        avgDaily: milliString(s.avgDailyMilli),
        leadDays: lead,
        safetyQty: l.item.safetyQty.toFixed(3),
        onOrderQty: milliString(onOrder.get(key) ?? 0n),
        runDate: parseDay(formatDay(at)),
        generatedAt: at,
        reason: s.reason,
      };
      const id = existingOf.get(key);
      if (id) {
        await tx.reorderSuggestion.update({ where: { id }, data });
        updated += 1;
      } else {
        await tx.reorderSuggestion.create({
          data: {
            id: randomUUID(),
            tenantId: ctx.tenantId,
            itemId: l.itemId,
            warehouseId: l.warehouseId,
            ...data,
          },
        });
        created += 1;
      }
    }
    // OPEN suggestions that are no longer needed go away (dismissed ones stay as history).
    const stale = existing.filter((e) => !keep.has(`${e.itemId}:${e.warehouseId}`));
    if (stale.length) {
      await tx.reorderSuggestion.deleteMany({ where: { id: { in: stale.map((e) => e.id) } } });
      removed = stale.length;
    }
  }, TX_OPTS);
  return { created, updated, removed };
}

// ───────────────────────────── board and purchase order ─────────────────────────────

const include = {
  item: {
    select: {
      sku: true,
      name: true,
      unit: true,
      purchaseUnit: true,
      purchaseFactor: true,
      avgCost: true,
      supplierId: true,
    },
  },
  warehouse: { select: { name: true, propertyId: true } },
  supplier: { select: { name: true } },
} satisfies Prisma.ReorderSuggestionInclude;
type Row = Prisma.ReorderSuggestionGetPayload<{ include: typeof include }>;

const toSuggestion = (s: Row) => ({
  id: s.id,
  itemId: s.itemId,
  sku: s.item.sku,
  itemName: s.item.name,
  unit: s.item.unit,
  purchaseUnit: s.item.purchaseUnit,
  purchaseFactor: s.item.purchaseFactor,
  warehouseId: s.warehouseId,
  warehouseName: s.warehouse.name,
  supplierId: s.supplierId,
  supplierName: s.supplier?.name ?? null,
  suggestedQty: milliNumber(decMilli(s.suggestedQty)),
  currentQty: milliNumber(decMilli(s.currentQty)),
  avgDaily: milliNumber(decMilli(s.avgDaily)),
  leadDays: s.leadDays,
  safetyQty: milliNumber(decMilli(s.safetyQty)),
  onOrderQty: milliNumber(decMilli(s.onOrderQty)),
  reason: s.reason,
  status: s.status,
  purchaseOrderId: s.purchaseOrderId,
  generatedAt: iso(s.generatedAt),
  estimatedCost: num(mulDivRound(decMilli(s.suggestedQty), s.item.avgCost, MILLI)),
});

export async function listSuggestions(ctx: Ctx, q: Body<typeof listSuggestionsQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.reorderSuggestion.findMany({
    where: { warehouse: { propertyId: q.propertyId }, status: q.status },
    include,
    orderBy: [{ item: { name: 'asc' } }, { id: 'asc' }],
  });
  return { items: rows.map(toSuggestion) };
}

export async function dismissSuggestion(ctx: Ctx, id: string) {
  const s = await ctx.db.reorderSuggestion.findFirst({ where: { id }, include });
  if (!s) throw invalid('id', 'Unknown suggestion', 'not_found');
  assertPropertyAccess(ctx, s.warehouse.propertyId);
  if (s.status !== 'OPEN') throw conflict('The suggestion is not open', { reason: 'NOT_OPEN' });
  const row = await ctx.db.reorderSuggestion.update({
    where: { id },
    data: { status: 'DISMISSED' },
    include,
  });
  await ctx.audit({
    action: 'inventory.suggestion_dismiss',
    entity: 'reorder_suggestion',
    entityId: id,
  });
  return toSuggestion(row);
}

/**
 * Draft purchase orders from selected suggestions: one per (property, supplier), lines in
 * purchase units at the item's current cost per purchase unit (editable while DRAFT).
 */
export async function suggestionsToPo(ctx: Ctx, input: Body<typeof suggestionsToPoBody>) {
  const rows = await ctx.db.reorderSuggestion.findMany({
    where: { id: { in: input.suggestionIds }, status: 'OPEN' },
    include,
  });
  if (rows.length !== new Set(input.suggestionIds).size)
    throw conflict('Some suggestions are no longer open', { reason: 'NOT_OPEN' });
  for (const r of rows) assertPropertyAccess(ctx, r.warehouse.propertyId);
  const groups = new Map<string, Row[]>();
  const missing: string[] = [];
  for (const r of rows) {
    const supplierId = input.supplierId ?? r.supplierId ?? r.item.supplierId;
    if (!supplierId) {
      missing.push(r.item.sku);
      continue;
    }
    const key = `${r.warehouse.propertyId}:${supplierId}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  if (missing.length)
    throw conflict('Some items have no supplier', { reason: 'NO_SUPPLIER', skus: missing });
  const orders = await ctx.db.$transaction(async (tx) => {
    const made = [];
    for (const [key, list] of groups) {
      const [propertyId, supplierId] = key.split(':') as [string, string];
      const byItem = new Map<string, { qty: bigint; row: Row }>();
      for (const r of list) {
        const cur = byItem.get(r.itemId);
        byItem.set(r.itemId, { qty: (cur?.qty ?? 0n) + decMilli(r.suggestedQty), row: r });
      }
      const stores = new Set(list.map((r) => r.warehouseId));
      const po = await createDraftPo(ctx, tx, {
        propertyId,
        supplierId,
        warehouseId: stores.size === 1 ? [...stores][0]! : null,
        notes: 'Générée depuis les suggestions de réapprovisionnement',
        lines: [...byItem].map(([itemId, v]) => {
          const factor = BigInt(v.row.item.purchaseFactor);
          return {
            itemId,
            qty: milliNumber(mulDivRound(v.qty, 1n, factor)),
            unitCost: num(v.row.item.avgCost * factor),
          };
        }),
      });
      await tx.reorderSuggestion.updateMany({
        where: { id: { in: list.map((r) => r.id) } },
        data: { status: 'ORDERED', purchaseOrderId: po.id },
      });
      made.push({
        id: po.id,
        number: po.number,
        supplierId,
        total: num(po.total),
        lines: po.purchaseOrderLines.length,
      });
    }
    return made;
  }, TX_OPTS);
  await ctx.audit({
    action: 'inventory.po_from_suggestions',
    entity: 'purchase_order',
    after: { orders: orders.map((o) => o.number), suggestions: rows.length },
  });
  return { orders };
}
