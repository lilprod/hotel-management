import type { Prisma, TransactionClient } from '@hm/database';
import { publishEvent } from '../../core/events.js';

export const HK_EVENTS = {
  /** A room changed housekeeping status (realtime: reception + housekeeping departments). */
  roomStatusChanged: 'housekeeping.room_status_changed',
  /** The plan of the day changed (generation, assignment). */
  planChanged: 'housekeeping.plan_changed',
  /**
   * Emitted by the front-desk lot when guests check out (payload `{ propertyId, roomIds }`):
   * the housekeeping module puts the rooms back to DIRTY.
   */
  checkedOut: 'front_desk.checked_out',
} as const;

export const HK_DEPARTMENTS = ['HOUSEKEEPING', 'FRONT_DESK'] as const;

type Tx = Pick<TransactionClient, 'outboxEvent'>;

export interface RoomStatusChange {
  propertyId: string;
  roomId: string;
  roomNumber: string;
  from: string | null;
  to: string;
  reason?: string | null;
  departments: readonly string[];
}

export function publishRoomStatusChanged(tx: Tx, c: Omit<RoomStatusChange, 'departments'>) {
  return publishEvent(tx, HK_EVENTS.roomStatusChanged, {
    ...c,
    departments: [...HK_DEPARTMENTS],
  } as unknown as Prisma.InputJsonValue);
}

export function publishPlanChanged(
  tx: Tx,
  c: { propertyId: string; date: string; action: string },
) {
  return publishEvent(tx, HK_EVENTS.planChanged, {
    ...c,
    departments: [...HK_DEPARTMENTS],
  } as unknown as Prisma.InputJsonValue);
}
