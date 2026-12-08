import type { Request } from 'express';
import type { z } from 'zod';
import { assertPropertyAccess, must, pageArgs, toPage } from '../property/common.js';
import { now, sendGuestNotice, type RCtx } from '../reservations/context.js';
import { antiAbuse } from './booking.js';
import { optionalSession, portalCtx } from './context.js';
import { PORTAL_EVENTS, publishToReception } from './events.js';
import type { contactBody, contactListQuery } from './schemas.js';
import { storefrontProperty } from './site.js';

type ContactIn = z.infer<typeof contactBody>;

/** Property filter of the caller (`*` = every property of the tenant). */
const scope = (ctx: RCtx): { propertyId?: { in: string[] } } =>
  ctx.grants.permissions.includes('*') ? {} : { propertyId: { in: ctx.grants.propertyIds } };

/**
 * `POST /portal/contact` (FIX-9): public contact form of the storefront. Anti-abuse like the other
 * public forms (rate limit per IP and per e-mail, honeypot `website`, captcha); the tenant and the
 * property always come from the host, never from the body. The reception gets it live and the
 * sender an acknowledgement by e-mail. Idempotent through the Idempotency-Key header.
 */
export async function createContactMessage(req: Request, body: ContactIn) {
  const session = await optionalSession(req);
  await antiAbuse(req, 'contact', {
    website: body.website,
    captchaToken: body.captchaToken,
    email: body.email,
  });
  const prop = await storefrontProperty(req, body.propertyId);
  const ctx = portalCtx(req, session?.accountId);
  const row = await req.services.db.$transaction(async (tx) => {
    const created = await tx.contactMessage.create({
      data: {
        tenantId: ctx.tenantId,
        propertyId: prop.id,
        guestId: session?.guestId ?? null,
        name: body.name,
        email: body.email,
        phone: body.phone ?? null,
        subject: body.subject,
        message: body.message,
        locale: body.locale,
      },
    });
    await publishToReception(tx, PORTAL_EVENTS.contactMessageCreated, {
      propertyId: prop.id,
      messageId: created.id,
      subject: created.subject,
    });
    return created;
  });
  try {
    await sendGuestNotice(req.services, {
      tenantId: ctx.tenantId,
      channels: ['email'],
      to: { email: body.email },
      templateCode: 'contact_message_received',
      locale: body.locale,
      ...(session ? { guestId: session.guestId } : {}),
      data: {
        contact: { name: body.name, subject: body.subject },
        hotel: { name: prop.name, phone: prop.phone ?? '' },
      },
      idempotencyKey: `contact-message:${row.id}:received`,
    });
  } catch (err) {
    req.services.logger.warn('contact message notice not sent', { err, messageId: row.id });
  }
  return { id: row.id, status: row.status, createdAt: row.createdAt.toISOString() };
}

const toView = (r: {
  id: string;
  propertyId: string;
  guestId: string | null;
  name: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string;
  locale: string;
  status: string;
  handledBy: string | null;
  handledAt: Date | null;
  createdAt: Date;
}) => ({
  id: r.id,
  propertyId: r.propertyId,
  guestId: r.guestId,
  name: r.name,
  email: r.email,
  phone: r.phone,
  subject: r.subject,
  message: r.message,
  locale: r.locale,
  status: r.status,
  handledBy: r.handledBy,
  handledAt: r.handledAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
});

/** `GET /t/portal/contact-messages`: newest first, NEW by default, cursor pagination. */
export async function listContactMessages(ctx: RCtx, q: z.infer<typeof contactListQuery>) {
  const rows = await ctx.db.contactMessage.findMany({
    where: { ...(q.status === 'ALL' ? {} : { status: q.status }), ...scope(ctx) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...pageArgs(q),
  });
  const page = toPage(rows, q.limit);
  const handlers = [...new Set(page.items.map((r) => r.handledBy).filter((x): x is string => !!x))];
  const users = handlers.length
    ? await ctx.db.user.findMany({
        where: { id: { in: handlers } },
        select: { id: true, name: true },
      })
    : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return {
    items: page.items.map((r) => ({
      ...toView(r),
      handledByName: r.handledBy ? (names.get(r.handledBy) ?? null) : null,
    })),
    nextCursor: page.nextCursor,
  };
}

/**
 * `POST /t/portal/contact-messages/:id/handle`: marks a message handled. Idempotent: a message
 * already HANDLED is returned as it is (first handler and date kept, no second audit entry).
 */
export async function handleContactMessage(ctx: RCtx, id: string) {
  const r = must(await ctx.db.contactMessage.findFirst({ where: { id } }), 'Contact message');
  assertPropertyAccess(ctx, r.propertyId);
  if (r.status === 'HANDLED') return toView(r);
  const res = await ctx.db.contactMessage.updateMany({
    where: { id, status: 'NEW' },
    data: { status: 'HANDLED', handledBy: ctx.actorId, handledAt: now() },
  });
  const row = must(await ctx.db.contactMessage.findFirst({ where: { id } }), 'Contact message');
  if (res.count === 1)
    await ctx.audit({
      action: 'portal.contact_message.handle',
      entity: 'contact_message',
      entityId: id,
      before: { status: 'NEW' },
      after: { status: 'HANDLED' },
    });
  return toView(row);
}
