import type { Prisma, TransactionClient } from '@hm/database';
import type { z } from 'zod';
import { asTx } from './alerts.js';
import type { RCtx } from '../reservations/context.js';
import { requireGuest } from './service.js';
import type { savePreferencesBody } from './schemas.js';
import { conflict } from '../property/common.js';

type Db = Pick<TransactionClient, 'guestPreference'>;

const toPref = (p: { key: string; value: unknown; updatedAt: Date }) => ({
  key: p.key,
  value: p.value,
  updatedAt: p.updatedAt.toISOString(),
});

export async function listPreferenceRows(db: Db, guestId: string) {
  const rows = await db.guestPreference.findMany({
    where: { guestId },
    orderBy: [{ key: 'asc' }],
  });
  return rows.map(toPref);
}

/** `GET /guests/:id/preferences` — key/value preferences (pillow, diet, allergies, floor, bed…). */
export async function listPreferences(ctx: RCtx, guestId: string) {
  await requireGuest(ctx, guestId);
  return { items: await listPreferenceRows(asTx(ctx.db), guestId) };
}

/**
 * `PUT /guests/:id/preferences` — upserts the given keys; a `null` value deletes the key. All the
 * keys are applied in one transaction. Allergies feed the alert shown on the dossier (EX-44).
 */
export async function savePreferences(
  ctx: RCtx,
  guestId: string,
  input: z.infer<typeof savePreferencesBody>,
) {
  const g = await requireGuest(ctx, guestId);
  if (g.anonymizedAt)
    throw conflict('An anonymized guest cannot be modified', { reason: 'GUEST_ANONYMIZED' });
  const entries = Object.entries(input.preferences);
  const before = await listPreferenceRows(asTx(ctx.db), guestId);
  await ctx.db.$transaction(async (tx) => {
    for (const [key, value] of entries) {
      if (value === null) await tx.guestPreference.deleteMany({ where: { guestId, key } });
      else
        await tx.guestPreference.upsert({
          where: { guestId_key: { guestId, key } },
          create: { tenantId: ctx.tenantId, guestId, key, value: value as Prisma.InputJsonValue },
          update: { value: value as Prisma.InputJsonValue },
        });
    }
  });
  const items = await listPreferenceRows(asTx(ctx.db), guestId);
  await ctx.audit({
    action: 'guest.preferences_update',
    entity: 'guest',
    entityId: guestId,
    before: {
      preferences: Object.fromEntries(before.map((p) => [p.key, p.value])),
    } as Prisma.InputJsonValue,
    after: {
      preferences: Object.fromEntries(items.map((p) => [p.key, p.value])),
    } as Prisma.InputJsonValue,
  });
  return { items };
}
