import type { Prisma, TransactionClient } from '@hm/database';
import { ALLERGY_PREFERENCE_KEY, allergyList } from '@hm/shared';
import { formatDay, must, parseDay } from '../property/common.js';
import {
  loadStayTaxes,
  parseNightPrices,
  stayAmounts,
  sumNights,
  type PricingData,
} from '../availability/pricing.js';
import type { PenaltyDto, ReservationDto } from './schemas.js';

/** Penalty stored in the `penalty_*` columns of a reservation (null when none). */
export function penaltyOf(r: {
  penaltyKind: 'CANCELLATION' | 'NO_SHOW' | null;
  penaltyAmount: bigint | null;
  penaltyComputedAmount: bigint | null;
  penaltyCurrency: string | null;
  penaltyWaived: boolean;
  penaltyBusinessDate: Date | null;
  penaltyLines: unknown;
}): PenaltyDto | null {
  if (!r.penaltyKind || r.penaltyAmount === null || !r.penaltyBusinessDate) return null;
  return {
    kind: r.penaltyKind,
    amount: Number(r.penaltyAmount),
    computedAmount: Number(r.penaltyComputedAmount ?? r.penaltyAmount),
    waived: r.penaltyWaived,
    currency: r.penaltyCurrency ?? 'XOF',
    businessDate: formatDay(r.penaltyBusinessDate),
    lines: (Array.isArray(r.penaltyLines) ? r.penaltyLines : []) as PenaltyDto['lines'],
  };
}

type BookerRow = NonNullable<ReservationRow['bookerGuest']>;

/** Booker summary with the CRM alerts (blacklist with reason, VIP, allergies — EX-44, EX-45). */
function toBooker(g: BookerRow): NonNullable<ReservationDto['booker']> {
  const { guestPreferences, ...rest } = g;
  return {
    ...rest,
    alerts: {
      blacklisted: g.isBlacklisted,
      vip: g.vip,
      allergies: allergyList(guestPreferences[0]?.value),
    },
  };
}

/** Columns written for a penalty (see `penaltyOf`). */
export function penaltyData(p: PenaltyDto) {
  return {
    penaltyKind: p.kind,
    penaltyAmount: BigInt(p.amount),
    penaltyComputedAmount: BigInt(p.computedAmount),
    penaltyCurrency: p.currency,
    penaltyWaived: p.waived,
    penaltyBusinessDate: parseDay(p.businessDate),
    penaltyLines: p.lines as unknown as Prisma.InputJsonValue,
  } satisfies Prisma.ReservationUncheckedUpdateInput;
}

export const reservationInclude = {
  allotmentOfGroup: { select: { id: true } },
  bookerGuest: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      phone: true,
      email: true,
      isBlacklisted: true,
      blacklistReason: true,
      vip: true,
      // EX-44: allergy alert travels with the dossier (one batched query, no N+1).
      guestPreferences: { where: { key: ALLERGY_PREFERENCE_KEY }, select: { value: true } },
    },
  },
  reservationRooms: {
    orderBy: [{ arrival: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    include: {
      room: { select: { number: true } },
      reservationGuests: {
        select: { guestId: true, isPrimary: true },
        orderBy: { createdAt: 'asc' },
      },
    },
  },
} satisfies Prisma.ReservationInclude;

export type ReservationRow = Prisma.ReservationGetPayload<{
  include: typeof reservationInclude;
}> & {
  /** Tax rules of the property, loaded with the dossier to price its total (see `stayAmounts`). */
  stayTaxes?: PricingData['taxes'];
};
export type ReservationRoomRow = ReservationRow['reservationRooms'][number];

export type RepoDb = Pick<TransactionClient, 'reservation'>;

export async function loadReservation(db: RepoDb, id: string): Promise<ReservationRow> {
  const row = must(
    await db.reservation.findUnique({ where: { id }, include: reservationInclude }),
    'Reservation',
  );
  const taxDb = db as unknown as Partial<Pick<TransactionClient, 'tax'>>;
  if (!taxDb.tax) return row;
  return {
    ...row,
    stayTaxes: await loadStayTaxes(taxDb as Pick<TransactionClient, 'tax'>, row.propertyId),
  };
}

/** Attaches the tax rules of each property to a page of dossiers (one query per property). */
export async function withStayTaxes(db: RepoDb, rows: ReservationRow[]): Promise<ReservationRow[]> {
  const taxDb = db as unknown as Partial<Pick<TransactionClient, 'tax'>>;
  if (!taxDb.tax) return rows;
  const byProperty = new Map<string, PricingData['taxes']>();
  for (const id of new Set(rows.map((r) => r.propertyId))) {
    byProperty.set(id, await loadStayTaxes(taxDb as Pick<TransactionClient, 'tax'>, id));
  }
  return rows.map((r) => ({ ...r, stayTaxes: byProperty.get(r.propertyId) ?? [] }));
}

export function toReservation(r: ReservationRow): ReservationDto {
  const rooms = r.reservationRooms.map((rr) => {
    const daily = parseNightPrices(rr.dailyPrices);
    return {
      id: rr.id,
      roomTypeId: rr.roomTypeId,
      roomId: rr.roomId,
      roomNumber: rr.room?.number ?? null,
      ratePlanId: rr.ratePlanId,
      arrival: formatDay(rr.arrival),
      departure: formatDay(rr.departure),
      adults: rr.adults,
      children: rr.children,
      status: rr.status,
      currency: rr.currency,
      dailyPrices: daily,
      total: sumNights(daily),
      guests: rr.reservationGuests,
    };
  });
  const active = rooms.filter((x) => x.status !== 'CANCELLED' && x.status !== 'NO_SHOW');
  const counted = active.length ? active : rooms;
  const amounts = stayAmounts(
    r.stayTaxes ?? [],
    counted.map((x) => ({ dailyPrices: x.dailyPrices, adults: x.adults, children: x.children })),
  );
  return {
    id: r.id,
    propertyId: r.propertyId,
    number: r.number,
    status: r.status,
    channel: r.channel,
    source: r.source,
    segment: r.segment,
    arrival: formatDay(r.arrival),
    departure: formatDay(r.departure),
    adults: r.adults,
    children: r.children,
    notes: r.notes,
    optionExpiresAt: r.optionExpiresAt?.toISOString() ?? null,
    confirmedAt: r.confirmedAt?.toISOString() ?? null,
    cancelledAt: r.cancelledAt?.toISOString() ?? null,
    cancelReason: r.cancelReason,
    groupId: r.groupId,
    companyId: r.companyId,
    isAllotment: !!r.allotmentOfGroup,
    booker: r.bookerGuest ? toBooker(r.bookerGuest) : null,
    currency: rooms[0]?.currency ?? 'XOF',
    roomTotal: counted.reduce((s, x) => s + x.total, 0),
    taxTotal: amounts.taxTotal,
    total: amounts.total,
    penalty: penaltyOf(r),
    customFields: (r.customFields ?? {}) as Record<string, unknown>,
    rooms,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}
