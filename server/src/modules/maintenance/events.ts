import type { Prisma, TransactionClient } from '@hm/database';
import { publishEvent } from '../../core/events.js';

export const MAINTENANCE_EVENTS = {
  /** An URGENT request was raised or escalated (realtime: maintenance + reception). */
  urgent: 'maintenance.urgent',
  requestCreated: 'maintenance.request_created',
  requestUpdated: 'maintenance.request_updated',
  workOrderUpdated: 'maintenance.work_order_updated',
} as const;

export const MAINTENANCE_DEPARTMENTS = ['MAINTENANCE', 'FRONT_DESK'] as const;

type Tx = Pick<TransactionClient, 'outboxEvent'>;

export interface RequestEvent {
  propertyId: string;
  requestId: string;
  roomId: string | null;
  roomNumber: string | null;
  title: string;
  priority: string;
  status: string;
}

export function publishRequestEvent(
  tx: Tx,
  type: (typeof MAINTENANCE_EVENTS)[keyof typeof MAINTENANCE_EVENTS],
  e: RequestEvent,
) {
  return publishEvent(tx, type, {
    ...e,
    departments: [...MAINTENANCE_DEPARTMENTS],
  } as unknown as Prisma.InputJsonValue);
}
