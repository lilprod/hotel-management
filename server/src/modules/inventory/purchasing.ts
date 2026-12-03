import type { Prisma } from '@hm/database';
import { sellerParty } from '../folio/parties.js';
import { notificationDeps } from '../notifications/deps.js';
import { renderPdf } from '../notifications/jobs.js';
import {
  assertPropertyAccess,
  conflict,
  formatDay,
  invalid,
  must,
  num,
  pageArgs,
  parseDay,
  toPage,
} from '../property/common.js';
import { formatSequence, nextSequence, sequenceScope } from '../sequences/service.js';
import type { Ctx } from './common.js';
import { SRC, TX_OPTS, decMilli, iso, loadWarehouse, type Body } from './common.js';
import { publishPurchaseOrder } from './events.js';
import { milliNumber, milliString, mulDivRound, toMilli, valueOf } from './qty.js';
import type {
  cancelPoBody,
  createPoBody,
  listPoQuery,
  listSuppliersQuery,
  receiveBody,
  supplierBody,
  updatePoBody,
  updateSupplierBody,
} from './schemas.js';
import { applyMany, type MoveInput } from './stock.js';

/** Purchase orders are numbered gap-free per property and year: BC-2026-00001. */
export const PO_NUMBER_PATTERN = 'BC-{YYYY}-{seq:5}';

// ───────────────────────────── suppliers ─────────────────────────────

const toSupplier = (s: Prisma.SupplierGetPayload<object>) => ({
  id: s.id,
  name: s.name,
  contactName: s.contactName,
  phone: s.phone,
  email: s.email,
  address: s.address,
  taxId: s.taxId,
  paymentTerms: s.paymentTerms,
  leadTimeDays: s.leadTimeDays,
  isActive: s.isActive,
});

export async function listSuppliers(ctx: Ctx, q: Body<typeof listSuppliersQuery>) {
  const rows = await ctx.db.supplier.findMany({
    where: {
      deletedAt: null,
      ...(q.active !== undefined ? { isActive: q.active } : {}),
      ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}),
    },
    orderBy: { name: 'asc' },
  });
  return { items: rows.map(toSupplier) };
}

export async function createSupplier(ctx: Ctx, i: Body<typeof supplierBody>) {
  const s = await ctx.db.supplier.create({
    data: {
      tenantId: ctx.tenantId,
      name: i.name,
      contactName: i.contactName ?? null,
      phone: i.phone ?? null,
      email: i.email ?? null,
      address: i.address ?? null,
      taxId: i.taxId ?? null,
      paymentTerms: i.paymentTerms ?? null,
      leadTimeDays: i.leadTimeDays ?? null,
    },
  });
  await ctx.audit({
    action: 'inventory.supplier_create',
    entity: 'supplier',
    entityId: s.id,
    after: { name: s.name },
  });
  return toSupplier(s);
}

export async function updateSupplier(ctx: Ctx, id: string, i: Body<typeof updateSupplierBody>) {
  must(await ctx.db.supplier.findFirst({ where: { id, deletedAt: null } }), 'Supplier');
  const s = await ctx.db.supplier.update({ where: { id }, data: i });
  await ctx.audit({
    action: 'inventory.supplier_update',
    entity: 'supplier',
    entityId: id,
    after: i as Prisma.InputJsonValue,
  });
  return toSupplier(s);
}

// ───────────────────────────── purchase orders ─────────────────────────────

const poInclude = {
  supplier: { select: { id: true, name: true } },
  warehouse: { select: { id: true, name: true } },
  purchaseOrderLines: {
    include: { item: { select: { sku: true, name: true, unit: true, purchaseUnit: true } } },
    orderBy: { createdAt: 'asc' },
  },
  goodsReceipts: {
    include: { goodsReceiptLines: true },
    orderBy: { receivedAt: 'asc' },
  },
} satisfies Prisma.PurchaseOrderInclude;
type PoRow = Prisma.PurchaseOrderGetPayload<{ include: typeof poInclude }>;

export function toPo(p: PoRow) {
  return {
    id: p.id,
    propertyId: p.propertyId,
    number: p.number,
    status: p.status,
    supplierId: p.supplierId,
    supplierName: p.supplier.name,
    warehouseId: p.warehouseId,
    warehouseName: p.warehouse?.name ?? null,
    orderedAt: iso(p.orderedAt),
    sentAt: iso(p.sentAt),
    closedAt: iso(p.closedAt),
    cancelledAt: iso(p.cancelledAt),
    cancelReason: p.cancelReason,
    expectedAt: p.expectedAt ? formatDay(p.expectedAt) : null,
    currency: p.currency,
    total: num(p.total),
    notes: p.notes,
    createdAt: iso(p.createdAt),
    lines: p.purchaseOrderLines.map((l) => ({
      id: l.id,
      itemId: l.itemId,
      sku: l.item.sku,
      itemName: l.item.name,
      unit: l.unit ?? l.item.purchaseUnit ?? l.item.unit,
      purchaseFactor: l.purchaseFactor,
      qty: milliNumber(decMilli(l.qty)),
      receivedQty: milliNumber(decMilli(l.receivedQty)),
      unitCost: num(l.unitCost),
      amount: num(l.amount),
    })),
    receipts: p.goodsReceipts.map((r) => ({
      id: r.id,
      receivedAt: iso(r.receivedAt),
      warehouseId: r.warehouseId,
      reference: r.reference,
      lines: r.goodsReceiptLines.map((l) => ({
        purchaseOrderLineId: l.purchaseOrderLineId,
        itemId: l.itemId,
        qty: milliNumber(decMilli(l.qty)),
        unitCost: num(l.unitCost),
      })),
    })),
  };
}

async function loadPo(ctx: Ctx, id: string, db: Pick<Ctx['db'], 'purchaseOrder'> = ctx.db) {
  const p = must(
    await db.purchaseOrder.findFirst({ where: { id }, include: poInclude }),
    'Purchase order',
  );
  assertPropertyAccess(ctx, p.propertyId);
  return p;
}

export async function getPo(ctx: Ctx, id: string) {
  return toPo(await loadPo(ctx, id));
}

export async function listPos(ctx: Ctx, q: Body<typeof listPoQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.purchaseOrder.findMany({
    where: {
      propertyId: q.propertyId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.supplierId ? { supplierId: q.supplierId } : {}),
    },
    include: poInclude,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...pageArgs(q),
  });
  const p = toPage(rows, q.limit);
  return { ...p, items: p.items.map(toPo) };
}

interface LineInput {
  itemId: string;
  qty: number;
  unitCost: number;
}

/** Order lines with the unit snapshot of the item; amount = qty x unit cost, rounded half up. */
async function buildLines(ctx: Ctx, lines: readonly LineInput[]) {
  const ids = lines.map((l) => l.itemId);
  if (new Set(ids).size !== ids.length)
    throw invalid('lines', 'An item appears twice', 'duplicate');
  const items = await ctx.db.inventoryItem.findMany({
    where: { id: { in: ids }, deletedAt: null },
  });
  if (items.length !== ids.length) throw invalid('lines', 'Unknown item', 'not_found');
  const byId = new Map(items.map((i) => [i.id, i]));
  const rows = lines.map((l) => {
    const item = byId.get(l.itemId)!;
    const amount = valueOf(toMilli(l.qty), BigInt(l.unitCost));
    return {
      itemId: l.itemId,
      qty: milliString(toMilli(l.qty)),
      unitCost: BigInt(l.unitCost),
      amount,
      purchaseFactor: item.purchaseFactor,
      unit: item.purchaseUnit ?? item.unit,
    };
  });
  return { rows, total: rows.reduce((s, r) => s + r.amount, 0n) };
}

async function assertSupplierWarehouse(
  ctx: Ctx,
  propertyId: string,
  supplierId?: string,
  warehouseId?: string | null,
) {
  if (supplierId) {
    const s = await ctx.db.supplier.findFirst({
      where: { id: supplierId, deletedAt: null, isActive: true },
    });
    if (!s) throw invalid('supplierId', 'Unknown or inactive supplier', 'not_found');
  }
  if (warehouseId) {
    const w = await loadWarehouse(ctx, warehouseId);
    if (w.propertyId !== propertyId)
      throw invalid('warehouseId', 'Store of another property', 'wrong_property');
  }
}

/** Shared by the HTTP route and the reorder suggestions: writes a numbered DRAFT. */
export async function createDraftPo(
  ctx: Ctx,
  tx: Ctx['db'] | Parameters<Parameters<Ctx['db']['$transaction']>[0]>[0],
  input: {
    propertyId: string;
    supplierId: string;
    warehouseId?: string | null | undefined;
    expectedAt?: string | null | undefined;
    notes?: string | null | undefined;
    lines: readonly LineInput[];
  },
) {
  const { rows, total } = await buildLines(ctx, input.lines);
  const year = new Date().getUTCFullYear();
  const db = tx as Parameters<Parameters<Ctx['db']['$transaction']>[0]>[0];
  const seq = await nextSequence(
    db,
    sequenceScope(ctx.tenantId, input.propertyId),
    'purchase_order',
    { year },
  );
  return db.purchaseOrder.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: input.propertyId,
      supplierId: input.supplierId,
      warehouseId: input.warehouseId ?? null,
      number: formatSequence(PO_NUMBER_PATTERN, seq, year),
      status: 'DRAFT',
      total,
      expectedAt: input.expectedAt ? parseDay(input.expectedAt) : null,
      notes: input.notes ?? null,
      createdBy: ctx.actorId,
      purchaseOrderLines: { create: rows.map((r) => ({ tenantId: ctx.tenantId, ...r })) },
    },
    include: poInclude,
  });
}

export async function createPo(ctx: Ctx, i: Body<typeof createPoBody>) {
  assertPropertyAccess(ctx, i.propertyId);
  await assertSupplierWarehouse(ctx, i.propertyId, i.supplierId, i.warehouseId);
  const po = await ctx.db.$transaction((tx) => createDraftPo(ctx, tx, i), TX_OPTS);
  await ctx.audit({
    action: 'inventory.po_create',
    entity: 'purchase_order',
    entityId: po.id,
    after: { number: po.number, total: num(po.total) },
  });
  return toPo(po);
}

const lockPo = (tx: Parameters<Parameters<Ctx['db']['$transaction']>[0]>[0], id: string) =>
  tx.$queryRaw`SELECT id FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;

export async function updatePo(ctx: Ctx, id: string, i: Body<typeof updatePoBody>) {
  const p0 = await loadPo(ctx, id);
  if (p0.status !== 'DRAFT')
    throw conflict('Only a draft can be edited', { reason: 'PO_NOT_DRAFT', status: p0.status });
  await assertSupplierWarehouse(ctx, p0.propertyId, i.supplierId, i.warehouseId);
  const built = i.lines ? await buildLines(ctx, i.lines) : null;
  await ctx.db.$transaction(async (tx) => {
    await lockPo(tx, id);
    const cur = await tx.purchaseOrder.findFirstOrThrow({ where: { id } });
    if (cur.status !== 'DRAFT')
      throw conflict('Only a draft can be edited', { reason: 'PO_NOT_DRAFT' });
    if (built) {
      await tx.purchaseOrderLine.deleteMany({ where: { purchaseOrderId: id } });
      await tx.purchaseOrderLine.createMany({
        data: built.rows.map((r) => ({ tenantId: ctx.tenantId, purchaseOrderId: id, ...r })),
      });
    }
    await tx.purchaseOrder.update({
      where: { id },
      data: {
        ...(i.supplierId !== undefined ? { supplierId: i.supplierId } : {}),
        ...(i.warehouseId !== undefined ? { warehouseId: i.warehouseId } : {}),
        ...(i.expectedAt !== undefined
          ? { expectedAt: i.expectedAt ? parseDay(i.expectedAt) : null }
          : {}),
        ...(i.notes !== undefined ? { notes: i.notes } : {}),
        ...(built ? { total: built.total } : {}),
      },
    });
  }, TX_OPTS);
  await ctx.audit({ action: 'inventory.po_update', entity: 'purchase_order', entityId: id });
  return getPo(ctx, id);
}

async function transition(
  ctx: Ctx,
  id: string,
  from: readonly string[],
  data: Prisma.PurchaseOrderUncheckedUpdateInput,
  action: string,
  audit: Record<string, unknown> = {},
) {
  await loadPo(ctx, id);
  const po = await ctx.db.$transaction(async (tx) => {
    await lockPo(tx, id);
    const cur = await tx.purchaseOrder.findFirstOrThrow({
      where: { id },
      include: { purchaseOrderLines: true },
    });
    if (!from.includes(cur.status))
      throw conflict(`Not allowed from status ${cur.status}`, {
        reason: 'PO_BAD_STATUS',
        status: cur.status,
      });
    if (data.status === 'SENT' && !cur.purchaseOrderLines.length)
      throw conflict('The order has no line', { reason: 'PO_EMPTY' });
    const row = await tx.purchaseOrder.update({ where: { id }, data, include: poInclude });
    await publishPurchaseOrder(tx, {
      propertyId: row.propertyId,
      purchaseOrderId: id,
      number: row.number,
      status: row.status,
    });
    return row;
  }, TX_OPTS);
  await ctx.audit({
    action,
    entity: 'purchase_order',
    entityId: id,
    after: { status: po.status, ...audit },
  });
  return toPo(po);
}

export const sendPo = (ctx: Ctx, id: string) =>
  transition(
    ctx,
    id,
    ['DRAFT'],
    { status: 'SENT', sentAt: new Date(), orderedAt: new Date() },
    'inventory.po_send',
  );

export const cancelPo = (ctx: Ctx, id: string, i: Body<typeof cancelPoBody>) =>
  transition(
    ctx,
    id,
    ['DRAFT', 'SENT'],
    { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: i.reason },
    'inventory.po_cancel',
    { reason: i.reason },
  );

/** Closes a received (or partly received, remainder abandoned) order. */
export const closePo = (ctx: Ctx, id: string) =>
  transition(
    ctx,
    id,
    ['RECEIVED', 'PARTIAL'],
    { status: 'CLOSED', closedAt: new Date() },
    'inventory.po_close',
  );

/**
 * Reception (OP-74), full or partial. One goods receipt, and per line one IN movement in the
 * chosen store: quantity in stock units = purchase units x factor, cost per stock unit =
 * cost per purchase unit / factor (rounded half up) which feeds the weighted average cost.
 * The order is locked, so two simultaneous receptions cannot receive more than ordered.
 */
export async function receivePo(ctx: Ctx, id: string, i: Body<typeof receiveBody>) {
  const p0 = await loadPo(ctx, id);
  const store = await loadWarehouse(ctx, i.warehouseId);
  if (store.propertyId !== p0.propertyId)
    throw invalid('warehouseId', 'Store of another property', 'wrong_property');
  const lineIds = i.lines.map((l) => l.lineId);
  if (new Set(lineIds).size !== lineIds.length)
    throw invalid('lines', 'A line appears twice', 'duplicate');
  const result = await ctx.db.$transaction(async (tx) => {
    await lockPo(tx, id);
    const po = await tx.purchaseOrder.findFirstOrThrow({
      where: { id },
      include: { purchaseOrderLines: true },
    });
    if (po.status !== 'SENT' && po.status !== 'PARTIAL')
      throw conflict('The order cannot receive goods in this status', {
        reason: 'PO_BAD_STATUS',
        status: po.status,
      });
    const byId = new Map(po.purchaseOrderLines.map((l) => [l.id, l]));
    const receipt = await tx.goodsReceipt.create({
      data: {
        tenantId: ctx.tenantId,
        purchaseOrderId: id,
        warehouseId: i.warehouseId,
        reference: i.reference ?? null,
        notes: i.notes ?? null,
        createdBy: ctx.actorId,
      },
    });
    const moves: MoveInput[] = [];
    for (const l of i.lines) {
      const line = byId.get(l.lineId);
      if (!line) throw invalid('lines', 'Unknown order line', 'not_found');
      const q = toMilli(l.qty);
      const left = decMilli(line.qty) - decMilli(line.receivedQty);
      if (q > left)
        throw conflict('More than ordered', {
          reason: 'OVER_RECEIPT',
          lineId: l.lineId,
          remaining: milliNumber(left),
        });
      const costPerPurchaseUnit = l.unitCost !== undefined ? BigInt(l.unitCost) : line.unitCost;
      const rl = await tx.goodsReceiptLine.create({
        data: {
          tenantId: ctx.tenantId,
          goodsReceiptId: receipt.id,
          purchaseOrderLineId: line.id,
          itemId: line.itemId,
          qty: milliString(q),
          unitCost: costPerPurchaseUnit,
        },
      });
      await tx.purchaseOrderLine.update({
        where: { id: line.id },
        data: { receivedQty: milliString(decMilli(line.receivedQty) + q) },
      });
      moves.push({
        itemId: line.itemId,
        warehouseId: i.warehouseId,
        type: 'IN',
        qtyMilli: q * BigInt(line.purchaseFactor),
        unitCost: mulDivRound(costPerPurchaseUnit, 1n, BigInt(line.purchaseFactor)),
        sourceType: SRC.goodsReceiptLine,
        sourceId: rl.id,
        reason: `Réception ${po.number}`,
      });
    }
    await applyMany(ctx, tx, moves);
    const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: id } });
    const complete = lines.every((l) => decMilli(l.receivedQty) >= decMilli(l.qty));
    const row = await tx.purchaseOrder.update({
      where: { id },
      data: { status: complete ? 'RECEIVED' : 'PARTIAL' },
      include: poInclude,
    });
    await publishPurchaseOrder(tx, {
      propertyId: row.propertyId,
      purchaseOrderId: id,
      number: row.number,
      status: row.status,
    });
    return { row, receiptId: receipt.id, movements: moves.length };
  }, TX_OPTS);
  await ctx.audit({
    action: 'inventory.po_receive',
    entity: 'purchase_order',
    entityId: id,
    after: { status: result.row.status, receiptId: result.receiptId, lines: i.lines.length },
  });
  return { ...toPo(result.row), receiptId: result.receiptId };
}

/** PDF of the order with the tenant branding (Gotenberg); the file is kept on the order. */
export async function poPdf(ctx: Ctx, id: string) {
  const po = await loadPo(ctx, id);
  const sup = must(await ctx.db.supplier.findFirst({ where: { id: po.supplierId } }), 'Supplier');
  const money = (n: bigint) => ({ amount: num(n), currency: po.currency });
  const out = await renderPdf(ctx.services, {
    type: 'purchase_order',
    data: {
      number: po.number,
      issuedOn: formatDay(po.sentAt ?? po.createdAt),
      ...(po.expectedAt ? { expectedOn: formatDay(po.expectedAt) } : {}),
      buyer: await sellerParty(ctx.services, ctx.db as never, ctx.tenantId, po.propertyId),
      supplier: {
        name: sup.name,
        ...(sup.contactName ? { contactName: sup.contactName } : {}),
        ...(sup.address ? { address: sup.address } : {}),
        ...(sup.phone ? { phone: sup.phone } : {}),
        ...(sup.email ? { email: sup.email } : {}),
      },
      lines: po.purchaseOrderLines.map((l) => ({
        sku: l.item.sku,
        description: l.item.name,
        unit: l.unit ?? l.item.unit,
        quantity: milliNumber(decMilli(l.qty)),
        unitCost: money(l.unitCost),
        amount: money(l.amount),
      })),
      total: money(po.total),
      ...(po.notes ? { notes: po.notes } : {}),
    },
    fileName: `${po.number}.pdf`,
    ...(ctx.actorId ? { createdBy: ctx.actorId } : {}),
  });
  await ctx.db.purchaseOrder.update({ where: { id }, data: { pdfFileId: out.fileId } });
  return {
    fileId: out.fileId,
    url: await notificationDeps(ctx.services).storage.signedUrl(out.key),
  };
}
