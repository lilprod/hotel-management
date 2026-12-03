import type { Prisma, TransactionClient } from '@hm/database';
import { publishEvent } from '../../core/events.js';

export const RESTAURANT_EVENTS = {
  /** An order was created, changed, settled or cancelled (floor view, POS). */
  orderUpdated: 'restaurant.order_updated',
  /** Items were sent to a kitchen station (kitchen screen, ticket printing). */
  kitchenTicket: 'restaurant.kitchen_ticket',
  /** An item moved along the kitchen flow (preparing, ready, served). */
  itemStatus: 'restaurant.item_status',
  /** Tables or table statuses changed (floor view). */
  floorChanged: 'restaurant.floor_changed',
  /** A table reservation was created or changed. */
  reservationChanged: 'restaurant.table_reservation_changed',
} as const;

/** Realtime room shared by the restaurant staff (`t:{tid}:dept:RESTAURANT`). */
export const RESTAURANT_DEPARTMENT = 'RESTAURANT';

type Tx = Pick<TransactionClient, 'outboxEvent'>;

export interface OutletRef {
  id: string;
  propertyId: string;
  /** Code of the department the outlet belongs to (also joined as a room). */
  departmentCode?: string | null;
}

/** Rooms an outlet event is sent to: the restaurant room and the outlet's own department. */
export function roomsOf(o: OutletRef): string[] {
  const out = new Set<string>([RESTAURANT_DEPARTMENT]);
  if (o.departmentCode) out.add(o.departmentCode.toUpperCase());
  return [...out];
}

export function publishRestaurantEvent(
  tx: Tx,
  type: (typeof RESTAURANT_EVENTS)[keyof typeof RESTAURANT_EVENTS],
  outlet: OutletRef,
  data: Record<string, unknown>,
) {
  return publishEvent(tx, type, {
    propertyId: outlet.propertyId,
    outletId: outlet.id,
    ...data,
    departments: roomsOf(outlet),
  } as unknown as Prisma.InputJsonValue);
}
