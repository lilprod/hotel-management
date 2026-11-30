import type { TransactionClient } from '@hm/database';
import { CONSENT_PURPOSES, type ConsentPurpose } from '@hm/shared';
import type { z } from 'zod';
import { asTx } from './alerts.js';
import { conflict } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import type { addConsentBody } from './schemas.js';
import { requireGuest } from './service.js';

type Db = Pick<TransactionClient, 'consent'>;

/** Current state per purpose = the latest line of that purpose (none = not granted). */
export async function currentConsents(db: Db, guestId: string) {
  const latest = await db.consent.findMany({
    where: { guestId },
    orderBy: [{ at: 'desc' }, { id: 'desc' }],
    distinct: ['purpose'],
  });
  const byPurpose = new Map(latest.map((c) => [c.purpose, c]));
  return CONSENT_PURPOSES.map((purpose) => {
    const c = byPurpose.get(purpose);
    return {
      purpose,
      granted: c?.granted ?? false,
      at: c?.at.toISOString() ?? null,
      source: c?.source ?? null,
    };
  });
}

const toConsent = (c: {
  id: string;
  purpose: string;
  granted: boolean;
  at: Date;
  source: string;
}) => ({
  id: c.id,
  purpose: c.purpose as ConsentPurpose,
  granted: c.granted,
  at: c.at.toISOString(),
  source: c.source,
});

/** `GET /guests/:id/consents` — current state per purpose and the whole (immutable) history. */
export async function getConsents(ctx: RCtx, guestId: string) {
  await requireGuest(ctx, guestId);
  const [current, history] = await Promise.all([
    currentConsents(asTx(ctx.db), guestId),
    ctx.db.consent.findMany({
      where: { guestId },
      orderBy: [{ at: 'desc' }, { id: 'desc' }],
      take: 200,
    }),
  ]);
  return { current, history: history.map(toConsent) };
}

/**
 * `POST /guests/:id/consents` — records a choice. The history is append-only (a DB trigger
 * refuses UPDATE/DELETE): withdrawing a consent adds a `granted: false` line.
 */
export async function addConsent(
  ctx: RCtx,
  guestId: string,
  input: z.infer<typeof addConsentBody>,
) {
  const g = await requireGuest(ctx, guestId);
  if (g.anonymizedAt)
    throw conflict('An anonymized guest cannot be modified', { reason: 'GUEST_ANONYMIZED' });
  const row = await ctx.db.consent.create({
    data: {
      tenantId: ctx.tenantId,
      guestId,
      purpose: input.purpose,
      granted: input.granted,
      source: input.source,
    },
  });
  await ctx.audit({
    action: 'guest.consent',
    entity: 'guest',
    entityId: guestId,
    after: {
      consentId: row.id,
      purpose: input.purpose,
      granted: input.granted,
      source: input.source,
    },
  });
  return { consent: toConsent(row), current: await currentConsents(asTx(ctx.db), guestId) };
}
