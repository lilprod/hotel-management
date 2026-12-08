import type { Services } from '../../core/container.js';
import type { DomainEvent } from '../../core/module.js';
import { staffWith } from '../housekeeping/common.js';
import { createNotices } from '../notifications/center.js';
import { systemCtx } from '../reservations/context.js';
import { PORTAL_EVENTS } from './events.js';

const NOTICE: Record<
  string,
  { type: string; title: (p: Record<string, unknown>) => string; link?: string }
> = {
  [PORTAL_EVENTS.bookingCreated]: {
    type: 'portal.booking_created',
    title: (p) => `Réservation en ligne à traiter ${String(p['number'] ?? '')}`.trim(),
  },
  [PORTAL_EVENTS.depositDeclared]: {
    type: 'portal.deposit_declared',
    title: (p) => `Acompte déclaré ${String(p['number'] ?? '')}`.trim(),
  },
  [PORTAL_EVENTS.requestCreated]: {
    type: 'portal.booking_request',
    title: () => 'Nouvelle demande de réservation du site',
  },
  [PORTAL_EVENTS.guestRequestCreated]: {
    type: 'portal.guest_request',
    title: () => 'Nouvelle demande d’un client en séjour',
  },
  [PORTAL_EVENTS.contactMessageCreated]: {
    type: 'portal.contact_message',
    title: (p) => {
      const subject = typeof p['subject'] === 'string' ? p['subject'].slice(0, 80) : '';
      return subject ? `Nouveau message du site : ${subject}` : 'Nouveau message du site';
    },
    link: '/portal?tab=messages',
  },
};

/**
 * Bell of the reception (notification centre): a portal event reaches every active staff member
 * holding `portal.read` in the property of the event, unless they switched that type off.
 */
export async function portalBell(event: DomainEvent, services: Services): Promise<void> {
  const def = NOTICE[event.type];
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const propertyId = payload['propertyId'];
  if (!def || typeof propertyId !== 'string') return;
  const people = await staffWith(systemCtx(services, event.tenantId), propertyId, 'portal.read');
  if (!people.length) return;
  await services.db.$transaction((tx) =>
    createNotices(
      tx,
      people.map((p) => ({
        tenantId: event.tenantId,
        userId: p.id,
        type: def.type,
        title: def.title(payload),
        link: def.link ?? '/portal',
      })),
    ),
  );
}
