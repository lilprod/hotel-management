import { Prisma } from '@hm/database';
import { CONSENT_PURPOSES } from '@hm/shared';
import type { z } from 'zod';
import { asTx } from './alerts.js';
import { conflict, formatDay } from '../property/common.js';
import { now, type RCtx } from '../reservations/context.js';
import { decryptIdNumber } from './crypto.js';
import { crmSettings } from './settings.js';
import type { retentionQuery } from './schemas.js';
import { allergiesOf, requireGuest, toGuest } from './service.js';
import { fileScanDeps } from '../security/file-scan.js';

const ACTIVE = ['PENDING', 'CONFIRMED', 'CHECKED_IN'] as const;

/** BigInt → number, Decimal / Date → string: the export is plain JSON. */
function jsonSafe<T>(value: T): unknown {
  return JSON.parse(
    JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? Number(v) : v)),
  );
}

/**
 * `GET /guests/:id/export` — everything held about a guest as JSON (right of access, OP-33,
 * loi 2019-014): identity (document number in clear), contacts, preferences, journal, consent
 * history, stays, police records, folios, invoices, loyalty, portal account. Restricted to
 * `guests.export` (a sensitive permission) and audited; the audit entry never holds the data.
 */
export async function exportGuest(ctx: RCtx, guestId: string) {
  // A merged-away profile is exported through its target; an anonymized one holds no personal data.
  const g = await requireGuest(ctx, guestId);
  const chain = await chainIds(ctx, guestId);
  const byGuest = { guestId: { in: chain } };
  const [
    preferences,
    communications,
    consents,
    reservations,
    policeRecords,
    loyaltyAccounts,
    portalAccount,
    waitlist,
    requests,
    bookingRequests,
    dataRequests,
    contactMessages,
  ] = await Promise.all([
    ctx.db.guestPreference.findMany({ where: byGuest, orderBy: { key: 'asc' } }),
    ctx.db.communication.findMany({
      where: byGuest,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    ctx.db.consent.findMany({ where: byGuest, orderBy: [{ at: 'asc' }, { id: 'asc' }] }),
    ctx.db.reservation.findMany({
      where: {
        OR: [
          { bookerGuestId: { in: chain } },
          {
            reservationRooms: { some: { reservationGuests: { some: { guestId: { in: chain } } } } },
          },
        ],
      },
      include: {
        reservationRooms: {
          include: { reservationGuests: { select: { guestId: true, isPrimary: true } } },
        },
      },
      orderBy: [{ arrival: 'asc' }, { id: 'asc' }],
    }),
    ctx.db.policeRecord.findMany({
      where: byGuest,
      orderBy: [{ businessDate: 'asc' }, { id: 'asc' }],
    }),
    ctx.db.loyaltyAccount.findMany({
      where: byGuest,
      include: { loyaltyTransactions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
    }),
    ctx.db.guestAccount.findMany({
      where: byGuest,
      select: {
        id: true,
        email: true,
        locale: true,
        emailVerifiedAt: true,
        lastLoginAt: true,
        isActive: true,
        createdAt: true,
      },
    }),
    ctx.db.waitlistEntry.findMany({ where: byGuest }),
    ctx.db.guestRequest.findMany({ where: byGuest }),
    // Stay requests of the portal: linked to the profile, or sent with its e-mail address.
    ctx.db.bookingRequest.findMany({
      where: {
        OR: [
          byGuest,
          ...(g.email ? [{ email: { equals: g.email, mode: 'insensitive' as const } }] : []),
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    ctx.db.guestDataRequest.findMany({
      where: byGuest,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    // Messages of the storefront contact form: linked to the profile, or sent with its e-mail.
    ctx.db.contactMessage.findMany({
      where: {
        OR: [
          byGuest,
          ...(g.email ? [{ email: { equals: g.email, mode: 'insensitive' as const } }] : []),
        ],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  ]);
  const reservationIds = reservations.map((r) => r.id);
  const folios = reservationIds.length
    ? await ctx.db.folio.findMany({
        where: { reservationId: { in: reservationIds } },
        include: {
          folioLines: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
          folioPayments: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
          invoices: {
            select: {
              id: true,
              number: true,
              kind: true,
              issueDate: true,
              currency: true,
              subtotal: true,
              taxTotal: true,
              total: true,
              status: true,
              customerSnapshot: true,
            },
          },
        },
        orderBy: [{ number: 'asc' }],
      })
    : [];
  const secret = ctx.services.cipher;
  let idDocNumber: string | null = null;
  if (g.idDocNumberEnc) {
    try {
      idDocNumber = decryptIdNumber(g.idDocNumberEnc, secret);
    } catch {
      idDocNumber = null;
    }
  }
  const { idDocNumberEnc: _enc, ...identity } = g;
  void _enc;
  const doc = {
    exportedAt: now().toISOString(),
    format: 'hotel-management/guest-export@1',
    guest: { ...identity, idDocNumber },
    preferences,
    communications,
    consents,
    reservations,
    policeRecords,
    folios,
    loyaltyAccounts,
    portalAccount,
    waitlist,
    requests,
    bookingRequests,
    dataRequests,
    contactMessages,
  };
  await ctx.audit({
    action: 'guest.export',
    entity: 'guest',
    entityId: guestId,
    after: {
      sections: {
        communications: communications.length,
        consents: consents.length,
        reservations: reservations.length,
        policeRecords: policeRecords.length,
        folios: folios.length,
        bookingRequests: bookingRequests.length,
        dataRequests: dataRequests.length,
        contactMessages: contactMessages.length,
      },
    },
  });
  return jsonSafe(doc);
}

/** The guest and every profile merged into it (directly or through a chain of merges). */
async function chainIds(ctx: RCtx, guestId: string): Promise<string[]> {
  const rows = await ctx.db.$queryRaw<{ id: string }[]>(Prisma.sql`
    WITH RECURSIVE chain AS (
      SELECT id FROM guests WHERE id = ${guestId}::uuid
      UNION ALL
      SELECT g.id FROM guests g JOIN chain c ON g.merged_into_id = c.id
    ) SELECT id::text AS id FROM chain`);
  return rows.map((r) => r.id);
}

/**
 * `POST /guests/:id/anonymize` — irreversible (OP-33, droit à l'effacement). Replaces identity,
 * contacts and identity document, deletes preferences, redacts the journal and the portal account,
 * and withdraws every consent. Kept on purpose: invoices / folios (financial documents, customer
 * snapshot included), the police register and its legal snapshot, the reservations and the consent
 * history. Refused while the guest has a pending, confirmed or in-house reservation. Profiles merged
 * into this one are anonymized with it.
 */
export async function anonymizeGuest(ctx: RCtx, guestId: string) {
  const g = await requireGuest(ctx, guestId);
  if (g.anonymizedAt) throw conflict('Guest already anonymized', { reason: 'ALREADY_ANONYMIZED' });
  const at = now();
  const chain = await chainIds(ctx, guestId);
  // Contact data captured before it is erased: stay requests sent with the same address.
  const emails = (
    await ctx.db.guest.findMany({ where: { id: { in: chain } }, select: { email: true } })
  ).flatMap((x) => (x.email ? [x.email] : []));
  const removedFiles: string[] = [];
  const row = await ctx.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM guests WHERE id = ${guestId}::uuid FOR UPDATE`;
    const active = await tx.reservation.findFirst({
      where: {
        status: { in: [...ACTIVE] },
        OR: [
          { bookerGuestId: { in: chain } },
          {
            reservationRooms: {
              some: {
                status: { in: [...ACTIVE] },
                reservationGuests: { some: { guestId: { in: chain } } },
              },
            },
          },
        ],
      },
      select: { number: true },
    });
    if (active)
      throw conflict('The guest has a pending, confirmed or in-house reservation', {
        reason: 'GUEST_HAS_ACTIVE_RESERVATION',
        reservation: active.number,
      });
    const idScans = await tx.guest.findMany({
      where: { id: { in: chain }, idDocFileId: { not: null } },
      select: { idDocFileId: true },
    });
    for (const id of chain)
      await tx.guest.update({
        where: { id },
        data: {
          firstName: 'Anonymisé',
          lastName: `Client ${id.slice(-8)}`,
          gender: null,
          birthDate: null,
          birthPlace: null,
          nationality: null,
          profession: null,
          phone: null,
          email: null,
          address: null,
          idDocType: null,
          idDocNumberEnc: null,
          idDocFileId: null,
          tags: [],
          notes: null,
          customFields: {},
          vip: false,
          isBlacklisted: false,
          blacklistReason: null,
          blacklistedAt: null,
          blacklistedBy: null,
          anonymizedAt: at,
        },
      });
    const byGuest = { guestId: { in: chain } };
    await tx.guestPreference.deleteMany({ where: byGuest });
    await tx.communication.updateMany({
      where: byGuest,
      data: { subject: null, body: '[anonymisé]' },
    });
    await tx.guestAccount.updateMany({
      where: byGuest,
      data: { passwordHash: null, isActive: false, emailVerifiedAt: null },
    });
    const accounts = await tx.guestAccount.findMany({ where: byGuest, select: { id: true } });
    for (const a of accounts)
      await tx.guestAccount.update({
        where: { id: a.id },
        data: { email: `anonymized+${a.id}@invalid.example` },
      });
    await tx.waitlistEntry.updateMany({ where: byGuest, data: { notes: null } });
    await tx.guestRequest.updateMany({ where: byGuest, data: { details: null } });
    // Free-text notes of the guest's own bookings (the reservation itself is kept).
    await tx.reservation.updateMany({
      where: { bookerGuestId: { in: chain } },
      data: { notes: null },
    });
    await tx.bookingRequest.updateMany({
      where: {
        OR: [
          byGuest,
          ...emails.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } })),
        ],
      },
      data: {
        firstName: '[anonymisé]',
        lastName: '[anonymisé]',
        email: 'anonymized@invalid.example',
        phone: null,
        message: null,
      },
    });
    await tx.contactMessage.updateMany({
      where: {
        OR: [
          byGuest,
          ...emails.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } })),
        ],
      },
      data: {
        name: '[anonymisé]',
        email: 'anonymized@invalid.example',
        phone: null,
        subject: '[anonymisé]',
        message: '[anonymisé]',
      },
    });
    await tx.guestDataRequest.updateMany({
      where: byGuest,
      data: { note: null, decisionNote: null },
    });
    // Identity document scans: the object is deleted after commit, the row loses its name.
    const scanIds = idScans.flatMap((x) => (x.idDocFileId ? [x.idDocFileId] : []));
    if (scanIds.length) {
      const files = await tx.file.findMany({
        where: { id: { in: scanIds } },
        select: { id: true, key: true },
      });
      await tx.file.updateMany({ where: { id: { in: scanIds } }, data: { originalName: null } });
      removedFiles.push(...files.map((f) => f.key));
    }
    await tx.consent.createMany({
      data: CONSENT_PURPOSES.map((purpose) => ({
        tenantId: ctx.tenantId,
        guestId,
        purpose,
        granted: false,
        source: 'anonymization',
      })),
    });
    return tx.guest.findUniqueOrThrow({ where: { id: guestId } });
  });
  for (const key of removedFiles)
    await fileScanDeps(ctx.services)
      .storage.delete(key)
      .catch((err: unknown) =>
        ctx.services.logger.warn('anonymization: file object not deleted', {
          err: (err as Error).message,
        }),
      );
  await ctx.audit({
    action: 'guest.anonymize',
    entity: 'guest',
    entityId: guestId,
    // No personal data in the trail: only what was done.
    after: { anonymizedAt: at.toISOString(), profiles: chain.length, files: removedFiles.length },
  });
  return toGuest(
    row,
    ctx.services.cipher,
    (await allergiesOf(asTx(ctx.db), [guestId])).get(guestId) ?? [],
  );
}

/**
 * `GET /guests/retention` — guests whose last activity (stay, journal entry, creation) is older
 * than the tenant's retention period (`crm.retention_months`) and who have no active reservation:
 * candidates for anonymization. Nothing is anonymized automatically.
 */
export async function retentionCandidates(ctx: RCtx, q: z.infer<typeof retentionQuery>) {
  const months = (await ctx.services.settings.get(crmSettings.retentionMonths as never, {
    tenantId: ctx.tenantId,
  })) as number;
  const cutoff = new Date(now());
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  const active = Prisma.raw(ACTIVE.map((s) => `'${s}'`).join(', '));
  const rows = await ctx.db.$queryRaw<
    { id: string; first_name: string; last_name: string; last_activity: Date }[]
  >(Prisma.sql`
    SELECT g.id::text AS id, g.first_name, g.last_name, la.last_activity
      FROM guests g
     CROSS JOIN LATERAL (
       SELECT GREATEST(
         g.created_at,
         (SELECT max(r.departure)::timestamptz FROM reservations r WHERE r.booker_guest_id = g.id),
         (SELECT max(rr.departure)::timestamptz FROM reservation_guests rg
            JOIN reservation_rooms rr ON rr.id = rg.reservation_room_id WHERE rg.guest_id = g.id),
         (SELECT max(c.created_at) FROM communications c WHERE c.guest_id = g.id)
       ) AS last_activity) la
     WHERE g.deleted_at IS NULL AND g.anonymized_at IS NULL
       AND la.last_activity < ${cutoff}
       AND NOT EXISTS (SELECT 1 FROM reservations r
                        WHERE r.booker_guest_id = g.id AND r.status IN (${active}))
       AND NOT EXISTS (SELECT 1 FROM reservation_guests rg
                         JOIN reservation_rooms rr ON rr.id = rg.reservation_room_id
                        WHERE rg.guest_id = g.id AND rr.status IN (${active}))
     ORDER BY la.last_activity ASC, g.id
     LIMIT ${q.limit}`);
  return {
    retentionMonths: months,
    cutoff: formatDay(cutoff),
    items: rows.map((r) => ({
      id: r.id,
      name: `${r.last_name.toUpperCase()} ${r.first_name}`,
      lastActivityAt: r.last_activity.toISOString(),
    })),
  };
}
