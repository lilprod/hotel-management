import type { Prisma } from '@hm/database';
import type { FloorStatus } from '@hm/shared';
import type { z } from 'zod';
import { conflict, invalid, must, num } from '../property/common.js';
import { assertPropertyAccess } from '../property/common.js';
import {
  iso,
  kitchenConfigOf,
  loadOutlet,
  outletInclude,
  outletRef,
  reservationConfigOf,
  TX_OPTS,
  type Ctx,
  type OutletRow,
} from './common.js';
import { publishRestaurantEvent, RESTAURANT_EVENTS } from './events.js';
import type {
  createOutletBody,
  createTableBody,
  layoutBody,
  listOutletsQuery,
  updateOutletBody,
  updateTableBody,
} from './schemas.js';

// ───────────────────────────── outlets ─────────────────────────────

export function toOutlet(o: OutletRow) {
  return {
    id: o.id,
    propertyId: o.propertyId,
    type: o.type,
    name: o.name,
    departmentId: o.departmentId,
    departmentCode: o.department?.code ?? null,
    openingHours: (o.openingHours as Record<string, string> | null) ?? null,
    kitchenConfig: kitchenConfigOf(o),
    reservationConfig: reservationConfigOf(o),
    isActive: o.isActive,
  };
}

async function assertDepartment(ctx: Ctx, propertyId: string, departmentId: string) {
  must(
    await ctx.db.department.findFirst({ where: { id: departmentId, propertyId, deletedAt: null } }),
    'Department',
  );
}

export async function listOutlets(ctx: Ctx, q: z.infer<typeof listOutletsQuery>) {
  const rows = await ctx.db.outlet.findMany({
    where: {
      deletedAt: null,
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      ...(q.includeInactive === 'true' ? {} : { isActive: true }),
    },
    include: outletInclude,
    orderBy: [{ type: 'asc' }, { name: 'asc' }, { id: 'asc' }],
  });
  const reachable = rows.filter((o) => {
    try {
      assertPropertyAccess(ctx, o.propertyId);
      return true;
    } catch {
      return false;
    }
  });
  return { items: reachable.map(toOutlet) };
}

export async function createOutlet(ctx: Ctx, input: z.infer<typeof createOutletBody>) {
  assertPropertyAccess(ctx, input.propertyId);
  must(
    await ctx.db.property.findFirst({ where: { id: input.propertyId, deletedAt: null } }),
    'Property',
  );
  if (input.departmentId) await assertDepartment(ctx, input.propertyId, input.departmentId);
  const dup = await ctx.db.outlet.findFirst({
    where: { propertyId: input.propertyId, name: input.name, deletedAt: null },
  });
  if (dup)
    throw conflict('An outlet with this name already exists', { reason: 'DUPLICATE_OUTLET' });
  const o = await ctx.db.outlet.create({
    data: {
      tenantId: ctx.tenantId,
      propertyId: input.propertyId,
      type: input.type,
      name: input.name,
      departmentId: input.departmentId ?? null,
      ...(input.openingHours ? { openingHours: input.openingHours } : {}),
      ...(input.kitchenConfig ? { kitchenConfig: input.kitchenConfig } : {}),
      ...(input.reservationConfig ? { reservationConfig: input.reservationConfig } : {}),
    },
    include: outletInclude,
  });
  await ctx.audit({
    action: 'restaurant.outlet.create',
    entity: 'outlet',
    entityId: o.id,
    after: { name: o.name, type: o.type },
  });
  return toOutlet(o);
}

export async function updateOutlet(ctx: Ctx, id: string, input: z.infer<typeof updateOutletBody>) {
  const o = await loadOutlet(ctx, id);
  if (input.departmentId) await assertDepartment(ctx, o.propertyId, input.departmentId);
  const data: Prisma.OutletUncheckedUpdateInput = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.departmentId !== undefined) data.departmentId = input.departmentId;
  if (input.isActive !== undefined) data.isActive = input.isActive;
  if (input.openingHours !== undefined)
    data.openingHours = input.openingHours ?? (null as unknown as Prisma.InputJsonValue);
  if (input.kitchenConfig !== undefined)
    data.kitchenConfig = input.kitchenConfig ?? (null as unknown as Prisma.InputJsonValue);
  if (input.reservationConfig !== undefined)
    data.reservationConfig = input.reservationConfig ?? (null as unknown as Prisma.InputJsonValue);
  const updated = await ctx.db.outlet.update({ where: { id }, data, include: outletInclude });
  await ctx.audit({
    action: 'restaurant.outlet.update',
    entity: 'outlet',
    entityId: id,
    before: toOutlet(o),
    after: toOutlet(updated),
  });
  return toOutlet(updated);
}

// ───────────────────────────── tables ─────────────────────────────

type TableRow = Prisma.DiningTableGetPayload<object>;

export const toTable = (t: TableRow) => ({
  id: t.id,
  outletId: t.outletId,
  number: t.number,
  zone: t.zone,
  capacity: t.capacity,
  posX: t.posX,
  posY: t.posY,
  shape: t.shape,
  isActive: t.isActive,
  outOfService: t.status === 'OUT_OF_SERVICE',
});

export async function listTables(ctx: Ctx, outletId: string) {
  await loadOutlet(ctx, outletId);
  const rows = await ctx.db.diningTable.findMany({
    where: { outletId },
    orderBy: [{ zone: 'asc' }, { number: 'asc' }, { id: 'asc' }],
  });
  return { items: rows.map(toTable) };
}

async function floorChanged(ctx: Ctx, o: OutletRow, tableId: string | null, action: string) {
  await ctx.db.$transaction(
    (tx) =>
      publishRestaurantEvent(tx, RESTAURANT_EVENTS.floorChanged, outletRef(o), { tableId, action }),
    TX_OPTS,
  );
}

export async function createTable(
  ctx: Ctx,
  outletId: string,
  input: z.infer<typeof createTableBody>,
) {
  const o = await loadOutlet(ctx, outletId, { active: true });
  const dup = await ctx.db.diningTable.findFirst({ where: { outletId, number: input.number } });
  if (dup) throw conflict('Table number already used', { reason: 'DUPLICATE_TABLE' });
  const t = await ctx.db.diningTable.create({
    data: {
      tenantId: ctx.tenantId,
      outletId,
      number: input.number,
      zone: input.zone ?? null,
      capacity: input.capacity,
      posX: input.posX ?? null,
      posY: input.posY ?? null,
      shape: input.shape ?? null,
    },
  });
  await ctx.audit({
    action: 'restaurant.table.create',
    entity: 'dining_table',
    entityId: t.id,
    after: toTable(t),
  });
  await floorChanged(ctx, o, t.id, 'created');
  return toTable(t);
}

async function loadTable(ctx: Ctx, outletId: string, tableId: string) {
  const o = await loadOutlet(ctx, outletId);
  const t = must(await ctx.db.diningTable.findFirst({ where: { id: tableId, outletId } }), 'Table');
  return { o, t };
}

export async function updateTable(
  ctx: Ctx,
  outletId: string,
  tableId: string,
  input: z.infer<typeof updateTableBody>,
) {
  const { o, t } = await loadTable(ctx, outletId, tableId);
  if (input.number && input.number !== t.number) {
    const dup = await ctx.db.diningTable.findFirst({ where: { outletId, number: input.number } });
    if (dup) throw conflict('Table number already used', { reason: 'DUPLICATE_TABLE' });
  }
  const data: Prisma.DiningTableUncheckedUpdateInput = {};
  if (input.number !== undefined) data.number = input.number;
  if (input.zone !== undefined) data.zone = input.zone;
  if (input.capacity !== undefined) data.capacity = input.capacity;
  if (input.posX !== undefined) data.posX = input.posX;
  if (input.posY !== undefined) data.posY = input.posY;
  if (input.shape !== undefined) data.shape = input.shape;
  if (input.isActive !== undefined) data.isActive = input.isActive;
  if (input.outOfService !== undefined) {
    const open = await ctx.db.order.count({
      where: { tableId, status: { in: ['OPEN', 'SENT', 'SERVED'] } },
    });
    if (input.outOfService && open)
      throw conflict('The table has an open order', { reason: 'TABLE_HAS_OPEN_ORDER' });
    data.status = input.outOfService ? 'OUT_OF_SERVICE' : 'AVAILABLE';
  }
  const updated = await ctx.db.diningTable.update({ where: { id: tableId }, data });
  await ctx.audit({
    action: 'restaurant.table.update',
    entity: 'dining_table',
    entityId: tableId,
    before: toTable(t),
    after: toTable(updated),
  });
  await floorChanged(ctx, o, tableId, 'updated');
  return toTable(updated);
}

/** A table that served orders is kept (history); an unused one is removed. */
export async function deleteTable(ctx: Ctx, outletId: string, tableId: string) {
  const { o, t } = await loadTable(ctx, outletId, tableId);
  const used = await ctx.db.order.count({ where: { tableId } });
  const booked = await ctx.db.tableReservation.count({ where: { tableId } });
  if (used || booked) {
    await ctx.db.diningTable.update({
      where: { id: tableId },
      data: { isActive: false, status: 'AVAILABLE' },
    });
  } else {
    await ctx.db.diningTable.delete({ where: { id: tableId } });
  }
  await ctx.audit({
    action: 'restaurant.table.delete',
    entity: 'dining_table',
    entityId: tableId,
    before: toTable(t),
    after: { archived: used + booked > 0 },
  });
  await floorChanged(ctx, o, tableId, 'deleted');
}

/** Drag-and-drop editor: positions (and zones) of many tables in one call. */
export async function saveLayout(ctx: Ctx, outletId: string, input: z.infer<typeof layoutBody>) {
  const o = await loadOutlet(ctx, outletId, { active: true });
  const ids = input.tables.map((t) => t.id);
  if (new Set(ids).size !== ids.length) throw invalid('tables', 'Duplicate table');
  const found = await ctx.db.diningTable.findMany({ where: { outletId, id: { in: ids } } });
  if (found.length !== ids.length) throw invalid('tables', 'Unknown table for this outlet');
  await ctx.db.$transaction(async (tx) => {
    for (const t of input.tables)
      await tx.diningTable.update({
        where: { id: t.id },
        data: { posX: t.posX, posY: t.posY, ...(t.zone !== undefined ? { zone: t.zone } : {}) },
      });
    await publishRestaurantEvent(tx, RESTAURANT_EVENTS.floorChanged, outletRef(o), {
      action: 'layout',
    });
  }, TX_OPTS);
  await ctx.audit({
    action: 'restaurant.table.layout',
    entity: 'outlet',
    entityId: outletId,
    after: { tables: ids.length },
  });
  return listTables(ctx, outletId);
}

// ───────────────────────────── live floor view ─────────────────────────────

/** Minutes before a booking during which its table shows as reserved. */
const RESERVED_LEAD_MIN = 90;
/** A booking still blocks its table this long after its start (late guests). */
const RESERVED_GRACE_MIN = 20;

export async function floorView(ctx: Ctx, outletId: string, at: Date = new Date()) {
  await loadOutlet(ctx, outletId);
  const from = new Date(at.getTime() - RESERVED_GRACE_MIN * 60_000);
  const to = new Date(at.getTime() + RESERVED_LEAD_MIN * 60_000);
  const [tables, orders, bookings] = await Promise.all([
    ctx.db.diningTable.findMany({
      where: { outletId, isActive: true },
      orderBy: [{ zone: 'asc' }, { number: 'asc' }, { id: 'asc' }],
    }),
    ctx.db.order.findMany({
      where: { outletId, status: { in: ['OPEN', 'SENT', 'SERVED'] }, tableId: { not: null } },
      include: { orderItems: { select: { status: true, qty: true } } },
      orderBy: { createdAt: 'asc' },
    }),
    ctx.db.tableReservation.findMany({
      where: {
        outletId,
        status: 'BOOKED',
        tableId: { not: null },
        startAt: { lte: to },
        endAt: { gte: from },
      },
      orderBy: { startAt: 'asc' },
    }),
  ]);
  const byTable = new Map<string, typeof orders>();
  for (const ord of orders) byTable.set(ord.tableId!, [...(byTable.get(ord.tableId!) ?? []), ord]);
  const nextBooking = new Map<string, (typeof bookings)[number]>();
  for (const b of bookings) if (!nextBooking.has(b.tableId!)) nextBooking.set(b.tableId!, b);

  const items = tables.map((t) => {
    const open = byTable.get(t.id) ?? [];
    const b = nextBooking.get(t.id);
    let status: FloorStatus = 'FREE';
    if (t.status === 'OUT_OF_SERVICE') status = 'OUT_OF_SERVICE';
    else if (open.some((x) => x.billRequestedAt)) status = 'BILL_REQUESTED';
    else if (open.length) status = 'OCCUPIED';
    else if (b) status = 'RESERVED';
    return {
      ...toTable(t),
      status,
      orders: open.map((x) => ({
        id: x.id,
        number: x.number,
        status: x.status,
        covers: x.covers,
        total: num(x.total),
        openedAt: x.createdAt.toISOString(),
        billRequestedAt: iso(x.billRequestedAt),
        pendingItems: x.orderItems.filter((i) => i.status === 'PENDING').length,
        readyItems: x.orderItems.filter((i) => i.status === 'READY').length,
      })),
      reservation: b
        ? {
            id: b.id,
            guestName: b.guestName,
            partySize: b.partySize,
            startAt: b.startAt.toISOString(),
            isResident: b.isResident,
          }
        : null,
    };
  });
  const summary: Record<FloorStatus, number> = {
    FREE: 0,
    OCCUPIED: 0,
    RESERVED: 0,
    BILL_REQUESTED: 0,
    OUT_OF_SERVICE: 0,
  };
  for (const t of items) summary[t.status] += 1;
  return {
    outletId,
    at: at.toISOString(),
    summary,
    tables: items,
    /** Open orders without a table (counter, room service, takeaway). */
    looseOrders: (
      await ctx.db.order.findMany({
        where: { outletId, status: { in: ['OPEN', 'SENT', 'SERVED'] }, tableId: null },
        orderBy: { createdAt: 'asc' },
        take: 100,
      })
    ).map((x) => ({
      id: x.id,
      number: x.number,
      type: x.type,
      status: x.status,
      total: num(x.total),
      openedAt: x.createdAt.toISOString(),
    })),
  };
}
