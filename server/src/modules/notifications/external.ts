import type { Services } from '../../core/container.js';
import type { DomainEvent } from '../../core/module.js';
import { queuesOf } from '../reservations/context.js';
import { notify, type NotifyChannel } from './service.js';

interface ExternalPayload {
  userId: string;
  type: string;
  title: string;
  body: string | null;
  channels: string[];
}

/**
 * `notification.external` handler (worker, inside the tenant context): sends the e-mail / SMS
 * copy of a bell notice to the staff member who opted into those channels. SMS needs a phone
 * number on the account; a disabled user receives nothing.
 */
export async function sendExternalNotice(event: DomainEvent, services: Services): Promise<void> {
  const p = event.payload as ExternalPayload;
  const user = await services.db.user.findFirst({
    where: { id: p.userId, status: 'ACTIVE', deletedAt: null },
    select: { email: true, phone: true },
  });
  if (!user) return;
  const channels = p.channels.filter(
    (c): c is Extract<NotifyChannel, 'email' | 'sms'> =>
      c === 'email' || (c === 'sms' && !!user.phone),
  );
  if (!channels.length) return;
  await notify(services, queuesOf(services), {
    tenantId: event.tenantId,
    channels,
    to: { email: user.email, ...(user.phone ? { phone: user.phone } : {}) },
    templateCode: 'staff_notice',
    data: { notice: { title: p.title, body: p.body ?? '' } },
    idempotencyKey: event.id,
  });
}
