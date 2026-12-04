import { defineModule } from '../../core/module.js';
import { HR_EVENTS, TASK_EVENTS } from './events.js';
import { hrRouter } from './routes.js';
import { hrSettings } from './settings.js';
import { tasksRouter } from '../tasks/routes.js';

export { HR_EVENTS, TASK_EVENTS } from './events.js';
export { hrSettings } from './settings.js';
export { setHrStorage } from './employees.js';
export {
  hrAvailability,
  dayStatusByUser,
  type HrAvailability,
  type DayStatus,
} from './spa-link.js';
export { staffPerformance } from './performance.js';
export { detectConflicts, blockingConflicts, plannedMinutes } from './conflicts.js';
export { computeMetrics, matchShift, lateMinutesOf } from './clock-math.js';
export { countLeaveDays, countInYear, balanceOf } from './leave-math.js';

/**
 * Staff & HR (L10, OP-40 to OP-43 and OP-45): employee files (sensitive data protected, optional
 * link to a staff account), shift planning with conflicts and publication, timeclock (button or
 * PIN tablet) with audited corrections and CSV export, leaves with balances and their impact on
 * the planning and the spa availabilities, performance aggregates.
 */
export const hrModule = defineModule({
  key: 'hr',
  router: { t: hrRouter },
  permissions: [
    'hr.read',
    'hr.manage',
    'hr.schedules.manage',
    'hr.timeclock.read',
    'hr.timeclock.edit',
    'hr.timeclock.kiosk',
    'hr.leaves.manage',
    'hr.sensitive.read',
    'hr.self',
  ],
  features: ['hr.shifts', 'hr.timeclock'],
  settings: Object.values(hrSettings),
  events: [
    { type: HR_EVENTS.schedulePublished, realtime: 'user' },
    { type: HR_EVENTS.shiftChanged, realtime: 'user' },
    { type: HR_EVENTS.leaveDecided, realtime: 'user' },
    { type: HR_EVENTS.planningChanged, realtime: 'tenant' },
    { type: HR_EVENTS.clockChanged, realtime: 'tenant' },
  ],
});

/** Tasks (OP-43): assignment to a person or a department, comments, real-time notifications. */
export const tasksModule = defineModule({
  key: 'tasks',
  router: { t: tasksRouter },
  permissions: ['tasks.read', 'tasks.create', 'tasks.update', 'tasks.update_own', 'tasks.assign'],
  events: [
    { type: TASK_EVENTS.assigned, realtime: 'user' },
    { type: TASK_EVENTS.departmentAssigned, realtime: 'department' },
    { type: TASK_EVENTS.statusChanged, realtime: 'user' },
    { type: TASK_EVENTS.commented, realtime: 'user' },
    { type: TASK_EVENTS.changed, realtime: 'tenant' },
  ],
});
