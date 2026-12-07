import type { Prisma, TransactionClient } from '@hm/database';
import { publishEvent } from '../../core/events.js';
import { createNotices, type InAppNotice } from '../notifications/center.js';

/**
 * Realtime events of the staff module. Targets are declared in `index.ts`: `user` events carry
 * `payload.userId` (room `t:{tid}:u:{uid}`), `department` events `payload.departments`.
 */
export const HR_EVENTS = {
  /** A week was published: one event per notified employee with an account. */
  schedulePublished: 'hr.schedule_published',
  /** A published shift was moved or removed: sent to the employee concerned. */
  shiftChanged: 'hr.shift_changed',
  /** Planning screens refresh (ids only). */
  planningChanged: 'hr.planning_changed',
  /** A leave request was decided: sent to the requester. */
  leaveDecided: 'hr.leave_decided',
  /** Somebody clocked in or out (timesheet screens refresh). */
  clockChanged: 'hr.clock_changed',
} as const;

export const TASK_EVENTS = {
  /** A task was assigned to a person (`payload.userId`). */
  assigned: 'tasks.assigned',
  /** A task was assigned to a department (`payload.departments`). */
  departmentAssigned: 'tasks.department_assigned',
  /** The status of a task changed: sent to its creator (`payload.userId`). */
  statusChanged: 'tasks.status_changed',
  /** A comment was added: sent to the other party (`payload.userId`). */
  commented: 'tasks.commented',
  /** Boards refresh (ids only). */
  changed: 'tasks.changed',
} as const;

type Tx = Pick<TransactionClient, 'outboxEvent'>;

export const publish = (tx: Tx, type: string, payload: Record<string, unknown>) =>
  publishEvent(tx, type, payload as unknown as Prisma.InputJsonValue);

export type { InAppNotice } from '../notifications/center.js';

/**
 * In-app notifications (bell) written in the caller's transaction, honouring the preferences of
 * each recipient and pushing the live update (notification centre, L10b).
 */
export function notifyUsers(
  tx: Pick<TransactionClient, 'notification' | 'notificationPreference' | 'outboxEvent'>,
  notices: readonly InAppNotice[],
) {
  return createNotices(tx, notices).then(() => undefined);
}
