import { ALLERGEN_LABELS, type Allergen } from '@hm/shared';
import type { z } from 'zod';
import { conflict, must } from '../property/common.js';
import { iso, kitchenConfigOf, loadOutlet, TX_OPTS, type Ctx } from './common.js';
import { publishRestaurantEvent, RESTAURANT_EVENTS } from './events.js';
import {
  assertEditable,
  getOrder,
  loadOrder,
  lockOrder,
  OPEN_STATUSES,
  orderEvent,
  orderInclude,
  syncStatus,
  type ItemRow,
  type OrderRow,
} from './orders.js';
import { outletRef } from './common.js';
import type { itemStatusBody, kitchenQuery, sendBody } from './schemas.js';
import { stockOnSent } from './stock-hook.js';

/** Width of an 80 mm thermal ticket, in characters (font A). */
export const TICKET_WIDTH = 42;

const RANK: Record<string, number> = { SENT: 1, PREPARING: 2, READY: 3, SERVED: 4 };

type AllergyAlert = { allergen: Allergen; allergy: string };
const alertsOf = (i: ItemRow) => (i.allergyAlerts as AllergyAlert[] | null) ?? [];
const modsOf = (i: ItemRow) =>
  ((i.modifiers as { name: string }[] | null) ?? []).map((m) => m.name);

function wrap(text: string, width: number, indent = ''): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    if (line && (line + ' ' + word).length > width) {
      out.push(line);
      line = indent + word;
    } else line = line ? `${line} ${word}` : indent + word;
  }
  if (line) out.push(line);
  return out;
}

const center = (s: string) =>
  ' '.repeat(Math.max(0, Math.floor((TICKET_WIDTH - s.length) / 2))) + s;
const rule = (c = '-') => c.repeat(TICKET_WIDTH);

/** Kitchen ticket of some lines of an order, laid out for an 80 mm printer (plain text). */
export function kitchenTicket(
  o: Pick<OrderRow, 'number' | 'type' | 'covers' | 'notes'> & {
    outlet: { name: string };
    table: { number: string } | null;
    room: { number: string } | null;
    waiter: { name: string } | null;
  },
  items: readonly ItemRow[],
  station: string | null,
  at: Date,
) {
  const where =
    o.type === 'ROOM'
      ? `CHAMBRE ${o.room?.number ?? '?'}`
      : o.type === 'TAKEAWAY'
        ? 'A EMPORTER'
        : o.table
          ? `TABLE ${o.table.number}`
          : 'COMPTOIR';
  const lines: string[] = [
    center(o.outlet.name.toUpperCase()),
    center(station ? `POSTE ${station}` : 'CUISINE'),
    rule('='),
    `${o.number}   ${where}`,
    `${at.toISOString().slice(11, 16)} UTC${o.waiter ? `   ${o.waiter.name}` : ''}${o.covers ? `   ${o.covers} couv.` : ''}`,
    rule(),
  ];
  for (const i of items) {
    lines.push(...wrap(`${i.qty} x ${i.label}`, TICKET_WIDTH));
    for (const m of modsOf(i)) lines.push(...wrap(`+ ${m}`, TICKET_WIDTH, '   '));
    if (i.note) lines.push(...wrap(`> ${i.note}`, TICKET_WIDTH, '   '));
    for (const a of alertsOf(i))
      lines.push(
        ...wrap(
          `!! ALLERGIE ${ALLERGEN_LABELS[a.allergen].fr.toUpperCase()} (${a.allergy})`,
          TICKET_WIDTH,
          '   ',
        ),
      );
  }
  if (o.notes) lines.push(rule(), ...wrap(`NOTE: ${o.notes}`, TICKET_WIDTH));
  lines.push(rule('='));
  return {
    station,
    width: TICKET_WIDTH,
    lines,
    text: lines.join('\n'),
    hasAllergyAlert: items.some((i) => alertsOf(i).length > 0),
  };
}

const kitchenInclude = orderInclude;

/**
 * Sends the pending lines to the kitchen, one ticket and one screen event per station
 * (`menu_items.station`; lines without a station go to the general kitchen).
 */
export async function sendToKitchen(ctx: Ctx, id: string, input: z.infer<typeof sendBody>) {
  const o = await loadOrder(ctx, id);
  assertEditable(o);
  const pending = o.orderItems.filter(
    (i) => i.status === 'PENDING' && (!input.itemIds || input.itemIds.includes(i.id)),
  );
  if (!pending.length)
    throw conflict('Nothing to send to the kitchen', { reason: 'NOTHING_TO_SEND' });
  if (input.itemIds) {
    const known = new Set(o.orderItems.map((i) => i.id));
    for (const x of input.itemIds)
      if (!known.has(x)) throw conflict('Unknown line', { reason: 'UNKNOWN_ITEM' });
  }
  const at = new Date();
  const groups = new Map<string, ItemRow[]>();
  for (const i of pending) groups.set(i.station ?? '', [...(groups.get(i.station ?? '') ?? []), i]);
  await ctx.db.$transaction(async (tx) => {
    const locked = await lockOrder(tx, id);
    assertEditable(locked);
    await tx.orderItem.updateMany({
      where: { id: { in: pending.map((i) => i.id) }, status: 'PENDING' },
      data: { status: 'SENT', sentAt: at },
    });
    await syncStatus(tx, id);
    // Stock (L12): the recipes of the lines being prepared leave the store, in this transaction.
    await stockOnSent(
      ctx,
      tx,
      { id, number: o.number, propertyId: o.propertyId, outlet: o.outlet },
      pending.map((i) => ({ id: i.id, menuItemId: i.menuItemId, qty: i.qty })),
    );
    for (const [station, items] of groups) {
      await publishRestaurantEvent(tx, RESTAURANT_EVENTS.kitchenTicket, outletRef(o.outlet), {
        orderId: id,
        number: o.number,
        type: o.type,
        tableNumber: o.table?.number ?? null,
        roomNumber: o.room?.number ?? null,
        station: station || null,
        sentAt: at.toISOString(),
        hasAllergyAlert: items.some((i) => alertsOf(i).length > 0),
        items: items.map((i) => ({
          id: i.id,
          label: i.label,
          qty: i.qty,
          modifiers: modsOf(i),
          note: i.note,
          allergyAlerts: alertsOf(i),
        })),
      });
    }
    const fresh = await tx.order.findFirstOrThrow({ where: { id }, include: kitchenInclude });
    await orderEvent(tx, fresh, 'sent', fresh);
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.order.send',
    entity: 'order',
    entityId: id,
    after: { items: pending.length, stations: [...groups.keys()].map((s) => s || null) },
  });
  const tickets = [...groups].map(([station, items]) =>
    kitchenTicket(o, items, station || null, at),
  );
  return { order: await getOrder(ctx, id), tickets };
}

/** Kitchen progress of one line: SENT → PREPARING → READY → SERVED (forward only). */
export async function setItemStatus(
  ctx: Ctx,
  orderId: string,
  itemId: string,
  input: z.infer<typeof itemStatusBody>,
) {
  const o = await loadOrder(ctx, orderId);
  if (!(OPEN_STATUSES as readonly string[]).includes(o.status))
    throw conflict('The order is closed', { reason: 'ORDER_CLOSED' });
  const i = must(
    o.orderItems.find((x) => x.id === itemId),
    'Order item',
  );
  if (i.status === input.status) return getOrder(ctx, orderId);
  if (i.status === 'PENDING' || i.status === 'VOID')
    throw conflict('The line is not in the kitchen', { reason: 'ITEM_NOT_SENT', status: i.status });
  if ((RANK[input.status] ?? 0) < (RANK[i.status] ?? 0))
    throw conflict('A line cannot go back', { reason: 'ITEM_STATUS_BACKWARDS', status: i.status });
  const at = new Date();
  await ctx.db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    await tx.orderItem.update({
      where: { id: itemId },
      data: {
        status: input.status,
        ...(input.status === 'PREPARING' ? { preparingAt: at } : {}),
        ...(input.status === 'READY'
          ? { readyAt: at, ...(i.preparingAt ? {} : { preparingAt: at }) }
          : {}),
        ...(input.status === 'SERVED'
          ? {
              servedAt: at,
              ...(i.readyAt ? {} : { readyAt: at }),
              ...(i.preparingAt ? {} : { preparingAt: at }),
            }
          : {}),
      },
    });
    await syncStatus(tx, orderId);
    await publishRestaurantEvent(tx, RESTAURANT_EVENTS.itemStatus, outletRef(o.outlet), {
      orderId,
      number: o.number,
      itemId,
      status: input.status,
      station: i.station,
      tableNumber: o.table?.number ?? null,
      roomNumber: o.room?.number ?? null,
      label: i.label,
    });
    const fresh = await tx.order.findFirstOrThrow({
      where: { id: orderId },
      include: kitchenInclude,
    });
    await orderEvent(tx, fresh, 'item_status', fresh);
  }, TX_OPTS);
  return getOrder(ctx, orderId);
}

/** Marks every line of a table service as served at once. */
export async function serveAll(ctx: Ctx, orderId: string) {
  const o = await loadOrder(ctx, orderId);
  for (const i of o.orderItems)
    if (i.status === 'SENT' || i.status === 'PREPARING' || i.status === 'READY')
      await setItemStatus(ctx, orderId, i.id, { status: 'SERVED' });
  return getOrder(ctx, orderId);
}

/** Kitchen screen: lines sent and not yet served, per order, oldest first. */
export async function kitchenBoard(ctx: Ctx, q: z.infer<typeof kitchenQuery>, now = new Date()) {
  const outlet = await loadOutlet(ctx, q.outletId);
  const orders = await ctx.db.order.findMany({
    where: {
      outletId: q.outletId,
      status: { in: ['SENT', 'OPEN', 'SERVED'] },
      orderItems: {
        some: {
          status: { in: ['SENT', 'PREPARING', 'READY'] },
          ...(q.station ? { station: q.station } : {}),
        },
      },
    },
    include: kitchenInclude,
    orderBy: { createdAt: 'asc' },
    take: 200,
  });
  const tickets = orders
    .map((o) => {
      const items = o.orderItems.filter(
        (i) =>
          (i.status === 'SENT' || i.status === 'PREPARING' || i.status === 'READY') &&
          (!q.station || i.station === q.station),
      );
      const sentAt = items.reduce<Date | null>(
        (min, i) => (i.sentAt && (!min || i.sentAt < min) ? i.sentAt : min),
        null,
      );
      return {
        orderId: o.id,
        number: o.number,
        type: o.type,
        tableNumber: o.table?.number ?? null,
        roomNumber: o.room?.number ?? null,
        waiterName: o.waiter?.name ?? null,
        notes: o.notes,
        sentAt: iso(sentAt),
        ageMinutes: sentAt ? Math.floor((now.getTime() - sentAt.getTime()) / 60_000) : 0,
        hasAllergyAlert: items.some((i) => alertsOf(i).length > 0),
        items: items.map((i) => ({
          id: i.id,
          label: i.label,
          qty: i.qty,
          status: i.status,
          station: i.station,
          modifiers: modsOf(i),
          note: i.note,
          allergyAlerts: alertsOf(i).map((a) => ({
            ...a,
            label: ALLERGEN_LABELS[a.allergen].fr,
          })),
          sentAt: iso(i.sentAt),
        })),
      };
    })
    .sort((a, b) => (a.sentAt ?? '').localeCompare(b.sentAt ?? ''));
  return {
    outletId: q.outletId,
    station: q.station ?? null,
    stations: kitchenConfigOf(outlet).stations,
    tickets,
  };
}

/** Ticket (80 mm) of an order, optionally limited to one station. */
export async function orderTicket(ctx: Ctx, id: string, station?: string) {
  const o = await loadOrder(ctx, id);
  const items = o.orderItems.filter(
    (i) =>
      i.status !== 'VOID' &&
      i.status !== 'PENDING' &&
      (station === undefined || (i.station ?? '') === station),
  );
  if (!items.length) throw conflict('No line sent to the kitchen', { reason: 'NOTHING_TO_PRINT' });
  return kitchenTicket(o, items, station || null, new Date());
}
