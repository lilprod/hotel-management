import type { Prisma } from '@hm/database';
import { allergyConflicts, ALLERGEN_LABELS, type Allergen } from '@hm/shared';
import type { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { alertsOf, asTx, loadAlerts } from '../guests/alerts.js';
import { computeTaxes, type FolioTaxSpec } from '../folio/tax-math.js';
import { taxSpecs } from '../folio/service.js';
import {
  assertPropertyAccess,
  conflict,
  invalid,
  must,
  num,
  parseDay,
  toPage,
  pageArgs,
} from '../property/common.js';
import { formatSequence, nextSequence, sequenceScope } from '../sequences/service.js';
import {
  allows,
  businessDateOf,
  departmentOf,
  i18nName,
  iso,
  loadOutlet,
  ORDER_NUMBER_PATTERN,
  outletInclude,
  outletRef,
  requirePermission,
  TX_OPTS,
  type Ctx,
  type OutletRow,
  type Tx,
} from './common.js';
import { publishRestaurantEvent, RESTAURANT_EVENTS } from './events.js';
import { stockAvailability } from './menu.js';
import { stockOnVoided } from './stock-hook.js';
import type {
  addItemsBody,
  createOrderBody,
  listOrdersQuery,
  splitBody,
  transferBody,
  updateItemLineBody,
  updateOrderBody,
  voidBody,
} from './schemas.js';

export const OPEN_STATUSES = ['OPEN', 'SENT', 'SERVED'] as const;
export const CLOSED_STATUSES = ['PAID', 'CHARGED_TO_ROOM', 'VOID'] as const;
const isOpen = (s: string) => (OPEN_STATUSES as readonly string[]).includes(s);

// ───────────────────────────── loading ─────────────────────────────

export const orderInclude = {
  outlet: { include: outletInclude },
  table: { select: { id: true, number: true, zone: true } },
  room: { select: { id: true, number: true } },
  waiter: { select: { id: true, name: true } },
  guest: { select: { id: true, firstName: true, lastName: true } },
  orderItems: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  adjustments: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.OrderInclude;
export type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;
export type ItemRow = OrderRow['orderItems'][number];

export async function loadOrder(ctx: Ctx, id: string): Promise<OrderRow> {
  const o = must(await ctx.db.order.findFirst({ where: { id }, include: orderInclude }), 'Order');
  assertPropertyAccess(ctx, o.propertyId);
  return o;
}

/** An order whose lines can still change: open, and not yet being settled. */
export function assertEditable(o: Pick<OrderRow, 'status' | 'folioId'>) {
  if (!isOpen(o.status))
    throw conflict('The order is closed', { reason: 'ORDER_CLOSED', status: o.status });
  if (o.folioId) throw conflict('The order is being settled', { reason: 'ORDER_BEING_SETTLED' });
}

export async function lockOrder(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`;
  return must(await tx.order.findFirst({ where: { id }, include: orderInclude }), 'Order');
}

// ───────────────────────────── pricing ─────────────────────────────

export interface ItemMoney {
  /** Quantity × unit price, before any discount. */
  full: bigint;
  /** What is charged (full − discount; 0 for an offered item). */
  gross: bigint;
  net: bigint;
  tax: bigint;
  total: bigint;
}

const ZERO: ItemMoney = { full: 0n, gross: 0n, net: 0n, tax: 0n, total: 0n };

export const fullOf = (i: Pick<ItemRow, 'qty' | 'unitPrice'>) => BigInt(i.qty) * i.unitPrice;

export function moneyOf(
  i: Pick<ItemRow, 'qty' | 'unitPrice' | 'discountAmount' | 'status' | 'taxId'>,
  specs: ReadonlyMap<string, FolioTaxSpec>,
): ItemMoney {
  if (i.status === 'VOID') return ZERO;
  const full = fullOf(i);
  const gross = full - i.discountAmount;
  if (gross <= 0n) return { ...ZERO, full };
  const spec = i.taxId ? specs.get(i.taxId) : undefined;
  const c = computeTaxes(gross, spec ? [spec] : []);
  return {
    full,
    gross,
    net: c.net,
    tax: c.taxes.reduce((s, t) => s + t.amount, 0n),
    total: c.total,
  };
}

export async function specsOf(
  tx: unknown,
  items: readonly Pick<ItemRow, 'taxId'>[],
): Promise<Map<string, FolioTaxSpec>> {
  const ids = [...new Set(items.flatMap((i) => (i.taxId ? [i.taxId] : [])))];
  if (!ids.length) return new Map();
  const { specs } = await taxSpecs(tx as Pick<Tx, 'tax'>, { id: { in: ids } });
  return new Map(specs.map((s) => [s.id, s]));
}

/** Rewrites the totals of an order from its live lines. */
export async function recalc(tx: Tx, orderId: string) {
  const items = await tx.orderItem.findMany({ where: { orderId } });
  const specs = await specsOf(tx, items);
  let subtotal = 0n;
  let taxTotal = 0n;
  let total = 0n;
  let discount = 0n;
  for (const i of items) {
    if (i.status === 'VOID') continue;
    const m = moneyOf(i, specs);
    subtotal += m.net;
    taxTotal += m.tax;
    total += m.total;
    discount += i.discountAmount;
  }
  return tx.order.update({
    where: { id: orderId },
    data: { subtotal, taxTotal, total, discountTotal: discount },
  });
}

/** Order status derived from its lines. */
export function statusFromItems(
  items: readonly Pick<ItemRow, 'status'>[],
): 'OPEN' | 'SENT' | 'SERVED' {
  const live = items.filter((i) => i.status !== 'VOID');
  if (!live.length) return 'OPEN';
  if (live.every((i) => i.status === 'SERVED')) return 'SERVED';
  if (live.some((i) => i.status !== 'PENDING')) return 'SENT';
  return 'OPEN';
}

export async function syncStatus(tx: Tx, orderId: string) {
  const items = await tx.orderItem.findMany({ where: { orderId }, select: { status: true } });
  const o = await tx.order.findFirst({ where: { id: orderId }, select: { status: true } });
  if (!o || !isOpen(o.status)) return;
  const status = statusFromItems(items);
  if (status !== o.status) await tx.order.update({ where: { id: orderId }, data: { status } });
}

// ───────────────────────────── DTOs ─────────────────────────────

export interface GuestAlertView {
  allergies: string[];
  vip: boolean;
  blacklisted: boolean;
}

type AllergyAlert = { allergen: Allergen; allergy: string };

export function toItemDto(i: ItemRow, specs: ReadonlyMap<string, FolioTaxSpec>) {
  const m = moneyOf(i, specs);
  return {
    id: i.id,
    menuItemId: i.menuItemId,
    label: i.label,
    qty: i.qty,
    unitPrice: num(i.unitPrice),
    lineTotal: num(fullOf(i)),
    discountAmount: num(i.discountAmount),
    discountReason: i.discountReason,
    isComplimentary: i.isComplimentary,
    compReason: i.compReason,
    charged: num(m.gross),
    status: i.status,
    station: i.station,
    departmentCode: i.departmentCode,
    modifiers: (i.modifiers as unknown[] | null) ?? [],
    note: i.note,
    allergyAlerts: (i.allergyAlerts as AllergyAlert[] | null) ?? [],
    voidReason: i.voidReason,
    sentAt: iso(i.sentAt),
    preparingAt: iso(i.preparingAt),
    readyAt: iso(i.readyAt),
    servedAt: iso(i.servedAt),
  };
}

export async function toOrderDto(ctx: Ctx, o: OrderRow) {
  const specs = await specsOf(ctx.db, o.orderItems);
  const alerts = o.guestId
    ? alertsOf((await loadAlerts(asTx(ctx.db), [o.guestId])).get(o.guestId))
    : null;
  return {
    id: o.id,
    number: o.number,
    propertyId: o.propertyId,
    outletId: o.outletId,
    outletName: o.outlet.name,
    outletType: o.outlet.type,
    type: o.type,
    status: o.status,
    tableId: o.tableId,
    tableNumber: o.table?.number ?? null,
    roomId: o.roomId,
    roomNumber: o.room?.number ?? null,
    stayId: o.stayId,
    folioId: o.folioId,
    guestId: o.guestId,
    guestName: o.guest ? `${o.guest.firstName} ${o.guest.lastName}` : null,
    guestAlerts: alerts as GuestAlertView | null,
    waiterId: o.waiterId,
    waiterName: o.waiter?.name ?? null,
    parentOrderId: o.parentOrderId,
    covers: o.covers,
    notes: o.notes,
    currency: o.currency,
    subtotal: num(o.subtotal),
    taxTotal: num(o.taxTotal),
    total: num(o.total),
    discountTotal: num(o.discountTotal),
    businessDate: o.businessDate ? o.businessDate.toISOString().slice(0, 10) : null,
    billRequestedAt: iso(o.billRequestedAt),
    closedAt: iso(o.closedAt),
    voidReason: o.voidReason,
    voidedAt: iso(o.voidedAt),
    createdAt: o.createdAt.toISOString(),
    items: o.orderItems.map((i) => toItemDto(i, specs)),
    adjustments: o.adjustments.map((a) => ({
      id: a.id,
      orderItemId: a.orderItemId,
      kind: a.kind,
      amount: num(a.amount),
      percent: a.percent,
      reason: a.reason,
      createdAt: a.createdAt.toISOString(),
      createdBy: a.createdBy,
    })),
  };
}
export type OrderDto = Awaited<ReturnType<typeof toOrderDto>>;

export async function getOrder(ctx: Ctx, id: string): Promise<OrderDto> {
  return toOrderDto(ctx, await loadOrder(ctx, id));
}

export async function orderEvent(
  tx: Tx,
  o: { outlet: OutletRow },
  action: string,
  order: { id: string; number: string; status: string; tableId: string | null },
) {
  await publishRestaurantEvent(tx, RESTAURANT_EVENTS.orderUpdated, outletRef(o.outlet), {
    orderId: order.id,
    number: order.number,
    status: order.status,
    tableId: order.tableId,
    action,
  });
}

// ───────────────────────────── stays ─────────────────────────────

export interface StayInfo {
  stayId: string;
  reservationRoomId: string;
  roomId: string | null;
  roomNumber: string | null;
  propertyId: string;
  guestIds: string[];
  primaryGuestId: string | null;
}

/** In-house stay (checked in, not checked out) of a room or by id. */
export async function activeStay(
  db: Tx | Ctx['db'],
  where: { roomId: string } | { stayId: string },
): Promise<StayInfo | null> {
  const d = db as Tx;
  const stay = await d.stay.findFirst({
    where: {
      checkedOutAt: null,
      ...('stayId' in where ? { id: where.stayId } : {}),
      reservationRoom: {
        status: 'CHECKED_IN',
        ...('roomId' in where ? { roomId: where.roomId } : {}),
      },
    },
    include: {
      reservationRoom: {
        select: {
          id: true,
          roomId: true,
          room: { select: { number: true } },
          reservationGuests: {
            select: { guestId: true, isPrimary: true },
            orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
          },
        },
      },
    },
  });
  if (!stay) return null;
  const guests = stay.reservationRoom.reservationGuests;
  return {
    stayId: stay.id,
    reservationRoomId: stay.reservationRoom.id,
    roomId: stay.reservationRoom.roomId,
    roomNumber: stay.reservationRoom.room?.number ?? null,
    propertyId: stay.propertyId,
    guestIds: guests.map((g) => g.guestId),
    primaryGuestId: guests[0]?.guestId ?? null,
  };
}

// ───────────────────────────── create / read / update ─────────────────────────────

export async function createOrder(ctx: Ctx, input: z.infer<typeof createOrderBody>) {
  const outlet = await loadOutlet(ctx, input.outletId, { active: true });
  let tableId: string | null = null;
  if (input.tableId) {
    if (input.type !== 'DINE_IN') throw invalid('tableId', 'A table applies to a dine-in order');
    const t = must(
      await ctx.db.diningTable.findFirst({
        where: { id: input.tableId, outletId: outlet.id, isActive: true },
      }),
      'Table',
    );
    if (t.status === 'OUT_OF_SERVICE')
      throw conflict('The table is out of service', { reason: 'TABLE_OUT_OF_SERVICE' });
    const open = await ctx.db.order.findFirst({
      where: { tableId: t.id, status: { in: [...OPEN_STATUSES] } },
      select: { id: true, number: true },
    });
    if (open)
      throw conflict('The table already has an open order', {
        reason: 'TABLE_HAS_OPEN_ORDER',
        orderId: open.id,
        number: open.number,
      });
    tableId = t.id;
  }
  let stay: StayInfo | null = null;
  let roomId: string | null = null;
  let guestId = input.guestId ?? null;
  if (input.type === 'ROOM') {
    if (!input.roomId) throw invalid('roomId', 'A room-service order needs a room');
    const room = must(
      await ctx.db.room.findFirst({
        where: { id: input.roomId, propertyId: outlet.propertyId, deletedAt: null },
      }),
      'Room',
    );
    stay = await activeStay(ctx.db, { roomId: room.id });
    if (!stay)
      throw conflict('No guest is in house in this room', {
        reason: 'NO_ACTIVE_STAY',
        roomId: room.id,
      });
    roomId = room.id;
    if (guestId && !stay.guestIds.includes(guestId))
      throw conflict('This guest is not staying in this room', { reason: 'GUEST_NOT_IN_STAY' });
    guestId ??= stay.primaryGuestId;
  } else if (input.roomId) {
    throw invalid('roomId', 'A room applies to a room-service order');
  }
  if (guestId)
    must(await ctx.db.guest.findFirst({ where: { id: guestId, deletedAt: null } }), 'Guest');

  const businessDate = await businessDateOf(ctx.db, outlet.propertyId);
  const year = Number(businessDate.slice(0, 4));
  const order = await ctx.db.$transaction(async (tx) => {
    const seq = await nextSequence(
      tx,
      sequenceScope(ctx.tenantId, outlet.propertyId),
      'pos_order',
      { year },
    );
    const created = await tx.order.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: outlet.propertyId,
        outletId: outlet.id,
        number: formatSequence(ORDER_NUMBER_PATTERN, seq, year),
        type: input.type,
        tableId,
        roomId,
        stayId: stay?.stayId ?? null,
        guestId,
        // Portal (guest) orders have no staff actor: '' → NULL.
        waiterId: ctx.userId || null,
        covers: input.covers ?? null,
        notes: input.notes ?? null,
        currency: (await tx.property.findFirstOrThrow({ where: { id: outlet.propertyId } }))
          .currency,
        createdBy: ctx.userId || null,
      },
      include: orderInclude,
    });
    if (tableId)
      await tx.diningTable.update({ where: { id: tableId }, data: { status: 'OCCUPIED' } });
    await orderEvent(tx, created, 'created', created);
    return created;
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.order.create',
    entity: 'order',
    entityId: order.id,
    after: { number: order.number, type: order.type, tableId, roomId },
  });
  return toOrderDto(ctx, order);
}

export async function listOrders(ctx: Ctx, q: z.infer<typeof listOrdersQuery>) {
  const rows = await ctx.db.order.findMany({
    where: {
      ...(q.outletId ? { outletId: q.outletId } : {}),
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.active === 'true' ? { status: { in: [...OPEN_STATUSES] } } : {}),
      ...(q.active === 'false' ? { status: { in: [...CLOSED_STATUSES] } } : {}),
      ...(q.tableId ? { tableId: q.tableId } : {}),
      ...(q.roomId ? { roomId: q.roomId } : {}),
      ...(q.businessDate ? { businessDate: parseDay(q.businessDate) } : {}),
      ...(q.mine === 'true' ? { waiterId: ctx.userId } : {}),
    },
    include: {
      outlet: { select: { name: true } },
      table: { select: { number: true } },
      room: { select: { number: true } },
      waiter: { select: { name: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...pageArgs(q),
  });
  const page = toPage(rows, q.limit);
  return {
    items: page.items.map((o) => ({
      id: o.id,
      number: o.number,
      outletId: o.outletId,
      outletName: o.outlet.name,
      type: o.type,
      status: o.status,
      tableNumber: o.table?.number ?? null,
      roomNumber: o.room?.number ?? null,
      waiterName: o.waiter?.name ?? null,
      covers: o.covers,
      total: num(o.total),
      businessDate: o.businessDate ? o.businessDate.toISOString().slice(0, 10) : null,
      createdAt: o.createdAt.toISOString(),
    })),
    nextCursor: page.nextCursor,
  };
}

export async function updateOrder(ctx: Ctx, id: string, input: z.infer<typeof updateOrderBody>) {
  const o = await loadOrder(ctx, id);
  if (!isOpen(o.status)) throw conflict('The order is closed', { reason: 'ORDER_CLOSED' });
  if (input.guestId) {
    must(await ctx.db.guest.findFirst({ where: { id: input.guestId, deletedAt: null } }), 'Guest');
    if (o.stayId) {
      const stay = await activeStay(ctx.db, { stayId: o.stayId });
      if (stay && !stay.guestIds.includes(input.guestId))
        throw conflict('This guest is not staying in this room', { reason: 'GUEST_NOT_IN_STAY' });
    }
  }
  if (input.waiterId) must(await ctx.db.user.findFirst({ where: { id: input.waiterId } }), 'User');
  const u = await ctx.db.order.update({
    where: { id },
    data: {
      ...(input.covers !== undefined ? { covers: input.covers } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.guestId !== undefined ? { guestId: input.guestId } : {}),
      ...(input.waiterId !== undefined ? { waiterId: input.waiterId } : {}),
    },
    include: orderInclude,
  });
  await ctx.audit({
    action: 'restaurant.order.update',
    entity: 'order',
    entityId: id,
    after: input,
  });
  return toOrderDto(ctx, u);
}

// ───────────────────────────── lines ─────────────────────────────

/** Allergies of the guest an order is linked to (empty when none). */
export async function guestAllergies(ctx: Ctx, guestId: string | null): Promise<string[]> {
  if (!guestId) return [];
  return (await loadAlerts(asTx(ctx.db), [guestId])).get(guestId)?.allergies ?? [];
}

type ModifierPick = { group: string; code: string };
interface Group {
  code: string;
  name: string;
  required: boolean;
  multiple: boolean;
  options: { code: string; name: string; priceDelta: number }[];
}

function resolveModifiers(groups: Group[], picks: ModifierPick[], itemId: string) {
  const chosen: { group: string; code: string; name: string; priceDelta: number }[] = [];
  for (const p of picks) {
    const g = groups.find((x) => x.code === p.group);
    const opt = g?.options.find((x) => x.code === p.code);
    if (!g || !opt)
      throw invalid('modifiers', `Unknown option ${p.group}/${p.code}`, 'UNKNOWN_OPTION');
    if (chosen.some((c) => c.group === p.group && c.code === p.code)) continue;
    chosen.push({ group: g.code, code: opt.code, name: opt.name, priceDelta: opt.priceDelta });
  }
  for (const g of groups) {
    const n = chosen.filter((c) => c.group === g.code).length;
    if (g.required && n === 0)
      throw invalid('modifiers', `Option required: ${g.name} (${itemId})`, 'OPTION_REQUIRED');
    if (!g.multiple && n > 1)
      throw invalid('modifiers', `One option only: ${g.name}`, 'OPTION_SINGLE');
  }
  return chosen;
}

export async function addItems(ctx: Ctx, id: string, input: z.infer<typeof addItemsBody>) {
  const o = await loadOrder(ctx, id);
  assertEditable(o);
  const menuIds = [...new Set(input.items.map((i) => i.menuItemId))];
  const menu = await ctx.db.menuItem.findMany({
    where: { id: { in: menuIds }, outletId: o.outletId, deletedAt: null },
  });
  if (menu.length !== menuIds.length) throw invalid('items', 'Unknown menu item for this outlet');
  const byId = new Map(menu.map((m) => [m.id, m]));
  const stock = await stockAvailability(ctx, o.outlet, menu);
  for (const m of menu) {
    if (!m.isAvailable)
      throw conflict(`${i18nName(m.nameI18n)} is sold out`, {
        reason: 'ITEM_UNAVAILABLE',
        menuItemId: m.id,
      });
    if (stock.get(m.id) === false)
      throw conflict(`${i18nName(m.nameI18n)} is out of stock`, {
        reason: 'ITEM_OUT_OF_STOCK',
        menuItemId: m.id,
      });
  }
  const businessDate = await businessDateOf(ctx.db, o.propertyId);
  const specials = await ctx.db.dailySpecial.findMany({
    where: {
      outletId: o.outletId,
      menuItemId: { in: menuIds },
      fromDate: { lte: parseDay(businessDate) },
      toDate: { gte: parseDay(businessDate) },
    },
    orderBy: { createdAt: 'desc' },
  });
  const special = new Map<string, bigint>();
  for (const s of specials)
    if (!special.has(s.menuItemId)) special.set(s.menuItemId, s.specialPrice);

  // EX-44: the allergies of the linked guest against the allergens of each item.
  const allergies = await guestAllergies(ctx, o.guestId);
  const conflicts = input.items.flatMap((line) => {
    const m = byId.get(line.menuItemId)!;
    return allergyConflicts(allergies, m.allergens).map((c) => ({
      menuItemId: m.id,
      name: i18nName(m.nameI18n),
      allergen: c.allergen,
      allergenLabel: ALLERGEN_LABELS[c.allergen].fr,
      allergy: c.allergy,
    }));
  });
  if (conflicts.length && !input.acknowledgeAllergies)
    throw new AppError('CONFLICT', undefined, {
      detail: 'The guest declared an allergy that conflicts with an item',
      meta: { reason: 'ALLERGY_CONFLICT', conflicts },
    });

  await ctx.db.$transaction(async (tx) => {
    const locked = await lockOrder(tx, id);
    assertEditable(locked);
    for (const line of input.items) {
      const m = byId.get(line.menuItemId)!;
      const mods = resolveModifiers(
        (m.modifierGroups as unknown as Group[]) ?? [],
        line.modifiers,
        m.id,
      );
      const unit =
        (special.get(m.id) ?? m.price) + BigInt(mods.reduce((s, x) => s + x.priceDelta, 0));
      if (unit < 0n) throw invalid('modifiers', 'Negative price');
      const alerts = allergyConflicts(allergies, m.allergens);
      await tx.orderItem.create({
        data: {
          tenantId: ctx.tenantId,
          orderId: id,
          menuItemId: m.id,
          label: i18nName(m.nameI18n),
          qty: line.qty,
          currency: o.currency,
          unitPrice: unit,
          modifiers: mods,
          note: line.note ?? null,
          taxId: m.taxId,
          departmentCode: departmentOf(m.departmentCode, o.outlet),
          station: m.station,
          ...(alerts.length ? { allergyAlerts: alerts as unknown as Prisma.InputJsonValue } : {}),
        },
      });
    }
    await recalc(tx, id);
    await syncStatus(tx, id);
    const fresh = await tx.order.findFirstOrThrow({ where: { id }, include: orderInclude });
    await orderEvent(tx, fresh, 'items_added', fresh);
  }, TX_OPTS);
  if (conflicts.length)
    await ctx.audit({
      action: 'restaurant.order.allergy_override',
      entity: 'order',
      entityId: id,
      after: { conflicts },
    });
  await ctx.audit({
    action: 'restaurant.order.items_add',
    entity: 'order',
    entityId: id,
    after: { items: input.items.length },
  });
  return getOrder(ctx, id);
}

async function loadLine(ctx: Ctx, orderId: string, itemId: string) {
  const o = await loadOrder(ctx, orderId);
  const i = must(
    o.orderItems.find((x) => x.id === itemId),
    'Order item',
  );
  return { o, i };
}

export async function updateLine(
  ctx: Ctx,
  orderId: string,
  itemId: string,
  input: z.infer<typeof updateItemLineBody>,
) {
  const { o, i } = await loadLine(ctx, orderId, itemId);
  assertEditable(o);
  if (i.status !== 'PENDING')
    throw conflict('Only an item not yet sent to the kitchen can be edited', {
      reason: 'ITEM_SENT',
    });
  if (i.discountAmount > 0n && input.qty !== undefined && input.qty !== i.qty)
    throw conflict('Remove the discount before changing the quantity', {
      reason: 'ITEM_DISCOUNTED',
    });
  await ctx.db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    await tx.orderItem.update({
      where: { id: itemId },
      data: {
        ...(input.qty !== undefined ? { qty: input.qty } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      },
    });
    await recalc(tx, orderId);
  }, TX_OPTS);
  return getOrder(ctx, orderId);
}

/**
 * Cancels a line (OP-54): an item not yet sent needs a reason; a sent one also needs `pos.void`
 * and leaves a trail in the order adjustments.
 */
export async function voidLine(
  ctx: Ctx,
  orderId: string,
  itemId: string,
  input: z.infer<typeof voidBody>,
) {
  const { o, i } = await loadLine(ctx, orderId, itemId);
  assertEditable(o);
  if (i.status === 'VOID') return toOrderDto(ctx, o);
  const sent = i.status !== 'PENDING';
  if (sent) requirePermission(ctx, 'pos.void', 'Cancelling a sent item needs pos.void');
  const businessDate = await businessDateOf(ctx.db, o.propertyId);
  const specs = await specsOf(ctx.db, [i]);
  const value = moneyOf(i, specs).gross;
  await ctx.db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    await tx.orderItem.update({
      where: { id: itemId },
      data: {
        status: 'VOID',
        voidReason: input.reason,
        voidedAt: new Date(),
        voidedBy: ctx.userId,
      },
    });
    await tx.orderAdjustment.create({
      data: {
        tenantId: ctx.tenantId,
        orderId,
        orderItemId: itemId,
        kind: 'VOID_ITEM',
        amount: value,
        reason: input.reason,
        businessDate: parseDay(businessDate),
        createdBy: ctx.userId,
      },
    });
    await recalc(tx, orderId);
    await syncStatus(tx, orderId);
    // Stock (L12): a sent line had consumed its recipe; the counter-entry puts it back.
    if (sent)
      await stockOnVoided(
        ctx,
        tx,
        { id: o.id, number: o.number, propertyId: o.propertyId, outlet: o.outlet },
        [itemId],
        input.reason,
      );
    if (sent)
      await publishRestaurantEvent(tx, RESTAURANT_EVENTS.itemStatus, outletRef(o.outlet), {
        orderId,
        itemId,
        status: 'VOID',
        station: i.station,
      });
    const fresh = await tx.order.findFirstOrThrow({
      where: { id: orderId },
      include: orderInclude,
    });
    await orderEvent(tx, fresh, 'item_voided', fresh);
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.order.item_void',
    entity: 'order_item',
    entityId: itemId,
    before: { status: i.status, label: i.label, qty: i.qty, amount: num(value) },
    after: { reason: input.reason, sent },
  });
  return getOrder(ctx, orderId);
}

// ───────────────────────────── bill, transfer, split ─────────────────────────────

export async function requestBill(ctx: Ctx, id: string) {
  const o = await loadOrder(ctx, id);
  if (!isOpen(o.status)) throw conflict('The order is closed', { reason: 'ORDER_CLOSED' });
  if (!o.billRequestedAt) {
    await ctx.db.$transaction(async (tx) => {
      await tx.order.update({ where: { id }, data: { billRequestedAt: new Date() } });
      await orderEvent(tx, o, 'bill_requested', o);
    }, TX_OPTS);
  }
  return getOrder(ctx, id);
}

async function freeTableIfIdle(tx: Tx, tableId: string | null) {
  if (!tableId) return;
  const open = await tx.order.count({ where: { tableId, status: { in: [...OPEN_STATUSES] } } });
  if (!open)
    await tx.diningTable.updateMany({
      where: { id: tableId, status: 'OCCUPIED' },
      data: { status: 'AVAILABLE' },
    });
}
export { freeTableIfIdle };

/** Moves an order (and its split children) to another free table of the same outlet. */
export async function transferOrder(ctx: Ctx, id: string, input: z.infer<typeof transferBody>) {
  const o = await loadOrder(ctx, id);
  if (!isOpen(o.status)) throw conflict('The order is closed', { reason: 'ORDER_CLOSED' });
  if (o.type !== 'DINE_IN')
    throw conflict('Only a dine-in order has a table', { reason: 'NOT_DINE_IN' });
  if (o.tableId === input.tableId) return toOrderDto(ctx, o);
  const target = must(
    await ctx.db.diningTable.findFirst({
      where: { id: input.tableId, outletId: o.outletId, isActive: true },
    }),
    'Table',
  );
  if (target.status === 'OUT_OF_SERVICE')
    throw conflict('The table is out of service', { reason: 'TABLE_OUT_OF_SERVICE' });
  const busy = await ctx.db.order.findFirst({
    where: { tableId: target.id, status: { in: [...OPEN_STATUSES] } },
    select: { id: true },
  });
  if (busy)
    throw conflict('The table already has an open order', {
      reason: 'TABLE_HAS_OPEN_ORDER',
      orderId: busy.id,
    });
  const from = o.tableId;
  await ctx.db.$transaction(async (tx) => {
    await lockOrder(tx, id);
    await tx.order.updateMany({
      where: { tableId: from, status: { in: [...OPEN_STATUSES] } },
      data: { tableId: target.id },
    });
    await tx.diningTable.update({ where: { id: target.id }, data: { status: 'OCCUPIED' } });
    await freeTableIfIdle(tx, from);
    await publishRestaurantEvent(tx, RESTAURANT_EVENTS.floorChanged, outletRef(o.outlet), {
      action: 'transfer',
      fromTableId: from,
      tableId: target.id,
    });
    const fresh = await tx.order.findFirstOrThrow({ where: { id }, include: orderInclude });
    await orderEvent(tx, fresh, 'transferred', fresh);
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.order.transfer',
    entity: 'order',
    entityId: id,
    before: { tableId: from },
    after: { tableId: target.id },
  });
  return getOrder(ctx, id);
}

/**
 * Splits the bill: the chosen quantities move to a new order on the same table, settled apart.
 * A line split in two keeps its status and its share of any discount.
 */
export async function splitOrder(ctx: Ctx, id: string, input: z.infer<typeof splitBody>) {
  const o = await loadOrder(ctx, id);
  assertEditable(o);
  const ids = input.lines.map((l) => l.itemId);
  if (new Set(ids).size !== ids.length) throw invalid('lines', 'Duplicate line');
  const picks = input.lines.map((l) => {
    const i = must(
      o.orderItems.find((x) => x.id === l.itemId),
      'Order item',
    );
    if (i.status === 'VOID')
      throw conflict('A cancelled line cannot move', { reason: 'ITEM_VOID' });
    if (l.qty > i.qty) throw invalid('lines', 'Quantity above the line quantity');
    return { i, qty: l.qty };
  });
  const remaining = o.orderItems.reduce((n, i) => {
    if (i.status === 'VOID') return n;
    const p = picks.find((x) => x.i.id === i.id);
    return n + i.qty - (p?.qty ?? 0);
  }, 0);
  if (remaining <= 0)
    throw conflict('Leave at least one item on the original order', { reason: 'NOTHING_LEFT' });

  const businessDate = await businessDateOf(ctx.db, o.propertyId);
  const year = Number(businessDate.slice(0, 4));
  const childId = await ctx.db.$transaction(async (tx) => {
    await lockOrder(tx, id);
    const seq = await nextSequence(tx, sequenceScope(ctx.tenantId, o.propertyId), 'pos_order', {
      year,
    });
    const child = await tx.order.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: o.propertyId,
        outletId: o.outletId,
        number: formatSequence(ORDER_NUMBER_PATTERN, seq, year),
        type: o.type,
        tableId: o.tableId,
        roomId: o.roomId,
        stayId: o.stayId,
        guestId: o.guestId,
        waiterId: o.waiterId,
        parentOrderId: o.id,
        currency: o.currency,
        notes: o.notes,
        createdBy: ctx.userId,
        status: 'OPEN',
      },
    });
    for (const { i, qty } of picks) {
      if (qty === i.qty) {
        await tx.orderItem.update({ where: { id: i.id }, data: { orderId: child.id } });
        continue;
      }
      const movedDiscount = (i.discountAmount * BigInt(qty)) / BigInt(i.qty);
      await tx.orderItem.update({
        where: { id: i.id },
        data: { qty: i.qty - qty, discountAmount: i.discountAmount - movedDiscount },
      });
      await tx.orderItem.create({
        data: {
          tenantId: ctx.tenantId,
          orderId: child.id,
          menuItemId: i.menuItemId,
          productId: i.productId,
          label: i.label,
          qty,
          currency: i.currency,
          unitPrice: i.unitPrice,
          modifiers: (i.modifiers ?? undefined) as Prisma.InputJsonValue | undefined,
          status: i.status,
          taxId: i.taxId,
          departmentCode: i.departmentCode,
          station: i.station,
          note: i.note,
          discountAmount: movedDiscount,
          discountReason: i.discountReason,
          isComplimentary: i.isComplimentary,
          compReason: i.compReason,
          ...(i.allergyAlerts ? { allergyAlerts: i.allergyAlerts as Prisma.InputJsonValue } : {}),
          sentAt: i.sentAt,
          preparingAt: i.preparingAt,
          readyAt: i.readyAt,
          servedAt: i.servedAt,
        },
      });
    }
    await recalc(tx, id);
    await recalc(tx, child.id);
    await syncStatus(tx, id);
    await syncStatus(tx, child.id);
    const fresh = await tx.order.findFirstOrThrow({
      where: { id: child.id },
      include: orderInclude,
    });
    await orderEvent(tx, fresh, 'split', fresh);
    return child.id;
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.order.split',
    entity: 'order',
    entityId: id,
    after: { childId, lines: input.lines },
  });
  return { original: await getOrder(ctx, id), split: await getOrder(ctx, childId) };
}

export { allows, num };
