import type { Prisma, TransactionClient } from '@hm/database';
import { publishEvent } from '../../core/events.js';

export const SPA_EVENTS = {
  /** An appointment was booked, moved, started, completed, cancelled or settled. */
  appointmentChanged: 'spa.appointment_changed',
  /** Therapists, rooms, hours or unavailabilities changed (planning refresh). */
  planningChanged: 'spa.planning_changed',
} as const;

export const ACTIVITY_EVENTS = {
  /** A booking was made / cancelled or a slot changed (remaining capacity). */
  slotChanged: 'activities.slot_changed',
} as const;

/** Realtime rooms `t:{tid}:dept:SPA` and `t:{tid}:dept:ACTIVITIES` (joined server-side only). */
export const SPA_DEPARTMENT = 'SPA';
export const ACTIVITIES_DEPARTMENT = 'ACTIVITIES';

type Tx = Pick<TransactionClient, 'outboxEvent'>;

export function publishSpaEvent(
  tx: Tx,
  type: (typeof SPA_EVENTS)[keyof typeof SPA_EVENTS],
  propertyId: string,
  data: Record<string, unknown>,
) {
  return publishEvent(tx, type, {
    propertyId,
    ...data,
    departments: [SPA_DEPARTMENT],
  } as unknown as Prisma.InputJsonValue);
}

export function publishActivityEvent(
  tx: Tx,
  propertyId: string,
  data: Record<string, unknown>,
) {
  return publishEvent(tx, ACTIVITY_EVENTS.slotChanged, {
    propertyId,
    ...data,
    departments: [ACTIVITIES_DEPARTMENT],
  } as unknown as Prisma.InputJsonValue);
}
