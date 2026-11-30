import { defineModule } from '../../core/module.js';
import { HK_EVENTS } from './events.js';
import { onCheckedOut } from './handlers.js';
import { housekeepingRouter } from './routes.js';
import { housekeepingSettings } from './settings.js';

export { HK_EVENTS } from './events.js';
export {
  assertRoomReady,
  board,
  generatePlan,
  inspectRoom,
  markRoomsDirty,
  roomReadiness,
  setRoomStatus,
} from './service.js';
export { balanceAssignments, roomPriority } from './plan.js';
export { housekeepingSettings } from './settings.js';

/**
 * Housekeeping (OP-84): room board, status transitions with history, inspection, plan of the day
 * (balanced generation), agent mobile view; realtime to the HOUSEKEEPING and FRONT_DESK rooms.
 */
export const housekeepingModule = defineModule({
  key: 'housekeeping',
  router: { t: housekeepingRouter },
  permissions: [
    'housekeeping.read',
    'housekeeping.update',
    'housekeeping.assign',
    'housekeeping.inspect',
  ],
  features: ['housekeeping'],
  events: [
    { type: HK_EVENTS.roomStatusChanged, realtime: 'department' },
    { type: HK_EVENTS.planChanged, realtime: 'department' },
    { type: HK_EVENTS.checkedOut, handler: onCheckedOut },
  ],
  settings: Object.values(housekeepingSettings),
});
