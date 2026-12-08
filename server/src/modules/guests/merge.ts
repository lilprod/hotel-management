import { Prisma, type TransactionClient } from '@hm/database';
import { ALLERGY_PREFERENCE_KEY, allergyList } from '@hm/shared';
import type { z } from 'zod';
import { asTx } from './alerts.js';
import { conflict, formatDay, must } from '../property/common.js';
import { now, type RCtx } from '../reservations/context.js';
import { TX_OPTS } from '../reservations/service.js';
import { decryptIdNumber } from './crypto.js';
import type { DataCipher } from '../../lib/crypto/data-cipher.js';
import type { duplicatesQuery, mergeBody, mergeReportSchema } from './schemas.js';
import { allergiesOf, toGuest } from './service.js';

type Tx = TransactionClient;
type GuestRow = Prisma.GuestGetPayload<object>;
export type MergeInput = z.infer<typeof mergeBody>;
export type MergeReport = z.infer<typeof mergeReportSchema>;

/**
 * Tables whose rows are re-pointed from the source to the target by a plain `UPDATE … SET
 * guest_id`. Together with `MERGE_SPECIAL` this must cover every foreign key towards `guests`
 * (a test compares the list with the database catalogue, so a new FK cannot be forgotten).
 */
export const MERGE_REPOINT: readonly { table: string; column: string }[] = [
  { table: 'reservations', column: 'booker_guest_id' },
  { table: 'waitlist_entries', column: 'guest_id' },
  { table: 'police_records', column: 'guest_id' },
  { table: 'communications', column: 'guest_id' },
  { table: 'consents', column: 'guest_id' },
  { table: 'guest_requests', column: 'guest_id' },
  { table: 'table_reservations', column: 'guest_id' },
  { table: 'orders', column: 'guest_id' },
  { table: 'appointments', column: 'guest_id' },
  { table: 'treatment_records', column: 'guest_id' },
  { table: 'activity_bookings', column: 'guest_id' },
  { table: 'package_bookings', column: 'guest_id' },
  { table: 'lost_found_items', column: 'guest_id' },
  { table: 'booking_requests', column: 'guest_id' },
  { table: 'guest_data_requests', column: 'guest_id' },
  { table: 'contact_messages', column: 'guest_id' },
];
/** Tables with a uniqueness rule: merged row by row (see `buildPlan`). */
export const MERGE_SPECIAL = [
  'reservation_guests',
  'guest_preferences',
  'guest_accounts',
  'loyalty_accounts',
] as const;
/** The self reference: duplicates already merged into the source follow it to the target. */
export const MERGE_SELF = { table: 'guests', column: 'merged_into_id' } as const;

// ───────────────────────────── duplicate detection ─────────────────────────────

const NAME_THRESHOLD = 0.7;

const guestShape = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  birthDate: true,
  isBlacklisted: true,
  vip: true,
  createdAt: true,
} satisfies Prisma.GuestSelect;

async function duplicateGuests(db: Tx, ids: string[]) {
  const [rows, counts] = await Promise.all([
    db.guest.findMany({ where: { id: { in: ids } }, select: guestShape }),
    db.reservation.groupBy({
      by: ['bookerGuestId'],
      where: { bookerGuestId: { in: ids } },
      _count: { _all: true },
    }),
  ]);
  const n = new Map(counts.map((c) => [c.bookerGuestId, c._count._all]));
  return new Map(
    rows.map((g) => [
      g.id,
      {
        id: g.id,
        firstName: g.firstName,
        lastName: g.lastName,
        email: g.email,
        phone: g.phone,
        birthDate: g.birthDate ? formatDay(g.birthDate) : null,
        isBlacklisted: g.isBlacklisted,
        vip: g.vip,
        reservations: n.get(g.id) ?? 0,
        createdAt: g.createdAt.toISOString(),
      },
    ]),
  );
}

/**
 * Duplicate candidates of the tenant (or of one guest): same e-mail, same normalized phone
 * (`hm_norm_phone`: +228 / 00228 / 8 national digits compare equal), or a similar full name
 * (pg_trgm ≥ 0.7, discarded when both birth dates are known and differ). A human decides: a
 * shared phone is only a hint (family, company switchboard).
 */
export async function findDuplicates(ctx: RCtx, q: z.infer<typeof duplicatesQuery>) {
  const scope = q.guestId
    ? Prisma.sql`AND (a.id = ${q.guestId}::uuid OR b.id = ${q.guestId}::uuid)`
    : Prisma.empty;
  const rows = await ctx.db.$queryRaw<
    { a_id: string; b_id: string; same_email: boolean; same_phone: boolean; name_sim: number }[]
  >(Prisma.sql`
    SELECT a.id::text AS a_id, b.id::text AS b_id,
           (coalesce(a.email, '') <> '' AND lower(a.email) = lower(b.email)) AS same_email,
           (hm_norm_phone(a.phone) IS NOT NULL AND hm_norm_phone(a.phone) = hm_norm_phone(b.phone)) AS same_phone,
           similarity(lower(a.first_name || ' ' || a.last_name), lower(b.first_name || ' ' || b.last_name)) AS name_sim
      FROM guests a
      JOIN guests b ON a.id < b.id
     WHERE a.deleted_at IS NULL AND b.deleted_at IS NULL
       AND a.anonymized_at IS NULL AND b.anonymized_at IS NULL ${scope}
       AND (
         (coalesce(a.email, '') <> '' AND lower(a.email) = lower(b.email))
         OR (hm_norm_phone(a.phone) IS NOT NULL AND hm_norm_phone(a.phone) = hm_norm_phone(b.phone))
         OR (a.last_name % b.last_name
             AND similarity(lower(a.first_name || ' ' || a.last_name), lower(b.first_name || ' ' || b.last_name)) >= ${NAME_THRESHOLD}
             AND (a.birth_date IS NULL OR b.birth_date IS NULL OR a.birth_date = b.birth_date))
       )
     ORDER BY ((coalesce(a.email, '') <> '' AND lower(a.email) = lower(b.email))::int * 0.45
             + (hm_norm_phone(a.phone) IS NOT NULL AND hm_norm_phone(a.phone) = hm_norm_phone(b.phone))::int * 0.35
             + similarity(lower(a.first_name || ' ' || a.last_name), lower(b.first_name || ' ' || b.last_name)) * 0.2) DESC,
              a.id, b.id
     LIMIT ${q.limit}`);
  const guests = await duplicateGuests(
    asTx(ctx.db),
    rows.flatMap((r) => [r.a_id, r.b_id]),
  );
  const items = rows.flatMap((r) => {
    const a = guests.get(r.a_id);
    const b = guests.get(r.b_id);
    if (!a || !b) return [];
    const reasons: ('EMAIL' | 'PHONE' | 'NAME')[] = [];
    if (r.same_email) reasons.push('EMAIL');
    if (r.same_phone) reasons.push('PHONE');
    if (r.name_sim >= NAME_THRESHOLD) reasons.push('NAME');
    const score = (r.same_email ? 0.45 : 0) + (r.same_phone ? 0.35 : 0) + r.name_sim * 0.2;
    return [{ reasons, score: Math.round(score * 100) / 100, a, b }];
  });
  return { items };
}

// ───────────────────────────────────── merge ─────────────────────────────────────

const IDENTITY_FIELDS = [
  ['gender', 'gender'],
  ['birthDate', 'birthDate'],
  ['birthPlace', 'birthPlace'],
  ['nationality', 'nationality'],
  ['profession', 'profession'],
  ['phone', 'phone'],
  ['email', 'email'],
  ['address', 'address'],
  ['idDocType', 'idDocType'],
] as const;

const blank = (v: unknown) => v === null || v === undefined || v === '';
const same = (a: unknown, b: unknown) =>
  a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;

function plainId(g: GuestRow, secret: DataCipher): string | null {
  if (!g.idDocNumberEnc) return null;
  try {
    return decryptIdNumber(g.idDocNumberEnc, secret);
  } catch {
    return null;
  }
}

/** Case-insensitive union of two allergy values, as a list of strings. */
function unionAllergies(a: unknown, b: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...allergyList(a), ...allergyList(b)]) {
    const k = item.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(item);
    }
  }
  return out;
}

interface Plan {
  report: MergeReport;
  /** Writes of the merge; run inside the transaction that built the plan. */
  apply(): Promise<void>;
}

/**
 * Decides everything the merge does and returns it as a report; `apply()` performs it. The
 * preview and the merge share this code, so what is previewed is what is done.
 *
 * Rules (documented choices):
 * - identity: the target wins; its empty fields are filled from the source; a different value is
 *   a conflict, kept on the target unless the caller names the field in `useSource`;
 * - tags are united, notes appended, custom fields completed, VIP and blacklist inherited;
 * - preferences: absent on the target → moved; allergies → united (a safety rule); other
 *   conflicts → target kept unless the key is in `useSourcePreferences`;
 * - portal account: moved when the target has none, otherwise the source account is disabled;
 * - loyalty: one account per program; when both have one the balances are summed through ADJUST
 *   transactions (+ on the target, − on the source, both traced), never refused.
 */
async function buildPlan(
  ctx: RCtx,
  tx: Tx,
  source: GuestRow,
  target: GuestRow,
  input: MergeInput,
): Promise<Plan> {
  const secret = ctx.services.cipher;
  const ops: (() => Promise<unknown>)[] = [];
  const moved: Record<string, number> = {};
  const S = source.id;
  const T = target.id;

  // 1. Plain re-pointing (counted now, executed in apply()).
  for (const { table, column } of MERGE_REPOINT) {
    const t = Prisma.raw(`"${table}"`);
    const c = Prisma.raw(`"${column}"`);
    const rows = await tx.$queryRaw<{ n: bigint }[]>(
      Prisma.sql`SELECT count(*)::bigint AS n FROM ${t} WHERE ${c} = ${S}::uuid`,
    );
    moved[table] = Number(rows[0]?.n ?? 0);
    if (moved[table])
      ops.push(() =>
        tx.$executeRaw(Prisma.sql`UPDATE ${t} SET ${c} = ${T}::uuid WHERE ${c} = ${S}::uuid`),
      );
  }
  const chained = await tx.guest.count({ where: { mergedIntoId: S } });
  if (chained) {
    moved['guests.merged_into_id'] = chained;
    ops.push(() => tx.guest.updateMany({ where: { mergedIntoId: S }, data: { mergedIntoId: T } }));
  }

  // 2. Occupants of reservation rooms (UNIQUE per room: the target may already be there).
  const [srcRg, tgtRg] = await Promise.all([
    tx.reservationGuest.findMany({ where: { guestId: S } }),
    tx.reservationGuest.findMany({ where: { guestId: T } }),
  ]);
  const tgtByRoom = new Map(tgtRg.map((r) => [r.reservationRoomId, r]));
  moved['reservation_guests'] = srcRg.filter((r) => !tgtByRoom.has(r.reservationRoomId)).length;
  const dup = srcRg.filter((r) => tgtByRoom.has(r.reservationRoomId));
  if (dup.length) moved['reservation_guests (already present, merged)'] = dup.length;
  for (const r of srcRg) {
    const t = tgtByRoom.get(r.reservationRoomId);
    if (t)
      ops.push(async () => {
        await tx.reservationGuest.delete({ where: { id: r.id } });
        if (r.isPrimary && !t.isPrimary)
          await tx.reservationGuest.update({ where: { id: t.id }, data: { isPrimary: true } });
      });
    else ops.push(() => tx.reservationGuest.update({ where: { id: r.id }, data: { guestId: T } }));
  }

  // 3. Preferences.
  const [srcPrefs, tgtPrefs] = await Promise.all([
    tx.guestPreference.findMany({ where: { guestId: S } }),
    tx.guestPreference.findMany({ where: { guestId: T } }),
  ]);
  const tgtPref = new Map(tgtPrefs.map((p) => [p.key, p]));
  const prefs: MergeReport['preferences'] = { moved: [], united: [], conflicts: [] };
  for (const p of srcPrefs) {
    const t = tgtPref.get(p.key);
    if (!t) {
      prefs.moved.push(p.key);
      ops.push(() => tx.guestPreference.update({ where: { id: p.id }, data: { guestId: T } }));
    } else if (p.key === ALLERGY_PREFERENCE_KEY) {
      prefs.united.push(p.key);
      ops.push(async () => {
        await tx.guestPreference.update({
          where: { id: t.id },
          data: { value: unionAllergies(t.value, p.value) },
        });
        await tx.guestPreference.delete({ where: { id: p.id } });
      });
    } else if (JSON.stringify(t.value) === JSON.stringify(p.value)) {
      ops.push(() => tx.guestPreference.delete({ where: { id: p.id } }));
    } else {
      const useSource = input.useSourcePreferences?.includes(p.key) ?? false;
      prefs.conflicts.push({ key: p.key, kept: useSource ? 'source' : 'target' });
      ops.push(async () => {
        if (useSource)
          await tx.guestPreference.update({
            where: { id: t.id },
            data: { value: p.value as Prisma.InputJsonValue },
          });
        await tx.guestPreference.delete({ where: { id: p.id } });
      });
    }
  }

  // 4. Portal account (one per guest).
  const [srcAcc, tgtAcc] = await Promise.all([
    tx.guestAccount.findFirst({ where: { guestId: S } }),
    tx.guestAccount.findFirst({ where: { guestId: T } }),
  ]);
  let portalAccount: MergeReport['portalAccount'] = 'none';
  if (srcAcc && !tgtAcc) {
    portalAccount = 'moved';
    ops.push(() => tx.guestAccount.update({ where: { id: srcAcc.id }, data: { guestId: T } }));
  } else if (srcAcc) {
    portalAccount = 'source_disabled';
    ops.push(() =>
      tx.guestAccount.update({
        where: { id: srcAcc.id },
        data: { isActive: false, passwordHash: null },
      }),
    );
  }

  // 5. Loyalty accounts (one per program and guest).
  const [srcLoy, tgtLoy] = await Promise.all([
    tx.loyaltyAccount.findMany({ where: { guestId: S }, include: { tier: true } }),
    tx.loyaltyAccount.findMany({ where: { guestId: T }, include: { tier: true } }),
  ]);
  const loyalty: MergeReport['loyalty'] = { transferred: 0, summed: [] };
  for (const a of srcLoy) {
    const t = tgtLoy.find((x) => x.programId === a.programId);
    if (!t) {
      loyalty.transferred += 1;
      ops.push(() => tx.loyaltyAccount.update({ where: { id: a.id }, data: { guestId: T } }));
      continue;
    }
    loyalty.summed.push({ programId: a.programId, points: a.balance });
    const tierId = (a.tier?.minPoints ?? -1) > (t.tier?.minPoints ?? -1) ? a.tierId : t.tierId;
    ops.push(async () => {
      if (a.balance !== 0) {
        const note = `Fusion des fiches client ${S} → ${T}`;
        const base = {
          tenantId: ctx.tenantId,
          type: 'ADJUST' as const,
          sourceType: 'guest_merge',
          sourceId: S,
          note,
          createdBy: ctx.actorId,
        };
        await tx.loyaltyTransaction.create({
          data: { ...base, accountId: t.id, points: a.balance },
        });
        await tx.loyaltyTransaction.create({
          data: { ...base, accountId: a.id, points: -a.balance },
        });
        await tx.loyaltyAccount.update({ where: { id: a.id }, data: { balance: 0 } });
      }
      await tx.loyaltyAccount.update({
        where: { id: t.id },
        data: {
          balance: t.balance + a.balance,
          lifetimePoints: t.lifetimePoints + a.lifetimePoints,
          tierId,
        },
      });
    });
  }

  // 6. Identity, tags, notes, VIP and blacklist of the target.
  const data: Prisma.GuestUncheckedUpdateInput = {};
  const filled: string[] = [];
  const fieldConflicts: MergeReport['fieldConflicts'] = [];
  const useSource = new Set<string>(input.useSource ?? []);
  for (const [field, column] of IDENTITY_FIELDS) {
    const s = source[column];
    const t = target[column];
    if (blank(s) || same(s, t)) continue;
    if (blank(t)) {
      filled.push(field);
      (data as Record<string, unknown>)[column] = s;
    } else {
      const pick = useSource.has(field);
      fieldConflicts.push({ field, kept: pick ? 'source' : 'target' });
      if (pick) (data as Record<string, unknown>)[column] = s;
    }
  }
  const sId = plainId(source, secret);
  const tId = plainId(target, secret);
  if (source.idDocNumberEnc && (blank(target.idDocNumberEnc) || sId !== tId)) {
    if (blank(target.idDocNumberEnc)) {
      filled.push('idDocNumber');
      data.idDocNumberEnc = source.idDocNumberEnc;
      if (source.idDocFileId && !target.idDocFileId) data.idDocFileId = source.idDocFileId;
    } else {
      const pick = useSource.has('idDocNumber');
      fieldConflicts.push({ field: 'idDocNumber', kept: pick ? 'source' : 'target' });
      if (pick) {
        data.idDocNumberEnc = source.idDocNumberEnc;
        data.idDocFileId = source.idDocFileId;
      }
    }
  }
  const tags = [...new Set([...target.tags, ...source.tags])];
  if (tags.length !== target.tags.length) data.tags = tags;
  if (!blank(source.notes) && source.notes !== target.notes)
    data.notes = blank(target.notes) ? source.notes : `${target.notes}\n\n[Fusion] ${source.notes}`;
  const customFields = {
    ...((source.customFields ?? {}) as Record<string, unknown>),
    ...((target.customFields ?? {}) as Record<string, unknown>),
  };
  if (JSON.stringify(customFields) !== JSON.stringify(target.customFields))
    data.customFields = customFields as Prisma.InputJsonValue;
  if (source.vip && !target.vip) data.vip = true;
  let blacklist: MergeReport['blacklist'] = 'none';
  if (source.isBlacklisted && !target.isBlacklisted) {
    blacklist = 'inherited';
    data.isBlacklisted = true;
    data.blacklistReason = `${source.blacklistReason ?? '—'} (hérité de la fusion)`;
    data.blacklistedAt = source.blacklistedAt;
    data.blacklistedBy = source.blacklistedBy;
  } else if (source.isBlacklisted && target.isBlacklisted) blacklist = 'kept';

  const at = now();
  const apply = async () => {
    for (const op of ops) await op();
    await tx.guest.update({ where: { id: T }, data });
    await tx.guest.update({
      where: { id: S },
      data: { deletedAt: at, mergedIntoId: T, mergedAt: at },
    });
  };
  return {
    report: {
      sourceId: S,
      targetId: T,
      moved,
      filledFields: filled,
      fieldConflicts,
      preferences: prefs,
      loyalty,
      portalAccount,
      blacklist,
    },
    apply,
  };
}

async function loadPair(db: Tx, input: MergeInput) {
  const [source, target] = await Promise.all([
    db.guest.findFirst({ where: { id: input.sourceId, deletedAt: null } }),
    db.guest.findFirst({ where: { id: input.targetId, deletedAt: null } }),
  ]);
  const s = must(source, 'Source guest');
  const t = must(target, 'Target guest');
  if (s.anonymizedAt || t.anonymizedAt)
    throw conflict('An anonymized guest cannot be merged', { reason: 'GUEST_ANONYMIZED' });
  return { s, t };
}

/** `POST /guests/merge/preview` — what the merge would do, nothing is written. */
export async function previewMerge(ctx: RCtx, input: MergeInput) {
  const { s, t } = await loadPair(asTx(ctx.db), input);
  const report = await ctx.db.$transaction(
    async (tx) => (await buildPlan(ctx, tx, s, t, input)).report,
    TX_OPTS,
  );
  const shown = await duplicateGuests(asTx(ctx.db), [s.id, t.id]);
  return { source: shown.get(s.id)!, target: shown.get(t.id)!, report };
}

/**
 * `POST /guests/merge` — merges `sourceId` into `targetId` in one transaction: every reference is
 * re-pointed, the source is soft-deleted (`merged_into_id`), the operation is audited. Irreversible
 * through the API (the source profile is kept, hidden, for traceability).
 */
export async function mergeGuests(ctx: RCtx, input: MergeInput) {
  const report = await ctx.db.$transaction(async (tx) => {
    // Lock both rows in a stable order, then re-read: two merges cannot interleave.
    await tx.$queryRaw`SELECT id FROM guests WHERE id IN (${input.sourceId}::uuid, ${input.targetId}::uuid) ORDER BY id FOR UPDATE`;
    const { s, t } = await loadPair(tx, input);
    // Consents and police records are immutable except for this re-pointing (DB guards).
    await tx.$executeRaw`SELECT set_config('hm.guest_merge', 'on', true)`;
    const plan = await buildPlan(ctx, tx, s, t, input);
    await plan.apply();
    return plan.report;
  }, TX_OPTS);
  await ctx.audit({
    action: 'guest.merge',
    entity: 'guest',
    entityId: input.targetId,
    before: { sourceId: input.sourceId },
    after: report as unknown as Prisma.InputJsonValue,
  });
  const target = await ctx.db.guest.findUniqueOrThrow({ where: { id: input.targetId } });
  const allergies = (await allergiesOf(asTx(ctx.db), [target.id])).get(target.id) ?? [];
  return { guest: toGuest(target, ctx.services.cipher, allergies), report };
}
