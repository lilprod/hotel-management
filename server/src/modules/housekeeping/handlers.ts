import type { Services } from '../../core/container.js';
import type { DomainEvent } from '../../core/module.js';
import { systemCtx } from '../reservations/context.js';
import { markRoomsDirty } from './service.js';

/**
 * `front_desk.checked_out` (payload `{ propertyId, roomIds }`): the rooms of the stay go back to
 * DIRTY. Runs in the domain-events worker, tenant context already set.
 */
export async function onCheckedOut(event: DomainEvent, services: Services): Promise<void> {
  const p = event.payload as { propertyId?: unknown; roomIds?: unknown };
  if (typeof p.propertyId !== 'string' || !Array.isArray(p.roomIds)) return;
  const ids = p.roomIds.filter((x): x is string => typeof x === 'string');
  await markRoomsDirty(systemCtx(services, event.tenantId), p.propertyId, ids, 'CHECK_OUT');
}
