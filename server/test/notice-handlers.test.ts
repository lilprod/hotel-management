import { randomUUID } from 'node:crypto';
import { runWithTenant } from '@hm/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUEUES } from '../src/jobs/index.js';
import type { DomainEvent } from '../src/core/module.js';
import { sendExternalNotice } from '../src/modules/notifications/external.js';
import { portalBell } from '../src/modules/portal/bell.js';
import { PORTAL_EVENTS } from '../src/modules/portal/events.js';
import { closeReservationQueues } from '../src/modules/reservations/index.js';
import { queuesOf } from '../src/modules/reservations/context.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { addUser, createTenantFixture, type TenantFixture } from './helpers/fixtures.js';

/** Event handlers of the notification centre (FIX-8a item 7): portal bell, e-mail / SMS copy. */
let env: TestEnv;
let A: TenantFixture;
let B: TenantFixture;

beforeAll(async () => {
  env = createTestEnv();
  A = await createTenantFixture(env.services.admin, { label: 'nh' });
  B = await createTenantFixture(env.services.admin, { label: 'nhb' });
});

afterAll(async () => {
  if (env) await closeReservationQueues(env.services);
  await env?.close();
});

function event(tenantId: string, type: string, payload: unknown): DomainEvent {
  return { id: randomUUID(), tenantId, type, payload, createdAt: new Date().toISOString() };
}

/** Staff member with `permissions`, assigned to the fixture's property. */
async function staff(t: TenantFixture, permissions: string[]) {
  const id = await addUser(env.services.admin, t.tenantId, permissions);
  await env.services.admin.userProperty.create({
    data: { tenantId: t.tenantId, userId: id, propertyId: t.propertyId },
  });
  return id;
}

const inTenant = (tenantId: string, fn: () => Promise<void>) => runWithTenant(tenantId, fn);

describe('portalBell', () => {
  it('notifies staff holding portal.read in the property, honours opt-outs, never another tenant', async () => {
    const { admin } = env.services;
    const reader = await staff(A, ['portal.read']);
    const optedOut = await staff(A, ['portal.read']);
    const otherProperty = await addUser(admin, A.tenantId, ['portal.read']);
    const noPerm = await staff(A, ['guests.read']);
    const otherTenant = await staff(B, ['portal.read']);
    await admin.notificationPreference.create({
      data: {
        tenantId: A.tenantId,
        userId: optedOut,
        type: 'portal.booking_created',
        channels: [],
      },
    });

    const ev = event(A.tenantId, PORTAL_EVENTS.bookingCreated, {
      propertyId: A.propertyId,
      number: 'R-0042',
    });
    await inTenant(A.tenantId, () => portalBell(ev, env.services));

    const rows = await admin.notification.findMany({
      where: {
        type: 'portal.booking_created',
        userId: { in: [reader, optedOut, otherProperty, noPerm, otherTenant] },
      },
    });
    expect(rows.map((r) => r.userId)).toEqual([reader]);
    expect(rows[0]).toMatchObject({
      tenantId: A.tenantId,
      title: 'Réservation en ligne à traiter R-0042',
      link: '/portal',
    });
  });

  it('a website contact message rings the bell of the reception, linked to the messages tab', async () => {
    const { admin } = env.services;
    const reader = await staff(A, ['portal.read']);
    const optedOut = await staff(A, ['portal.read']);
    const noPerm = await staff(A, ['guests.read']);
    const otherTenant = await staff(B, ['portal.read']);
    await admin.notificationPreference.create({
      data: {
        tenantId: A.tenantId,
        userId: optedOut,
        type: 'portal.contact_message',
        channels: [],
      },
    });
    await inTenant(A.tenantId, () =>
      portalBell(
        event(A.tenantId, PORTAL_EVENTS.contactMessageCreated, {
          propertyId: A.propertyId,
          messageId: '00000000-0000-7000-8000-000000000001',
          subject: 'Salle de séminaire',
        }),
        env.services,
      ),
    );
    const rows = await admin.notification.findMany({
      where: {
        type: 'portal.contact_message',
        userId: { in: [reader, optedOut, noPerm, otherTenant] },
      },
    });
    expect(rows.map((r) => r.userId)).toEqual([reader]);
    expect(rows[0]).toMatchObject({
      tenantId: A.tenantId,
      title: 'Nouveau message du site : Salle de séminaire',
      link: '/portal?tab=messages',
    });
  });

  it('ignores unknown events and payloads without a property', async () => {
    const { admin } = env.services;
    const reader = await staff(A, ['portal.read']);
    await inTenant(A.tenantId, () =>
      portalBell(event(A.tenantId, 'portal.unknown', { propertyId: A.propertyId }), env.services),
    );
    await inTenant(A.tenantId, () =>
      portalBell(event(A.tenantId, PORTAL_EVENTS.requestCreated, {}), env.services),
    );
    expect(await admin.notification.count({ where: { userId: reader } })).toBe(0);
    await inTenant(A.tenantId, () =>
      portalBell(
        event(A.tenantId, PORTAL_EVENTS.requestCreated, { propertyId: A.propertyId }),
        env.services,
      ),
    );
    const row = await admin.notification.findFirstOrThrow({ where: { userId: reader } });
    expect(row).toMatchObject({
      type: 'portal.booking_request',
      title: 'Nouvelle demande de réservation du site',
    });
  });
});

describe('sendExternalNotice', () => {
  const jobId = (tenantId: string, ev: DomainEvent, channel: string) =>
    `${tenantId}__${ev.id}__staff_notice__${channel}`;
  const queued = (id: string) => queuesOf(env.services).queue(QUEUES.notifications).getJob(id);

  it('queues the e-mail and SMS copies; SMS only with a phone number', async () => {
    const { admin } = env.services;
    const withPhone = await addUser(admin, A.tenantId, ['portal.read']);
    await admin.user.update({ where: { id: withPhone }, data: { phone: '+22890000001' } });
    const noPhone = await addUser(admin, A.tenantId, ['portal.read']);

    const ev1 = event(A.tenantId, 'notification.external', {
      userId: withPhone,
      type: 'portal.booking_created',
      title: 'Réservation en ligne',
      body: null,
      channels: ['email', 'sms', 'whatsapp'],
    });
    await inTenant(A.tenantId, () => sendExternalNotice(ev1, env.services));
    const mail = await queued(jobId(A.tenantId, ev1, 'email'));
    expect(mail?.data).toMatchObject({ channel: 'email', templateCode: 'staff_notice' });
    expect((mail?.data as { text: string }).text).toContain('Réservation en ligne');
    expect((await queued(jobId(A.tenantId, ev1, 'sms')))?.data).toMatchObject({
      channel: 'sms',
      to: '+22890000001',
    });
    expect(await queued(jobId(A.tenantId, ev1, 'whatsapp'))).toBeUndefined();

    const ev2 = event(A.tenantId, 'notification.external', {
      userId: noPhone,
      type: 'x',
      title: 'Sans téléphone',
      body: 'corps',
      channels: ['sms'],
    });
    await inTenant(A.tenantId, () => sendExternalNotice(ev2, env.services));
    expect(await queued(jobId(A.tenantId, ev2, 'sms'))).toBeUndefined();
  });

  it('sends nothing to a disabled user or to a user of another tenant', async () => {
    const { admin } = env.services;
    const disabled = await addUser(admin, A.tenantId, ['portal.read']);
    await admin.user.update({ where: { id: disabled }, data: { status: 'DISABLED' } });
    const foreign = await addUser(admin, B.tenantId, ['portal.read']);
    for (const userId of [disabled, foreign]) {
      const ev = event(A.tenantId, 'notification.external', {
        userId,
        type: 'x',
        title: 'Rien',
        body: null,
        channels: ['email'],
      });
      await inTenant(A.tenantId, () => sendExternalNotice(ev, env.services));
      expect(await queued(jobId(A.tenantId, ev, 'email'))).toBeUndefined();
    }
  });
});
