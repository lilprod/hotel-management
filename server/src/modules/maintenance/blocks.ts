import type { TransactionClient } from '@hm/database';
import type { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { formatDay, parseDay } from '../availability/dates.js';
import { HOLDING_STATUSES, loadInventory, lockInventory } from '../availability/inventory.js';
import { loadPropertyDay, settingOf } from '../housekeeping/common.js';
import { publishRoomStatusChanged } from '../housekeeping/events.js';
import { conflict, invalid, must } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { publishInventoryReleased, publishPlanningChanged } from '../reservations/events.js';
import { reservationSettings } from '../reservations/settings.js';
import {
  createRequestTx,
  REQUEST_TRANSITIONS,
  slaDueAt,
  TX_OPTS,
  updateRequest,
} from './service.js';
import type { listBlocksQuery, outOfServiceBody, returnToServiceBody } from './schemas.js';

type In<T extends z.ZodType> = z.output<T>;

export interface ReservationToMove {
  reservationRoomId: string;
  reservationId: string;
  number: string;
  arrival: string;
  departure: string;
  status: string;
  guestName: string | null;
}

/** 409 listing the reservations to move before the room can leave the inventory. */
/** Reservations holding a unit on `[from, to)` (nights already assigned), earliest arrival first. */
export async function reservationsOnNights(
  tx: Pick<TransactionClient, 'unitNight'>,
  roomId: string,
  from: Date,
  to: Date,
): Promise<ReservationToMove[]> {
  const held = await tx.unitNight.findMany({
    where: {
      unitId: roomId,
      night: { gte: from, lt: to },
      reservationRoom: { status: { in: [...HOLDING_STATUSES] } },
    },
    select: {
      reservationRoom: {
        select: {
          id: true,
          reservationId: true,
          arrival: true,
          departure: true,
          status: true,
          reservation: {
            select: { number: true, bookerGuest: { select: { firstName: true, lastName: true } } },
          },
        },
      },
    },
  });
  const byId = new Map<string, ReservationToMove>();
  for (const h of held) {
    const rr = h.reservationRoom;
    const g = rr.reservation.bookerGuest;
    byId.set(rr.id, {
      reservationRoomId: rr.id,
      reservationId: rr.reservationId,
      number: rr.reservation.number,
      arrival: formatDay(rr.arrival),
      departure: formatDay(rr.departure),
      status: rr.status,
      guestName: g ? `${g.firstName} ${g.lastName}`.trim() : null,
    });
  }
  return [...byId.values()].sort((x, y) => x.arrival.localeCompare(y.arrival));
}

export function roomHasReservations(roomNumber: string, list: ReservationToMove[]): AppError {
  const names = list.map((r) => `${r.number} (${r.arrival} → ${r.departure})`).join(', ');
  return new AppError('CONFLICT', undefined, {
    detail: `Room ${roomNumber} has ${list.length} reservation(s) on these nights, move them first: ${names}`,
    meta: { reason: 'ROOM_HAS_RESERVATIONS', room: roomNumber, reservations: list },
  });
}

/**
 * Takes a room out of service for `[fromDate, toDate)`: a `room_blocks` row removes the unit from
 * the inventory on those nights (availability, planning and the reservation engine all read it).
 * Refused with the list of reservations to move when the room is already assigned on one of
 * them; also refused when unassigned bookings would exceed the room type capacity. The advisory
 * inventory lock serialises the check against concurrent bookings (anti-overbooking).
 */
export async function putOutOfService(
  ctx: RCtx,
  roomId: string,
  input: In<typeof outOfServiceBody>,
) {
  const room = must(
    await ctx.db.room.findFirst({
      where: { id: roomId, deletedAt: null },
      select: { id: true, number: true, propertyId: true, roomTypeId: true, hkStatus: true },
    }),
    'Room',
  );
  const prop = await loadPropertyDay(ctx, room.propertyId);
  if (input.toDate <= prop.today)
    throw invalid('toDate', 'The outage must end after today', 'too_small');
  const allowance = await settingOf(ctx, reservationSettings.overbookingAllowance, prop.id);
  const from = parseDay(input.fromDate);
  const to = parseDay(input.toDate);
  const startsNow = input.fromDate <= prop.today;
  if (input.requestId) {
    const r = must(
      await ctx.db.maintenanceRequest.findUnique({
        where: { id: input.requestId },
        select: { propertyId: true, status: true },
      }),
      'Maintenance request',
    );
    if (r.propertyId !== prop.id)
      throw invalid('requestId', 'Request of another property', 'not_found');
  }
  const dueAt = await slaDueAt(ctx, prop.id, input.priority);

  const result = await ctx.db.$transaction(async (tx) => {
    await lockInventory(tx, prop.id, [room.roomTypeId]);
    const overlap = await tx.roomBlock.findFirst({
      where: { roomId, fromDate: { lt: to }, toDate: { gt: from } },
      select: { id: true },
    });
    if (overlap)
      throw conflict('The room is already out of service on these nights', {
        reason: 'ALREADY_BLOCKED',
      });

    const toMove = await reservationsOnNights(tx, roomId, from, to);
    if (toMove.length) throw roomHasReservations(room.number, toMove);

    const requestId =
      input.requestId ??
      (
        await createRequestTx(
          tx,
          ctx,
          {
            propertyId: prop.id,
            roomId,
            title: input.title ?? `Room ${room.number} out of service`,
            ...(input.description ? { description: input.description } : {}),
            priority: input.priority,
          },
          dueAt,
          { source: 'STAFF', blocksRoom: true },
        )
      ).id;
    if (input.requestId)
      await tx.maintenanceRequest.update({
        where: { id: input.requestId },
        data: { blocksRoom: true },
      });

    const block = await tx.roomBlock.create({
      data: {
        tenantId: ctx.tenantId,
        roomId,
        fromDate: from,
        toDate: to,
        reason: input.reason,
        note: input.note ?? null,
        maintenanceRequestId: requestId,
        createdBy: ctx.actorId,
      },
    });

    // Unassigned reservations of the type must still fit once the unit is gone.
    const inv = await loadInventory(tx, {
      propertyId: prop.id,
      from: input.fromDate,
      to: input.toDate,
      roomTypeIds: [room.roomTypeId],
      allowance,
    });
    const short = (inv.perType.get(room.roomTypeId) ?? [])
      .filter((n) => n.free < 0)
      .map((n) => n.date);
    if (short.length)
      throw new AppError('CONFLICT', undefined, {
        detail: `Taking room ${room.number} out of service would overbook its room type on ${short.join(', ')}: move reservations first`,
        meta: { reason: 'INVENTORY_SHORTFALL', room: room.number, nights: short },
      });

    if (startsNow && room.hkStatus !== 'OUT_OF_SERVICE' && room.hkStatus !== 'OUT_OF_ORDER') {
      await tx.room.update({ where: { id: roomId }, data: { hkStatus: 'OUT_OF_SERVICE' } });
      await tx.roomStatusHistory.create({
        data: {
          tenantId: ctx.tenantId,
          roomId,
          fromStatus: room.hkStatus,
          toStatus: 'OUT_OF_SERVICE',
          userId: ctx.actorId,
          reason: `OUT_OF_SERVICE ${input.fromDate} → ${input.toDate}`,
        },
      });
      await publishRoomStatusChanged(tx, {
        propertyId: prop.id,
        roomId,
        roomNumber: room.number,
        from: room.hkStatus,
        to: 'OUT_OF_SERVICE',
        reason: input.reason,
      });
    }
    await publishPlanningChanged(tx, {
      propertyId: prop.id,
      reservationId: '',
      action: 'room_out_of_service',
      from: input.fromDate,
      to: input.toDate,
    });
    return { block, requestId };
  }, TX_OPTS);
  await ctx.audit({
    action: 'maintenance.out_of_service',
    entity: 'room',
    entityId: roomId,
    after: { fromDate: input.fromDate, toDate: input.toDate, requestId: result.requestId },
  });
  return {
    id: result.block.id,
    roomId,
    roomNumber: room.number,
    fromDate: input.fromDate,
    toDate: input.toDate,
    reason: result.block.reason,
    note: result.block.note,
    requestId: result.requestId,
    active: startsNow,
  };
}

/**
 * Puts the room back in service: a block that has not started is deleted, a running one ends
 * today. The room goes back to DIRTY (it must be cleaned and re-checked) and the freed nights
 * are announced so the waitlist can match them.
 */
export async function returnToService(
  ctx: RCtx,
  blockId: string,
  input: In<typeof returnToServiceBody>,
) {
  const block = must(
    await ctx.db.roomBlock.findUnique({
      where: { id: blockId },
      include: {
        room: {
          select: { id: true, number: true, propertyId: true, roomTypeId: true, hkStatus: true },
        },
      },
    }),
    'Room block',
  );
  const prop = await loadPropertyDay(ctx, block.room.propertyId);
  const today = prop.today;
  const oldTo = formatDay(block.toDate);
  if (oldTo <= today)
    throw conflict('The outage is already over', { reason: 'OUTAGE_ALREADY_OVER' });
  const from = formatDay(block.fromDate);
  await ctx.db.$transaction(async (tx) => {
    if (from >= today) await tx.roomBlock.delete({ where: { id: blockId } });
    else await tx.roomBlock.update({ where: { id: blockId }, data: { toDate: parseDay(today) } });
    const stillOut = await tx.roomBlock.count({
      where: {
        roomId: block.roomId,
        fromDate: { lte: parseDay(today) },
        toDate: { gt: parseDay(today) },
      },
    });
    if (
      !stillOut &&
      (block.room.hkStatus === 'OUT_OF_SERVICE' || block.room.hkStatus === 'OUT_OF_ORDER')
    ) {
      await tx.room.update({ where: { id: block.roomId }, data: { hkStatus: 'DIRTY' } });
      await tx.roomStatusHistory.create({
        data: {
          tenantId: ctx.tenantId,
          roomId: block.roomId,
          fromStatus: block.room.hkStatus,
          toStatus: 'DIRTY',
          userId: ctx.actorId,
          reason: input.note ? `RETURN_TO_SERVICE: ${input.note}` : 'RETURN_TO_SERVICE',
        },
      });
      await publishRoomStatusChanged(tx, {
        propertyId: prop.id,
        roomId: block.roomId,
        roomNumber: block.room.number,
        from: block.room.hkStatus,
        to: 'DIRTY',
        reason: 'RETURN_TO_SERVICE',
      });
    }
    await publishInventoryReleased(tx, {
      propertyId: prop.id,
      roomTypeIds: [block.room.roomTypeId],
      from: from > today ? from : today,
      to: oldTo,
      cause: 'return_to_service',
    });
    await publishPlanningChanged(tx, {
      propertyId: prop.id,
      reservationId: '',
      action: 'room_back_in_service',
      from: from > today ? from : today,
      to: oldTo,
    });
  }, TX_OPTS);
  if (input.resolveRequest && block.maintenanceRequestId) {
    const r = await ctx.db.maintenanceRequest.findUnique({
      where: { id: block.maintenanceRequestId },
      select: { status: true },
    });
    if (r && (REQUEST_TRANSITIONS[r.status] ?? []).includes('RESOLVED')) {
      const open = await ctx.db.workOrder.count({
        where: { requestId: block.maintenanceRequestId, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      });
      if (!open) await updateRequest(ctx, block.maintenanceRequestId, { status: 'RESOLVED' });
    }
  }
  await ctx.audit({
    action: 'maintenance.return_to_service',
    entity: 'room',
    entityId: block.roomId,
    after: { blockId, note: input.note ?? null },
  });
  return {
    roomId: block.roomId,
    roomNumber: block.room.number,
    endedOn: from >= today ? from : today,
  };
}

export async function listBlocks(ctx: RCtx, q: In<typeof listBlocksQuery>) {
  const prop = await loadPropertyDay(ctx, q.propertyId);
  const day = parseDay(prop.today);
  const rows = await ctx.db.roomBlock.findMany({
    where: {
      room: { propertyId: prop.id },
      toDate: { gt: day },
      ...(q.roomId ? { roomId: q.roomId } : {}),
    },
    include: { room: { select: { number: true } } },
    orderBy: [{ fromDate: 'asc' }, { id: 'asc' }],
    take: 500,
  });
  return {
    items: rows.map((b) => ({
      id: b.id,
      roomId: b.roomId,
      roomNumber: b.room.number,
      fromDate: formatDay(b.fromDate),
      toDate: formatDay(b.toDate),
      reason: b.reason,
      note: b.note,
      requestId: b.maintenanceRequestId,
      active: formatDay(b.fromDate) <= prop.today,
    })),
  };
}
