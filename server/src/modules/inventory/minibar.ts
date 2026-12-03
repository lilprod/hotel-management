import type { Prisma } from '@hm/database';
import { assertOpen, loadProperty, lockFolio } from '../folio/repository.js';
import { ensureRoomFolio, finishPosting, insertCharge, taxSpecs } from '../folio/service.js';
import {
  assertPropertyAccess,
  conflict,
  dayString as _day,
  invalid,
  must,
  num,
  pageArgs,
  toPage,
} from '../property/common.js';
import { activeStay } from '../restaurant/orders.js';
import type { Ctx } from './common.js';
import { SRC, TX_OPTS, dayRange, iso, type Body, type Tx } from './common.js';
import { applyMany } from './stock.js';
import type {
  minibarCountBody,
  minibarCountsQuery,
  minibarRoomsQuery,
  templateBody,
  templatesQuery,
  updateTemplateBody,
} from './schemas.js';

void _day;

/**
 * Minibar (EX-32). A standard composition per room type (a template with no room type is the
 * default one). The housekeeper counts what is left in the fridge of a room from the mobile
 * screen; what is missing against the standard is consumption:
 *  - re-invoiced on the folio of the stay in house (one MINIBAR line per item, department
 *    MINIBAR, at the template price, taxes of the template item) ;
 *  - drawn from the MINIBAR store of the property (CONSUMPTION movements, idempotent) ;
 *  - the amount to refill is the same quantity (the refill list of the agent).
 * Posting is idempotent: the count row is locked and carries `posted_at` / `folio_id`; a second
 * submission, or a replay, writes nothing more.
 */
export const MINIBAR_DEPARTMENT = 'MINIBAR';

interface TemplateItem {
  itemId: string;
  qty: number;
  price?: number | undefined;
  taxId?: string | null | undefined;
}

const itemsOf = (t: { items: Prisma.JsonValue }) => (t.items as unknown as TemplateItem[]) ?? [];

type TemplateRow = Prisma.MinibarTemplateGetPayload<{
  include: { roomType: { select: { name: true } } };
}>;

async function enrich(ctx: Ctx, t: TemplateRow) {
  const items = itemsOf(t);
  const rows = await ctx.db.inventoryItem.findMany({
    where: { id: { in: items.map((i) => i.itemId) } },
    select: { id: true, sku: true, name: true, unit: true, salePrice: true },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return {
    id: t.id,
    propertyId: t.propertyId,
    roomTypeId: t.roomTypeId,
    roomTypeName: t.roomType?.name ?? null,
    name: t.name,
    items: items.map((i) => {
      const it = byId.get(i.itemId);
      return {
        itemId: i.itemId,
        sku: it?.sku ?? '?',
        name: it?.name ?? '?',
        unit: it?.unit ?? '',
        qty: i.qty,
        price: i.price ?? (it?.salePrice === null || !it ? 0 : num(it.salePrice)),
        taxId: i.taxId ?? null,
      };
    }),
  };
}

async function checkItems(ctx: Ctx, items: readonly TemplateItem[]) {
  const ids = items.map((i) => i.itemId);
  if (new Set(ids).size !== ids.length)
    throw invalid('items', 'An item appears twice', 'duplicate');
  const found = await ctx.db.inventoryItem.count({ where: { id: { in: ids }, deletedAt: null } });
  if (found !== ids.length) throw invalid('items', 'Unknown item', 'not_found');
  for (const i of items)
    if (
      i.taxId &&
      !(await ctx.db.tax.findFirst({
        where: { id: i.taxId, deletedAt: null },
        select: { id: true },
      }))
    )
      throw invalid('items', 'Unknown tax', 'not_found');
}

export async function listTemplates(ctx: Ctx, q: Body<typeof templatesQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.minibarTemplate.findMany({
    where: { propertyId: q.propertyId },
    include: { roomType: { select: { name: true } } },
    orderBy: { name: 'asc' },
  });
  return { items: await Promise.all(rows.map((t) => enrich(ctx, t))) };
}

async function assertRoomType(
  ctx: Ctx,
  propertyId: string,
  roomTypeId: string | null | undefined,
  exceptId?: string,
) {
  if (roomTypeId) {
    const rt = await ctx.db.roomType.findFirst({
      where: { id: roomTypeId, propertyId, deletedAt: null },
    });
    if (!rt) throw invalid('roomTypeId', 'Unknown room type in this property', 'not_found');
  }
  const dup = await ctx.db.minibarTemplate.findFirst({
    where: {
      propertyId,
      roomTypeId: roomTypeId ?? null,
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
  });
  if (dup)
    throw conflict('A composition already exists for this room type', {
      reason: 'TEMPLATE_EXISTS',
    });
}

export async function createTemplate(ctx: Ctx, i: Body<typeof templateBody>) {
  assertPropertyAccess(ctx, i.propertyId);
  await checkItems(ctx, i.items);
  await assertRoomType(ctx, i.propertyId, i.roomTypeId);
  const t = await ctx.db.minibarTemplate.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: i.propertyId,
      roomTypeId: i.roomTypeId ?? null,
      name: i.name,
      items: i.items as unknown as Prisma.InputJsonValue,
    },
    include: { roomType: { select: { name: true } } },
  });
  await ctx.audit({
    action: 'inventory.minibar_template_create',
    entity: 'minibar_template',
    entityId: t.id,
    after: { name: t.name },
  });
  return enrich(ctx, t);
}

export async function updateTemplate(ctx: Ctx, id: string, i: Body<typeof updateTemplateBody>) {
  const t0 = must(await ctx.db.minibarTemplate.findFirst({ where: { id } }), 'Template');
  assertPropertyAccess(ctx, t0.propertyId);
  if (i.items) await checkItems(ctx, i.items);
  if (i.roomTypeId !== undefined) await assertRoomType(ctx, t0.propertyId, i.roomTypeId, id);
  const t = await ctx.db.minibarTemplate.update({
    where: { id },
    data: {
      ...(i.name !== undefined ? { name: i.name } : {}),
      ...(i.roomTypeId !== undefined ? { roomTypeId: i.roomTypeId } : {}),
      ...(i.items ? { items: i.items as unknown as Prisma.InputJsonValue } : {}),
    },
    include: { roomType: { select: { name: true } } },
  });
  await ctx.audit({
    action: 'inventory.minibar_template_update',
    entity: 'minibar_template',
    entityId: id,
  });
  return enrich(ctx, t);
}

export async function deleteTemplate(ctx: Ctx, id: string) {
  const t = must(await ctx.db.minibarTemplate.findFirst({ where: { id } }), 'Template');
  assertPropertyAccess(ctx, t.propertyId);
  const used = await ctx.db.minibarCount.count({ where: { templateId: id } });
  if (used) throw conflict('The composition has counts', { reason: 'TEMPLATE_IN_USE' });
  await ctx.db.minibarTemplate.delete({ where: { id } });
  await ctx.audit({
    action: 'inventory.minibar_template_delete',
    entity: 'minibar_template',
    entityId: id,
  });
  return { deleted: true };
}

/** Mobile view: the rooms of the property with the composition to count and the guest in house. */
export async function minibarRooms(ctx: Ctx, q: Body<typeof minibarRoomsQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const [rooms, templates, stays, last] = await Promise.all([
    ctx.db.room.findMany({
      where: { propertyId: q.propertyId, deletedAt: null, isActive: true },
      include: { roomType: { select: { name: true } } },
      orderBy: [{ floor: 'asc' }, { number: 'asc' }],
    }),
    ctx.db.minibarTemplate.findMany({
      where: { propertyId: q.propertyId },
      include: { roomType: { select: { name: true } } },
    }),
    ctx.db.stay.findMany({
      where: {
        propertyId: q.propertyId,
        checkedOutAt: null,
        reservationRoom: { status: 'CHECKED_IN' },
      },
      select: { id: true, reservationRoom: { select: { roomId: true } } },
    }),
    ctx.db.minibarCount.groupBy({
      by: ['roomId'],
      where: { room: { propertyId: q.propertyId } },
      _max: { countedAt: true },
    }),
  ]);
  const enriched = new Map<string, Awaited<ReturnType<typeof enrich>>>();
  for (const t of templates) enriched.set(t.id, await enrich(ctx, t));
  const byType = new Map(templates.map((t) => [t.roomTypeId, t.id]));
  const stayOf = new Map(stays.map((s) => [s.reservationRoom.roomId, s.id]));
  const lastOf = new Map(last.map((l) => [l.roomId, l._max.countedAt]));
  return {
    items: rooms.map((r) => {
      const tid = byType.get(r.roomTypeId) ?? byType.get(null);
      const t = tid ? enriched.get(tid) : undefined;
      return {
        roomId: r.id,
        number: r.number,
        floor: r.floor,
        roomTypeName: r.roomType.name,
        inHouse: stayOf.has(r.id),
        stayId: stayOf.get(r.id) ?? null,
        lastCountAt: iso(lastOf.get(r.id) ?? null),
        template: t ? { id: t.id, name: t.name, items: t.items } : null,
      };
    }),
  };
}

// ───────────────────────────── counts ─────────────────────────────

interface CountLine {
  itemId: string;
  name: string;
  standard: number;
  remaining: number;
  consumed: number;
  unitPrice: number;
  taxId: string | null;
  amount: number;
}

type CountRow = Prisma.MinibarCountGetPayload<{ include: { room: { select: { number: true } } } }>;
const toCount = (c: CountRow) => ({
  id: c.id,
  roomId: c.roomId,
  roomNumber: c.room.number,
  stayId: c.stayId,
  folioId: c.folioId,
  templateId: c.templateId,
  warehouseId: c.warehouseId,
  countedAt: iso(c.countedAt),
  postedAt: iso(c.postedAt),
  currency: c.currency,
  totalAmount: num(c.totalAmount),
  lines: c.lines as unknown as CountLine[],
  refill: (c.lines as unknown as CountLine[])
    .filter((l) => l.consumed > 0)
    .map((l) => ({ itemId: l.itemId, name: l.name, qty: l.consumed })),
  createdBy: c.createdBy,
});

export async function listCounts(ctx: Ctx, q: Body<typeof minibarCountsQuery>) {
  assertPropertyAccess(ctx, q.propertyId);
  const rows = await ctx.db.minibarCount.findMany({
    where: {
      room: { propertyId: q.propertyId },
      ...(q.roomId ? { roomId: q.roomId } : {}),
      ...(q.from && q.to ? { countedAt: dayRange(q.from, q.to) } : {}),
    },
    include: { room: { select: { number: true } } },
    orderBy: [{ countedAt: 'desc' }, { id: 'desc' }],
    ...pageArgs(q),
  });
  const p = toPage(rows, q.limit);
  return { ...p, items: p.items.map(toCount) };
}

async function loadCount(ctx: Ctx, id: string) {
  const c = must(
    await ctx.db.minibarCount.findFirst({
      where: { id },
      include: { room: { select: { number: true, propertyId: true } } },
    }),
    'Minibar count',
  );
  assertPropertyAccess(ctx, c.room.propertyId);
  return c;
}

/**
 * Posts a count: stock outflow + folio lines. Replays are harmless: the row is locked, the stock
 * movements are idempotent per (count, item) and the folio is touched once (`posted_at`).
 */
async function post(ctx: Ctx, tx: Tx, countId: string) {
  await tx.$queryRaw`SELECT id FROM minibar_counts WHERE id = ${countId}::uuid FOR UPDATE`;
  const c = await tx.minibarCount.findFirstOrThrow({
    where: { id: countId },
    include: { room: { select: { propertyId: true, number: true } } },
  });
  if (c.postedAt) return { replay: true as const, billed: num(c.totalAmount) };
  const lines = (c.lines as unknown as CountLine[]).filter((l) => l.consumed > 0);
  if (c.warehouseId && lines.length)
    await applyMany(
      ctx,
      tx,
      lines.map((l) => ({
        itemId: l.itemId,
        warehouseId: c.warehouseId!,
        type: 'CONSUMPTION' as const,
        qtyMilli: -BigInt(l.consumed) * 1000n,
        sourceType: SRC.minibar,
        sourceId: c.id,
        reason: `Minibar chambre ${c.room.number}`,
      })),
    );
  let folioId = c.folioId;
  let total = 0n;
  if (c.stayId && lines.length) {
    const stay = await activeStay(tx, { stayId: c.stayId });
    if (!stay) throw conflict('The guest has left', { reason: 'NO_ACTIVE_STAY' });
    const folio0 = await ensureRoomFolio(ctx, tx, stay.reservationRoomId);
    const folio = await lockFolio(tx, folio0.id);
    assertOpen(folio);
    const prop = await loadProperty(tx, folio.propertyId);
    for (const l of lines) {
      const spec = l.taxId ? (await taxSpecs(tx, { id: l.taxId })).specs : [];
      await insertCharge(ctx, tx, folio, {
        type: 'MINIBAR',
        label: `Minibar — ${l.name}`.slice(0, 250),
        departmentCode: MINIBAR_DEPARTMENT,
        qtyMilli: BigInt(l.consumed) * 1000n,
        gross: BigInt(l.amount),
        taxes: spec,
        sourceType: SRC.minibar,
        sourceId: c.id,
        businessDate: prop.businessDate,
      });
      total += BigInt(l.amount);
    }
    await finishPosting(ctx, tx, folio, 'line_posted', { minibarCountId: c.id });
    folioId = folio.id;
  }
  await tx.minibarCount.update({
    where: { id: c.id },
    data: { postedAt: new Date(), folioId, totalAmount: total },
  });
  return { replay: false as const, billed: num(total), folioId };
}

/** Records a count from the mobile view and posts it (stock + folio) in one transaction. */
export async function recordCount(ctx: Ctx, i: Body<typeof minibarCountBody>) {
  const room = must(
    await ctx.db.room.findFirst({ where: { id: i.roomId, deletedAt: null } }),
    'Room',
  );
  assertPropertyAccess(ctx, room.propertyId);
  const templates = await ctx.db.minibarTemplate.findMany({
    where: { propertyId: room.propertyId, roomTypeId: { in: [room.roomTypeId] } },
  });
  const template =
    templates[0] ??
    (await ctx.db.minibarTemplate.findFirst({
      where: { propertyId: room.propertyId, roomTypeId: null },
    }));
  if (!template) throw conflict('No minibar composition for this room', { reason: 'NO_TEMPLATE' });
  const store = await ctx.db.warehouse.findFirst({
    where: { propertyId: room.propertyId, kind: 'MINIBAR', isActive: true, deletedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  if (!store) throw conflict('No minibar store is configured', { reason: 'NO_MINIBAR_STORE' });
  const std = new Map(itemsOf(template).map((t) => [t.itemId, t]));
  const seen = new Set<string>();
  const names = new Map(
    (
      await ctx.db.inventoryItem.findMany({
        where: { id: { in: [...std.keys()] } },
        select: { id: true, name: true, salePrice: true },
      })
    ).map((r) => [r.id, r]),
  );
  const lines: CountLine[] = [];
  for (const l of i.lines) {
    const t = std.get(l.itemId);
    if (!t) throw invalid('lines', 'Item not in the composition', 'not_in_template');
    if (seen.has(l.itemId)) throw invalid('lines', 'An item appears twice', 'duplicate');
    seen.add(l.itemId);
    if (l.remaining > t.qty)
      throw invalid('lines', 'More left than the standard quantity', 'over_standard');
    const consumed = t.qty - l.remaining;
    const item = names.get(l.itemId);
    const price = t.price ?? (item?.salePrice === null || !item ? 0 : num(item.salePrice));
    lines.push({
      itemId: l.itemId,
      name: item?.name ?? '?',
      standard: t.qty,
      remaining: l.remaining,
      consumed,
      unitPrice: price,
      taxId: t.taxId ?? null,
      amount: price * consumed,
    });
  }
  const stay = await activeStay(ctx.db, { roomId: room.id });
  const out = await ctx.db.$transaction(async (tx) => {
    const created = await tx.minibarCount.create({
      data: {
        tenantId: ctx.tenantId,
        roomId: room.id,
        stayId: stay?.stayId ?? null,
        templateId: template.id,
        warehouseId: store.id,
        currency: (await loadProperty(tx, room.propertyId)).currency,
        lines: lines as unknown as Prisma.InputJsonValue,
        createdBy: ctx.actorId,
      },
    });
    const posted = await post(ctx, tx, created.id);
    return { id: created.id, posted };
  }, TX_OPTS);
  await ctx.audit({
    action: 'inventory.minibar_count',
    entity: 'minibar_count',
    entityId: out.id,
    after: {
      roomId: room.id,
      billed: out.posted.billed,
      consumed: lines.reduce((s, l) => s + l.consumed, 0),
    },
  });
  const c = await loadCount(ctx, out.id);
  return toCount(c);
}

/** Idempotent (re)posting of a count: returns the current state when it was already posted. */
export async function postCount(ctx: Ctx, id: string) {
  await loadCount(ctx, id);
  const r = await ctx.db.$transaction((tx) => post(ctx, tx, id), TX_OPTS);
  const c = await loadCount(ctx, id);
  if (!r.replay)
    await ctx.audit({
      action: 'inventory.minibar_post',
      entity: 'minibar_count',
      entityId: id,
      after: { billed: r.billed },
    });
  return { ...toCount(c), replay: r.replay };
}
