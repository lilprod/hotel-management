import type { z } from 'zod';
import { conflict } from '../property/common.js';
import { revokeAllRedisSessions } from '../auth/redis-sessions.js';
import { addConsent, getConsents } from '../guests/consents.js';
import { anonymizeGuest, exportGuest } from '../guests/privacy.js';
import { now, type RCtx } from '../reservations/context.js';
import { notYours, setting, type PortalSession } from './context.js';
import { PORTAL_EVENTS, publishToReception } from './events.js';
import type { consentBody, deletionBody } from './schemas.js';
import { portalSettings } from './settings.js';

// ───────────────────────────── consents ─────────────────────────────

/** Current choice per purpose and the whole history (append-only, DB trigger). */
export async function myConsents(s: PortalSession) {
  return getConsents(s.ctx, s.guestId);
}

/** A choice is a new line (`source: portal`): withdrawing never rewrites the past. */
export async function setConsent(s: PortalSession, body: z.infer<typeof consentBody>) {
  await addConsent(s.ctx, s.guestId, { ...body, source: 'portal' });
  return getConsents(s.ctx, s.guestId);
}

// ───────────────────────────── export ─────────────────────────────

/**
 * Everything held about the guest (same document as the staff export, L9). Internal staff
 * moderation fields (blacklist reason / author) are left out of the guest copy.
 */
export async function exportMyData(s: PortalSession) {
  const doc = (await exportGuest(s.ctx, s.guestId)) as {
    guest?: Record<string, unknown>;
    [k: string]: unknown;
  };
  if (doc.guest) {
    delete doc.guest.blacklistReason;
    delete doc.guest.blacklistedBy;
    delete doc.guest.blacklistedAt;
    delete doc.guest.isBlacklisted;
  }
  await s.ctx.audit({
    action: 'portal.privacy.export',
    entity: 'guest',
    entityId: s.guestId,
  });
  return doc;
}

// ───────────────────────────── erasure ─────────────────────────────

const toDataRequest = (r: {
  id: string;
  status: string;
  note: string | null;
  decisionNote: string | null;
  createdAt: Date;
  handledAt: Date | null;
}) => ({
  id: r.id,
  kind: 'DELETION' as const,
  status: r.status,
  note: r.note,
  decisionNote: r.decisionNote,
  createdAt: r.createdAt.toISOString(),
  handledAt: r.handledAt?.toISOString() ?? null,
});

export async function myDataRequests(s: PortalSession) {
  const rows = await s.ctx.db.guestDataRequest.findMany({
    where: { guestId: s.guestId },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  return { items: rows.map(toDataRequest) };
}

/**
 * `POST /portal/me/privacy/deletion`: `portal.deletion_mode = manual` (default) files a request
 * the staff validates; `auto` anonymizes at once (L9 anonymization, refused while a PENDING /
 * CONFIRMED / in-house reservation exists). Sessions are revoked once the guest is anonymized.
 */
export async function requestDeletion(s: PortalSession, body: z.infer<typeof deletionBody>) {
  const { ctx } = s;
  const open = await ctx.db.guestDataRequest.findFirst({
    where: { guestId: s.guestId, status: 'PENDING' },
  });
  if (open) throw conflict('A deletion request is already pending', { reason: 'REQUEST_PENDING' });
  const mode = await setting(ctx, portalSettings.deletionMode);
  if (mode === 'auto') {
    await anonymizeGuest(ctx, s.guestId);
    const row = await ctx.db.guestDataRequest.create({
      data: {
        tenantId: s.tenantId,
        guestId: s.guestId,
        status: 'DONE',
        note: body.note ?? null,
        decisionNote: 'automatic',
        handledAt: now(),
      },
    });
    await revokeAllRedisSessions(ctx.services, 'portal', s.tenantId, s.accountId);
    return { ...toDataRequest(row), mode };
  }
  const row = await ctx.db.$transaction(async (tx) => {
    const created = await tx.guestDataRequest.create({
      data: { tenantId: s.tenantId, guestId: s.guestId, note: body.note ?? null },
    });
    await publishToReception(tx, PORTAL_EVENTS.dataRequestCreated, { requestId: created.id });
    return created;
  });
  await ctx.audit({
    action: 'portal.privacy.deletion_request',
    entity: 'guest_data_request',
    entityId: row.id,
  });
  return { ...toDataRequest(row), mode };
}

/** Staff decision on an erasure request (permission `guests.anonymize`). */
export async function decideDataRequest(
  ctx: RCtx,
  id: string,
  input: { action: 'APPROVE' | 'REJECT'; note?: string | undefined },
) {
  const r = await ctx.db.guestDataRequest.findFirst({ where: { id } });
  if (!r) throw notYours('Request');
  if (r.status !== 'PENDING')
    throw conflict('The request was already handled', { reason: 'HANDLED' });
  if (input.action === 'APPROVE') {
    await anonymizeGuest(ctx, r.guestId);
    const accounts = await ctx.db.guestAccount.findMany({
      where: { guestId: r.guestId },
      select: { id: true },
    });
    for (const a of accounts)
      await revokeAllRedisSessions(ctx.services, 'portal', ctx.tenantId, a.id);
  }
  const row = await ctx.db.guestDataRequest.update({
    where: { id },
    data: {
      status: input.action === 'APPROVE' ? 'DONE' : 'REJECTED',
      decisionNote: input.note ?? null,
      handledBy: ctx.actorId,
      handledAt: now(),
    },
  });
  await ctx.audit({
    action: `portal.privacy.deletion_${input.action.toLowerCase()}`,
    entity: 'guest_data_request',
    entityId: id,
  });
  return toDataRequest(row);
}

export async function listDataRequests(ctx: RCtx, status?: string) {
  const rows = await ctx.db.guestDataRequest.findMany({
    where: status ? { status: status as 'PENDING' | 'DONE' | 'REJECTED' } : {},
    include: { guest: { select: { firstName: true, lastName: true } } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  return {
    items: rows.map((r) => ({
      ...toDataRequest(r),
      guestId: r.guestId,
      guestName: `${r.guest.firstName} ${r.guest.lastName}`.trim(),
    })),
  };
}
