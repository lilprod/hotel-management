import type { Prisma, TransactionClient } from '@hm/database';
import { publishEvent } from '../../core/events.js';

type Tx = Pick<TransactionClient, 'outboxEvent'>;

export const PORTAL_EVENTS = {
  /** A PENDING reservation was created from the portal (reception queue). */
  bookingCreated: 'portal.booking.created',
  /** A deposit was declared (or re-declared) on a portal reservation. */
  depositDeclared: 'portal.deposit.declared',
  /** Standard plan: a booking request arrived from the storefront. */
  requestCreated: 'portal.booking_request.created',
  /** A guest requested something during the stay (room service, equipment, maintenance...). */
  guestRequestCreated: 'portal.guest_request.created',
  /** The status of a guest request changed: pushed to the guest's portal room. */
  guestRequestUpdated: 'portal.guest_request.updated',
  /** A guest asked for the erasure of their data (staff validation mode). */
  dataRequestCreated: 'portal.data_request.created',
  /** A message arrived from the public contact form of the storefront (FIX-9). */
  contactMessageCreated: 'portal.contact_message.created',
} as const;

/** Event types the reception reacts to (realtime `department` rooms). */
export const RECEPTION_EVENTS = [
  PORTAL_EVENTS.bookingCreated,
  PORTAL_EVENTS.depositDeclared,
  PORTAL_EVENTS.requestCreated,
  PORTAL_EVENTS.dataRequestCreated,
  PORTAL_EVENTS.contactMessageCreated,
] as const;

export const RECEPTION = ['FRONT_DESK'] as const;

/** Departments handling a guest request of a given type. */
export const DEPARTMENT_OF_REQUEST: Record<string, string> = {
  ROOM_SERVICE: 'RESTAURANT',
  AMENITY: 'HOUSEKEEPING',
  MAINTENANCE: 'MAINTENANCE',
  OTHER: 'FRONT_DESK',
};

export function publishToReception(tx: Tx, type: string, payload: Record<string, unknown>) {
  return publishEvent(tx, type, {
    ...payload,
    departments: [...RECEPTION],
  } as Prisma.InputJsonValue);
}

export function publishGuestRequestCreated(
  tx: Tx,
  payload: { requestId: string; type: string; propertyId: string },
) {
  return publishEvent(tx, PORTAL_EVENTS.guestRequestCreated, {
    ...payload,
    departments: [...new Set([DEPARTMENT_OF_REQUEST[payload.type] ?? 'FRONT_DESK', 'FRONT_DESK'])],
  } as Prisma.InputJsonValue);
}

/** Pushes the current status of guest requests to their guests' portal rooms (post-commit relay). */
export async function publishGuestRequestStatus(
  tx: Pick<TransactionClient, 'outboxEvent' | 'guestRequest' | 'guestAccount'>,
  where: { id?: string; maintenanceRequestId?: string },
) {
  const rows = await tx.guestRequest.findMany({
    where,
    select: { id: true, status: true, guestId: true },
  });
  for (const r of rows) {
    const account = await tx.guestAccount.findFirst({
      where: { guestId: r.guestId },
      select: { id: true },
    });
    if (account)
      await publishGuestRequestUpdated(tx, {
        requestId: r.id,
        guestAccountId: account.id,
        status: r.status,
      });
  }
}

export function publishGuestRequestUpdated(
  tx: Tx,
  payload: { requestId: string; guestAccountId: string; status: string },
) {
  return publishEvent(tx, PORTAL_EVENTS.guestRequestUpdated, payload as Prisma.InputJsonValue);
}
