import { Prisma, type TransactionClient } from '@hm/database';
import { ALLERGY_PREFERENCE_KEY, allergyList } from '@hm/shared';
import type { z } from 'zod';
import { asTx } from './alerts.js';
import { validateCustomFields } from '../custom-fields/validation.js';
import { conflict, formatDay, invalid, must, parseDay, toPage } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { encryptIdNumber, decryptIdNumber, maskIdNumber } from './crypto.js';
import type { DataCipher } from '../../lib/crypto/data-cipher.js';
import type { GuestDto, GuestInput, listGuestsQuery, updateGuestBody } from './schemas.js';

type GuestRow = Prisma.GuestGetPayload<object>;
type GuestDb = Pick<TransactionClient, 'guest' | 'customFieldDefinition'>;

export function toGuest(g: GuestRow, secret: DataCipher, allergies: string[] = []): GuestDto {
  let masked: string | null = null;
  if (g.idDocNumberEnc) {
    try {
      masked = maskIdNumber(decryptIdNumber(g.idDocNumberEnc, secret));
    } catch {
      masked = '••••';
    }
  }
  return {
    id: g.id,
    firstName: g.firstName,
    lastName: g.lastName,
    gender: g.gender,
    birthDate: g.birthDate ? formatDay(g.birthDate) : null,
    birthPlace: g.birthPlace,
    nationality: g.nationality,
    profession: g.profession,
    phone: g.phone,
    email: g.email,
    address: g.address,
    idDocType: g.idDocType,
    idDocNumberMasked: masked,
    tags: g.tags,
    isBlacklisted: g.isBlacklisted,
    blacklistReason: g.blacklistReason,
    blacklistedAt: g.blacklistedAt?.toISOString() ?? null,
    vip: g.vip,
    notes: g.notes,
    customFields: (g.customFields ?? {}) as Record<string, unknown>,
    alerts: { blacklisted: g.isBlacklisted, vip: g.vip, allergies },
    anonymizedAt: g.anonymizedAt?.toISOString() ?? null,
    createdAt: g.createdAt.toISOString(),
  };
}

const secretOf = (ctx: RCtx) => ctx.services.cipher;

/** Allergy lists of several guests in one query (EX-44). */
export async function allergiesOf(
  db: Pick<TransactionClient, 'guestPreference'>,
  guestIds: readonly string[],
): Promise<Map<string, string[]>> {
  if (!guestIds.length) return new Map();
  const rows = await db.guestPreference.findMany({
    where: { guestId: { in: [...guestIds] }, key: ALLERGY_PREFERENCE_KEY },
    select: { guestId: true, value: true },
  });
  return new Map(rows.map((r) => [r.guestId, allergyList(r.value)]));
}

function columns(ctx: RCtx, input: Partial<GuestInput>) {
  const { idDocNumber, birthDate, ...rest } = input;
  const data: Record<string, unknown> = { ...rest };
  delete data.customFields;
  if (birthDate !== undefined) data.birthDate = birthDate ? parseDay(birthDate) : null;
  if (idDocNumber !== undefined)
    data.idDocNumberEnc = idDocNumber ? encryptIdNumber(idDocNumber, secretOf(ctx)) : null;
  return data;
}

/** Creates a guest (inside the caller's transaction when given). */
export async function insertGuest(ctx: RCtx, db: GuestDb, input: GuestInput): Promise<GuestRow> {
  const customFields = await validateCustomFields(db as never, 'guest', input.customFields ?? {}, {
    path: 'guest.customFields',
  });
  return db.guest.create({
    data: {
      ...(columns(ctx, input) as Omit<Prisma.GuestUncheckedCreateInput, 'tenantId'>),
      firstName: input.firstName,
      lastName: input.lastName,
      tenantId: ctx.tenantId,
      tags: input.tags ?? [],
      customFields: customFields as Prisma.InputJsonValue,
      createdBy: ctx.actorId,
    },
  });
}

export async function createGuest(ctx: RCtx, input: GuestInput): Promise<GuestDto> {
  const g = await insertGuest(ctx, ctx.db as unknown as GuestDb, input);
  await ctx.audit({
    action: 'guest.create',
    entity: 'guest',
    entityId: g.id,
    after: { ...input, idDocNumber: undefined },
  });
  return toGuest(g, secretOf(ctx));
}

export async function loadGuest(db: GuestDb, id: string): Promise<GuestRow> {
  return must(await db.guest.findFirst({ where: { id, deletedAt: null } }), 'Guest');
}

/** Active guest (not merged away) of the request tenant; 404 otherwise. */
export const requireGuest = (ctx: RCtx, id: string): Promise<GuestRow> =>
  loadGuest(ctx.db as unknown as GuestDb, id);

export async function getGuest(ctx: RCtx, id: string): Promise<GuestDto> {
  const g = await loadGuest(ctx.db as unknown as GuestDb, id);
  return toGuest(g, secretOf(ctx), (await allergiesOf(asTx(ctx.db), [id])).get(id) ?? []);
}

export async function updateGuest(
  ctx: RCtx,
  id: string,
  input: z.infer<typeof updateGuestBody>,
): Promise<GuestDto> {
  const cur = await loadGuest(ctx.db as unknown as GuestDb, id);
  if (cur.anonymizedAt)
    throw conflict('An anonymized guest cannot be modified', { reason: 'GUEST_ANONYMIZED' });
  const { isBlacklisted, blacklistReason, customFields, ...rest } = input;
  const data: Prisma.GuestUncheckedUpdateInput = columns(
    ctx,
    rest,
  ) as Prisma.GuestUncheckedUpdateInput;
  // Blacklist (OP-33 / EX-45): the reason is mandatory while blacklisted, cleared when lifted.
  const blacklisted = isBlacklisted ?? cur.isBlacklisted;
  const changed = blacklisted !== cur.isBlacklisted;
  if (blacklisted) {
    const reason = blacklistReason ?? cur.blacklistReason;
    if (!reason?.trim())
      throw invalid('blacklistReason', 'A reason is mandatory to blacklist a guest');
    data.isBlacklisted = true;
    data.blacklistReason = reason;
    if (changed) {
      data.blacklistedAt = new Date();
      data.blacklistedBy = ctx.actorId;
    }
  } else {
    if (blacklistReason !== undefined)
      throw invalid('blacklistReason', 'A reason only applies to a blacklisted guest');
    if (changed) {
      data.isBlacklisted = false;
      data.blacklistReason = null;
      data.blacklistedAt = null;
      data.blacklistedBy = null;
    }
  }
  if (customFields !== undefined) {
    const merged = { ...((cur.customFields ?? {}) as Record<string, unknown>), ...customFields };
    data.customFields = (await validateCustomFields(
      ctx.db,
      'guest',
      merged,
    )) as Prisma.InputJsonValue;
  }
  const row = await ctx.db.guest.update({ where: { id }, data });
  const allergies = (await allergiesOf(asTx(ctx.db), [id])).get(id) ?? [];
  const before = toGuest(cur, secretOf(ctx), allergies);
  const after = toGuest(row, secretOf(ctx), allergies);
  await ctx.audit({
    action: changed ? (blacklisted ? 'guest.blacklist' : 'guest.unblacklist') : 'guest.update',
    entity: 'guest',
    entityId: id,
    before: before as unknown as Record<string, unknown>,
    after: after as unknown as Record<string, unknown>,
  });
  return after;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Guest search (name / phone / e-mail). Names use trigram similarity (pg_trgm, GIN index on
 * last_name) plus a substring match; phones compare digits only.
 */
export async function listGuests(ctx: RCtx, q: z.infer<typeof listGuestsQuery>) {
  const secret = secretOf(ctx);
  const withAlerts = async (rows: GuestRow[]) => {
    const allergies = await allergiesOf(
      asTx(ctx.db),
      rows.map((g) => g.id),
    );
    return rows.map((g) => toGuest(g, secret, allergies.get(g.id) ?? []));
  };
  const filters: Prisma.GuestWhereInput = {
    deletedAt: null,
    ...(q.blacklisted !== undefined ? { isBlacklisted: q.blacklisted } : {}),
    ...(q.vip !== undefined ? { vip: q.vip } : {}),
    ...(q.tag ? { tags: { has: q.tag } } : {}),
  };
  if (!q.search) {
    const rows = await ctx.db.guest.findMany({
      where: filters,
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const page = toPage(rows, q.limit);
    return { items: await withAlerts(page.items), nextCursor: page.nextCursor };
  }
  const s = q.search;
  const like = `%${escapeLike(s.toLowerCase())}%`;
  const digits = s.replace(/\D/g, '');
  const phoneLike = digits.length >= 4 ? `%${digits}%` : null;
  const extra = Prisma.sql`
    ${q.blacklisted === undefined ? Prisma.sql`` : Prisma.sql`AND is_blacklisted = ${q.blacklisted}`}
    ${q.vip === undefined ? Prisma.sql`` : Prisma.sql`AND vip = ${q.vip}`}
    ${q.tag ? Prisma.sql`AND ${q.tag} = ANY(tags)` : Prisma.sql``}`;
  const ids = await ctx.db.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM guests
    WHERE deleted_at IS NULL ${extra} AND (
      last_name % ${s} OR first_name % ${s}
      OR lower(first_name || ' ' || last_name) LIKE ${like}
      OR lower(last_name || ' ' || first_name) LIKE ${like}
      OR lower(coalesce(email, '')) LIKE ${like}
      OR (${phoneLike}::text IS NOT NULL AND regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') LIKE ${phoneLike})
    )
    ORDER BY greatest(similarity(last_name, ${s}), similarity(first_name, ${s}),
                      similarity(first_name || ' ' || last_name, ${s})) DESC, last_name, id
    LIMIT ${q.limit}`;
  const rows = await ctx.db.guest.findMany({ where: { id: { in: ids.map((r) => r.id) } } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = ids.flatMap((r) => {
    const g = byId.get(r.id);
    return g ? [g] : [];
  });
  return { items: await withAlerts(ordered), nextCursor: null };
}
