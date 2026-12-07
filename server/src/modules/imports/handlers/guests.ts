/**
 * Guests (L9 CRM). Creations and updates go through the guest services (Zod, audit, custom
 * fields). A probable duplicate (same e-mail, same normalised phone `hm_norm_phone`, or a similar
 * name, L9 rules) is reported and, by default, the row is left out: the import never merges
 * profiles, the merge screen of the CRM does, with a human decision. Consents are written only
 * when the file has an explicit consent column.
 */
import { Prisma } from '@hm/database';
import { CONSENT_PURPOSES, type ConsentPurpose } from '@hm/shared';
import { addConsent, currentConsents } from '../../guests/consents.js';
import { decryptIdNumber } from '../../guests/crypto.js';
import { guestInput } from '../../guests/schemas.js';
import { createGuest, updateGuest } from '../../guests/service.js';
import { asTx } from '../../guests/alerts.js';
import { formatDay } from '../../property/common.js';
import type { RCtx } from '../../reservations/context.js';
import { changedFields, lookupRef, readValues, recordRef } from '../read.js';
import { newPlan, issue, issuesOfZod, type DuplicateHit, type Handler, type RowPlan } from '../types.js';

const NAME_THRESHOLD = 0.7;

export interface GuestCandidate {
  email?: string | undefined;
  phone?: string | undefined;
  firstName: string;
  lastName: string;
  birthDate?: string | undefined;
}

const digits = (s: string) => s.replace(/\D/g, '');
/** Same rule as the SQL `hm_norm_phone` for the in-file comparison. */
export function normPhone(p: string | undefined): string | null {
  if (!p) return null;
  const d = digits(p);
  if (/^(00)?228\d{8}$/.test(d)) return d.slice(-8);
  if (/^\d{8}$/.test(d)) return d;
  if (/^00\d{8,15}$/.test(d)) return d.slice(2);
  if (/^\d{9,15}$/.test(d)) return d;
  return null;
}

/** Existing guests that look like the candidate (L9 duplicate rules). */
export async function findGuestMatches(
  ctx: RCtx,
  c: GuestCandidate,
  excludeId?: string | null,
): Promise<DuplicateHit[]> {
  const name = `${c.firstName} ${c.lastName}`.toLowerCase();
  const rows = await ctx.db.$queryRaw<
    { id: string; first_name: string; last_name: string; same_email: boolean; same_phone: boolean; sim: number }[]
  >(Prisma.sql`
    SELECT g.id::text AS id, g.first_name, g.last_name,
           (${c.email ?? null}::text IS NOT NULL AND coalesce(g.email, '') <> '' AND lower(g.email) = ${c.email ?? null}::text) AS same_email,
           (${c.phone ?? null}::text IS NOT NULL AND hm_norm_phone(${c.phone ?? null}::text) IS NOT NULL
              AND hm_norm_phone(g.phone) = hm_norm_phone(${c.phone ?? null}::text)) AS same_phone,
           similarity(lower(g.first_name || ' ' || g.last_name), ${name}) AS sim
      FROM guests g
     WHERE g.deleted_at IS NULL AND g.anonymized_at IS NULL
       ${excludeId ? Prisma.sql`AND g.id <> ${excludeId}::uuid` : Prisma.empty}
       AND (
         (${c.email ?? null}::text IS NOT NULL AND coalesce(g.email, '') <> '' AND lower(g.email) = ${c.email ?? null}::text)
         OR (${c.phone ?? null}::text IS NOT NULL AND hm_norm_phone(${c.phone ?? null}::text) IS NOT NULL
             AND hm_norm_phone(g.phone) = hm_norm_phone(${c.phone ?? null}::text))
         OR (g.last_name % ${c.lastName}
             AND similarity(lower(g.first_name || ' ' || g.last_name), ${name}) >= ${NAME_THRESHOLD}
             AND (g.birth_date IS NULL OR ${c.birthDate ?? null}::date IS NULL OR g.birth_date = ${c.birthDate ?? null}::date))
       )
     ORDER BY same_email DESC, same_phone DESC, sim DESC, g.id
     LIMIT 5`);
  return rows.map((r) => ({
    id: r.id,
    label: `${r.first_name} ${r.last_name}`,
    reasons: [
      ...(r.same_email ? ['EMAIL'] : []),
      ...(r.same_phone ? ['PHONE'] : []),
      ...(r.sim >= NAME_THRESHOLD ? ['NAME'] : []),
    ],
  }));
}

/** Active guest behind an id (follows one or more merges). */
export async function resolveGuest(ctx: RCtx, id: string) {
  let cur: string | null = id;
  for (let i = 0; i < 5 && cur; i++) {
    const g: Awaited<ReturnType<typeof ctx.db.guest.findFirst>> = await ctx.db.guest.findFirst({
      where: { id: cur },
    });
    if (!g) return null;
    if (!g.deletedAt) return g;
    cur = g.mergedIntoId;
  }
  return null;
}

interface GuestState {
  /** Guests planned earlier in this pass (in-file duplicates). */
  seen: { email: string | null; phone: string | null; name: string; row: string }[];
}

const PURPOSE_FIELD: Record<string, ConsentPurpose> = {
  consentMarketing: 'MARKETING',
  consentProfiling: 'PROFILING',
};

export const guestsHandler: Handler<GuestState> = {
  entity: 'guests',
  prepare: () => Promise.resolve({ seen: [] }),

  async plan(ctx, raw, st, run) {
    const p = newPlan();
    readValues('guests', raw, p);
    const v = p.values;
    const input = {
      firstName: v.firstName,
      lastName: v.lastName,
      gender: v.gender,
      birthDate: v.birthDate,
      birthPlace: v.birthPlace,
      nationality: v.nationality,
      profession: v.profession,
      phone: v.phone,
      email: v.email,
      address: v.address,
      idDocType: v.idDocType,
      idDocNumber: v.idDocNumber,
      tags: v.tags,
      vip: v.vip,
      notes: v.notes,
    };
    const clearInput = Object.fromEntries(Object.entries(input).filter(([, x]) => x !== undefined));
    const parsed = guestInput.safeParse(clearInput);
    if (!parsed.success && !p.errors.length) p.errors.push(...issuesOfZod(parsed.error));
    if (p.errors.length || !parsed.success) return p;
    const data = parsed.data;
    const consents = Object.entries(PURPOSE_FIELD).flatMap(([field, purpose]) =>
      typeof v[field] === 'boolean' ? [{ purpose, granted: v[field] as boolean }] : [],
    );
    p.key = (v.externalRef as string | undefined) ?? null;

    // Known by its external key: update (or leave) instead of duplicating.
    const refId = await lookupRef(ctx, 'guests', v.externalRef as string | undefined);
    const existing = refId ? await resolveGuest(ctx, refId) : null;
    if (existing) {
      p.entityId = existing.id;
      if (existing.anonymizedAt) {
        p.errors.push(issue(null, 'GUEST_ANONYMIZED'));
        return p;
      }
      if (run.options.existing === 'SKIP') {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'EXISTS_LEFT_AS_IS'));
        return p;
      }
      const secret = ctx.services.config.JWT_ACCESS_SECRET;
      let plainId: string | null = null;
      if (existing.idDocNumberEnc) {
        try {
          plainId = decryptIdNumber(existing.idDocNumberEnc, secret);
        } catch {
          plainId = null;
        }
      }
      const patch = changedFields(
        {
          firstName: existing.firstName,
          lastName: existing.lastName,
          gender: existing.gender,
          birthDate: existing.birthDate ? formatDay(existing.birthDate) : null,
          birthPlace: existing.birthPlace,
          nationality: existing.nationality,
          profession: existing.profession,
          phone: existing.phone,
          email: existing.email,
          address: existing.address,
          idDocType: existing.idDocType,
          idDocNumber: plainId,
          tags: existing.tags,
          vip: existing.vip,
          notes: existing.notes,
        },
        data as Record<string, unknown>,
      );
      const current = consents.length ? await currentConsents(asTx(ctx.db), existing.id) : [];
      const consentChanges = consents.filter(
        (c) => current.find((x) => x.purpose === c.purpose)?.granted !== c.granted,
      );
      if (!Object.keys(patch).length && !consentChanges.length) {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'UNCHANGED'));
        return p;
      }
      p.action = 'UPDATE';
      p.data = { patch, consents: consentChanges };
      return p;
    }

    // New profile: look for a probable duplicate (L9). Never merged here.
    const candidate: GuestCandidate = {
      firstName: data.firstName,
      lastName: data.lastName,
      ...(data.email ? { email: data.email } : {}),
      ...(data.phone ? { phone: data.phone } : {}),
      ...(data.birthDate ? { birthDate: data.birthDate } : {}),
    };
    const hits = await findGuestMatches(ctx, candidate);
    const name = `${data.firstName} ${data.lastName}`.toLowerCase();
    const np = normPhone(data.phone ?? undefined);
    for (const s of st.seen) {
      const reasons = [
        ...(s.email && data.email && s.email === data.email ? ['EMAIL'] : []),
        ...(s.phone && np && s.phone === np ? ['PHONE'] : []),
        ...(s.name === name ? ['NAME'] : []),
      ];
      if (reasons.length) hits.push({ id: '', label: `${s.row}`, reasons });
    }
    st.seen.push({ email: data.email ?? null, phone: np, name, row: name });
    p.duplicates = hits;
    p.data = { input: data, consents };
    if (hits.length) {
      if (run.options.duplicates === 'SKIP') {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'DUPLICATE_SKIPPED', { count: hits.length }));
        return p;
      }
      p.warnings.push(issue(null, 'DUPLICATE_CREATED', { count: hits.length }));
    }
    return p;
  },

  async commit(ctx, p, _st, run) {
    const d = p.data as {
      input?: Parameters<typeof createGuest>[1];
      patch?: Record<string, unknown>;
      consents: { purpose: ConsentPurpose; granted: boolean }[];
    };
    const source = `import:${run.jobId.slice(0, 8)}`;
    const ext = p.values.externalRef as string | undefined;
    let id = p.entityId;
    let result: 'CREATED' | 'UPDATED' = 'UPDATED';
    if (p.action === 'UPDATE' && id) {
      if (d.patch && Object.keys(d.patch).length) await updateGuest(ctx, id, d.patch as never);
    } else {
      const g = await createGuest(ctx, d.input!);
      id = g.id;
      result = 'CREATED';
      await recordRef(ctx, 'guests', ext, id, run.jobId);
    }
    for (const c of d.consents) {
      if (!CONSENT_PURPOSES.includes(c.purpose)) continue;
      await addConsent(ctx, id!, { purpose: c.purpose, granted: c.granted, source });
    }
    return { result, entityId: id };
  },
};

export type { RowPlan };
