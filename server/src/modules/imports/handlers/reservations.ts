/**
 * Future reservations. One row = one reservation with one room line, status CONFIRMED, created by
 * the reservation engine (rate grid pricing, availability checked under lock against the
 * `unit_nights` constraint, audit, planning events) without any guest notification. The stay
 * folio is created, and an already paid deposit is recorded as a payment (isDeposit) with its
 * reference through the folio service. Never a past reservation (arrival before the business
 * date); a closed accounting month refuses a deposit dated in it. Idempotent by `externalRef`.
 */
import { AppError } from '../../../lib/errors.js';
import { addDays, nightsOf } from '../../availability/dates.js';
import { checkDemands, freeOn, loadInventory } from '../../availability/inventory.js';
import { isPeriodLocked, periodClosed } from '../../accounting/lock.js';
import { openSessionOf } from '../../cashier/service.js';
import { ensureRoomFolio, recordPayment } from '../../folio/index.js';
import { guestInput } from '../../guests/schemas.js';
import { quoteStay } from '../../rates/service.js';
import { createReservation, requireProperty, TX_OPTS, settingAt } from '../../reservations/service.js';
import { reservationSettings } from '../../reservations/settings.js';
import { Prisma } from '@hm/database';
import { fold } from '../normalize.js';
import { lookupRef, readValues, recordRef } from '../read.js';
import { issue, issuesOfError, issuesOfZod, newPlan, type Handler, type Issue, type RowPlan } from '../types.js';

type Method = 'MIXX' | 'MOOV_MONEY' | 'CASH' | 'CARD' | 'BANK_TRANSFER';

const METHODS: Record<string, Method> = {
  mixx: 'MIXX',
  'mixx by yas': 'MIXX',
  yas: 'MIXX',
  't money': 'MIXX',
  tmoney: 'MIXX',
  moov: 'MOOV_MONEY',
  'moov money': 'MOOV_MONEY',
  moov_money: 'MOOV_MONEY',
  flooz: 'MOOV_MONEY',
  cash: 'CASH',
  especes: 'CASH',
  espece: 'CASH',
  card: 'CARD',
  carte: 'CARD',
  cb: 'CARD',
  'bank transfer': 'BANK_TRANSFER',
  virement: 'BANK_TRANSFER',
  banque: 'BANK_TRANSFER',
  transfer: 'BANK_TRANSFER',
};

export const parseMethod = (raw: string): Method | null =>
  METHODS[fold(raw)] ?? METHODS[fold(raw).replace(/ /g, '_')] ?? null;

interface State {
  businessDate: string;
  allowance: number;
  types: Map<string, { id: string; name: string }>;
  plans: Map<string, string>;
  rooms: Map<string, { id: string; roomTypeId: string }>;
  /** Simulation overlay: nights taken by the rows already planned in this pass. */
  simRooms: Map<string, Set<string>>;
  simTypes: Map<string, number>;
}

interface Deposit {
  amount: number;
  method: Method;
  reference: string | null;
  date: string | null;
}

interface Data {
  guest: { id: string } | { input: Prisma.JsonObject };
  line: { roomTypeId: string; ratePlanId: string; roomId: string | null; adults: number; children: number };
  companyId: string | null;
  deposit: Deposit | null;
  depositOnly?: boolean;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** Existing guest with the same e-mail or the same normalised phone (never a fuzzy name match). */
async function exactGuest(
  ctx: Parameters<Handler['plan']>[0],
  email: string | undefined,
  phone: string | undefined,
): Promise<string | null> {
  if (!email && !phone) return null;
  const rows = await ctx.db.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT g.id::text AS id FROM guests g
     WHERE g.deleted_at IS NULL AND g.anonymized_at IS NULL
       AND ((${email ?? null}::text IS NOT NULL AND lower(g.email) = ${email ?? null}::text)
         OR (${phone ?? null}::text IS NOT NULL AND hm_norm_phone(${phone ?? null}::text) IS NOT NULL
             AND hm_norm_phone(g.phone) = hm_norm_phone(${phone ?? null}::text)))
     ORDER BY g.created_at, g.id LIMIT 1`);
  return rows[0]?.id ?? null;
}

export const reservationsHandler: Handler<State> = {
  entity: 'reservations',

  async prepare(ctx, run) {
    const propertyId = run.propertyId;
    if (!propertyId) throw new AppError('BAD_REQUEST', undefined, { detail: 'A property is required' });
    const prop = await requireProperty(ctx, propertyId);
    const [types, plans, rooms, allowance] = await Promise.all([
      ctx.db.roomType.findMany({ where: { propertyId, deletedAt: null, isActive: true } }),
      ctx.db.ratePlan.findMany({ where: { propertyId, deletedAt: null, isActive: true } }),
      ctx.db.room.findMany({ where: { propertyId, deletedAt: null, isActive: true } }),
      settingAt(ctx, reservationSettings.overbookingAllowance, propertyId),
    ]);
    return {
      businessDate: prop.businessDate,
      allowance,
      types: new Map(types.map((t) => [t.code.toLowerCase(), { id: t.id, name: t.name }])),
      plans: new Map(plans.map((x) => [x.code.toLowerCase(), x.id])),
      rooms: new Map(rooms.map((r) => [r.number.toLowerCase(), { id: r.id, roomTypeId: r.roomTypeId }])),
      simRooms: new Map(),
      simTypes: new Map(),
    };
  },

  async plan(ctx, raw, st, run) {
    const propertyId = run.propertyId!;
    const p = newPlan();
    readValues('reservations', raw, p);
    const v = p.values;
    const ref = v.externalRef as string | undefined;
    p.key = ref ?? null;
    if (p.errors.length) return p;

    const arrival = v.arrival as string;
    const departure = v.departure as string;
    if (arrival < st.businessDate) {
      p.errors.push(issue('arrival', 'RESERVATION_PAST', { businessDate: st.businessDate }));
      return p;
    }
    if (departure <= arrival) {
      p.errors.push(issue('departure', 'DEPARTURE_BEFORE_ARRIVAL'));
      return p;
    }
    if (nightsOf(arrival, departure).length > 365) {
      p.errors.push(issue('departure', 'STAY_TOO_LONG'));
      return p;
    }

    // An already imported reservation is never written twice (idempotence by external key).
    const refId = await lookupRef(ctx, 'reservations', ref);
    const known = refId
      ? await ctx.db.reservation.findFirst({ where: { id: refId }, select: { id: true, number: true } })
      : null;

    const type = st.types.get(String(v.roomType).toLowerCase());
    if (!type) p.errors.push(issue('roomType', 'ROOM_TYPE_UNKNOWN', { value: String(v.roomType) }));
    const planId = st.plans.get(String(v.ratePlan).toLowerCase());
    if (!planId) p.errors.push(issue('ratePlan', 'RATE_PLAN_UNKNOWN', { value: String(v.ratePlan) }));
    let roomId: string | null = null;
    if (v.room !== undefined) {
      const room = st.rooms.get(String(v.room).toLowerCase());
      if (!room) p.errors.push(issue('room', 'ROOM_UNKNOWN', { value: String(v.room) }));
      else if (type && room.roomTypeId !== type.id) p.errors.push(issue('room', 'ROOM_TYPE_MISMATCH', { value: String(v.room) }));
      else roomId = room.id;
    }
    const adults = Number(v.adults ?? 1);
    const children = Number(v.children ?? 0);
    if (adults < 1 || adults > 20) p.errors.push(issue('adults', 'INTEGER_RANGE', { value: adults, min: 1, max: 20 }));

    let companyId: string | null = null;
    if (v.company !== undefined) {
      const c = await ctx.db.company.findFirst({
        where: {
          deletedAt: null,
          OR: [
            { taxId: { equals: String(v.company), mode: 'insensitive' } },
            { name: { equals: String(v.company), mode: 'insensitive' } },
          ],
        },
        select: { id: true },
      });
      if (!c) p.errors.push(issue('company', 'COMPANY_UNKNOWN', { value: String(v.company) }));
      else companyId = c.id;
    }

    // Deposit already paid: amount, method and reference (+ optional date).
    let deposit: Deposit | null = null;
    const amount = v.depositAmount as number | undefined;
    if (amount !== undefined && amount > 0) {
      const method = v.depositMethod !== undefined ? parseMethod(String(v.depositMethod)) : null;
      if (!method) p.errors.push(issue('depositMethod', v.depositMethod === undefined ? 'REQUIRED' : 'METHOD_UNKNOWN', { value: String(v.depositMethod ?? '') }));
      const reference = (v.depositReference as string | undefined) ?? null;
      if (method && method !== 'CASH' && !reference) p.errors.push(issue('depositReference', 'REQUIRED'));
      const date = (v.depositDate as string | undefined) ?? null;
      if (date && date > st.businessDate) p.errors.push(issue('depositDate', 'DEPOSIT_DATE_FUTURE', { businessDate: st.businessDate }));
      if (method) {
        deposit = { amount, method, reference, date };
        // L22: no payment dated in a closed accounting month (the payment is posted on the open day).
        for (const d of new Set([date, st.businessDate].filter((x): x is string => !!x))) {
          if (await isPeriodLocked(ctx.db, propertyId, d)) {
            const f = periodClosed(d);
            p.errors.push(issue(d === date ? 'depositDate' : 'depositAmount', 'PERIOD_CLOSED', { date: d, period: String(f.meta?.period ?? d.slice(0, 7)) }));
            break;
          }
        }
        if (method === 'CASH' && !(await openSessionOf(ctx.db as never, ctx.userId, propertyId)))
          p.errors.push(issue('depositMethod', 'NO_CASH_SESSION'));
        if (reference && method !== 'CASH') {
          const used = await ctx.db.folioPayment.findFirst({
            where: { method, reference, status: { not: 'REVERSED' }, amount: { gt: 0n } },
            select: { id: true, folio: { select: { reservationId: true } } },
          });
          if (used && used.folio.reservationId !== known?.id)
            p.errors.push(issue('depositReference', 'DEPOSIT_REFERENCE_USED', { value: reference }));
          else if (used) deposit = null; // this very deposit is already recorded on this reservation
        }
      }
    } else if (v.depositMethod !== undefined || v.depositReference !== undefined || v.depositDate !== undefined)
      p.warnings.push(issue('depositAmount', 'DEPOSIT_IGNORED'));
    if (p.errors.length) return p;

    if (known) {
      p.entityId = known.id;
      if (deposit && run.options.existing === 'UPDATE') {
        p.action = 'UPDATE';
        p.data = { depositOnly: true, deposit } satisfies Partial<Data>;
        p.warnings.push(issue(null, 'ALREADY_IMPORTED_DEPOSIT', { number: known.number }));
        return p;
      }
      p.action = 'SKIP';
      p.warnings.push(issue(null, 'ALREADY_IMPORTED', { number: known.number }));
      return p;
    }

    // Booker: the guest with the same e-mail / phone, otherwise a new profile.
    const email = v.guestEmail as string | undefined;
    const phone = v.guestPhone as string | undefined;
    let guest: Data['guest'];
    const gid = await exactGuest(ctx, email, phone);
    if (gid) {
      guest = { id: gid };
      p.warnings.push(issue('guestLastName', 'GUEST_MATCHED'));
    } else {
      const parsed = guestInput.safeParse({
        firstName: v.guestFirstName,
        lastName: v.guestLastName,
        ...(phone ? { phone } : {}),
        ...(email ? { email } : {}),
      });
      if (!parsed.success) {
        p.errors.push(...issuesOfZod(parsed.error, { firstName: 'guestFirstName', lastName: 'guestLastName', phone: 'guestPhone', email: 'guestEmail' }));
        return p;
      }
      guest = { input: parsed.data as unknown as Prisma.JsonObject };
    }

    // Price (rate grid) and availability, read-only. The engine re-checks both under lock.
    try {
      const q = await quoteStay(ctx, {
        propertyId,
        roomTypeId: type!.id,
        ratePlanId: planId!,
        arrival,
        departure,
        adults,
        children,
      });
      p.warnings.push(issue(null, 'PRICE_ESTIMATE', { total: q.total, currency: q.currency }));
    } catch (e) {
      p.errors.push(...issuesOfError(e).map((i) => ({ ...i, field: i.field === 'arrival' || i.field === 'departure' ? i.field : 'ratePlan' })));
      return p;
    }
    const inv = await loadInventory(ctx.db, { propertyId, from: arrival, to: departure, roomTypeIds: [type!.id], allowance: st.allowance });
    const { short, clashes } = checkDemands(inv, [{ roomTypeId: type!.id, arrival, departure, roomId }]);
    if (clashes.length) {
      p.errors.push(issue('room', 'ROOM_UNAVAILABLE', { date: clashes[0]!.date, reason: clashes[0]!.reason }));
      return p;
    }
    if (short.length) {
      p.errors.push(issue('roomType', 'NO_AVAILABILITY', { date: short[0]!.date }));
      return p;
    }
    if (run.simulate) {
      // Rows of the same file compete for the same nights.
      const nights = nightsOf(arrival, departure);
      if (roomId) {
        const taken = st.simRooms.get(roomId) ?? new Set<string>();
        const clash = nights.find((n) => taken.has(n));
        if (clash) {
          p.errors.push(issue('room', 'ROOM_CONFLICT_IN_FILE', { date: clash }));
          return p;
        }
        for (const n of nights) taken.add(n);
        st.simRooms.set(roomId, taken);
      }
      const lack = nights.find((n) => freeOn(inv, type!.id, n) - (st.simTypes.get(`${type!.id}|${n}`) ?? 0) < 1);
      if (lack) {
        p.errors.push(issue('roomType', 'NO_AVAILABILITY', { date: lack }));
        return p;
      }
      for (const n of nights) st.simTypes.set(`${type!.id}|${n}`, (st.simTypes.get(`${type!.id}|${n}`) ?? 0) + 1);
    }
    p.data = {
      guest,
      line: { roomTypeId: type!.id, ratePlanId: planId!, roomId, adults, children },
      companyId,
      deposit,
    } satisfies Data;
    return p;
  },

  async commit(ctx, p, st, run) {
    const d = p.data as Data & { deposit: Deposit | null };
    const propertyId = run.propertyId!;
    const ref = p.values.externalRef as string | undefined;
    const errors: Issue[] = [];
    const warnings: Issue[] = [];
    let reservationId = p.entityId;
    let result: 'CREATED' | 'UPDATED' = 'UPDATED';
    let firstLineId: string | null = null;

    if (!d.depositOnly) {
      const arrival = p.values.arrival as string;
      const departure = p.values.departure as string;
      const guest = 'id' in d.guest ? { id: d.guest.id } : (d.guest.input as never);
      const res = await createReservation(ctx, {
        propertyId,
        arrival,
        departure,
        guest,
        ...(d.companyId ? { companyId: d.companyId } : {}),
        rooms: [{ ...d.line, adults: d.line.adults, children: d.line.children }],
        status: 'CONFIRMED',
        channel: 'FRONT_DESK',
        ...(p.values.notes ? { notes: String(p.values.notes) } : {}),
        notifyGuest: false,
        joinWaitlistIfUnavailable: false,
      } as never);
      reservationId = res.reservation.id;
      firstLineId = res.reservation.rooms[0]?.id ?? null;
      result = 'CREATED';
      await recordRef(ctx, 'reservations', ref, reservationId, run.jobId);
      for (const w of res.warnings) warnings.push(issue(null, 'ENGINE_WARNING', { message: w.message }));
      p.entityId = reservationId;
    }
    if (!firstLineId && reservationId) {
      const rr = await ctx.db.reservationRoom.findFirst({ where: { reservationId }, orderBy: { id: 'asc' }, select: { id: true } });
      firstLineId = rr?.id ?? null;
    }

    // Stay folio, then the deposit already paid by the guest.
    if (firstLineId) {
      try {
        const folio = await ctx.db.$transaction((tx) => ensureRoomFolio(ctx, tx, firstLineId!), TX_OPTS);
        if (d.deposit) {
          await recordPayment(ctx, folio.id, {
            method: d.deposit.method,
            amount: d.deposit.amount,
            ...(d.deposit.reference ? { reference: d.deposit.reference } : {}),
            isDeposit: true,
          });
          if (d.deposit.date && d.deposit.date !== st.businessDate)
            warnings.push(issue('depositDate', 'DEPOSIT_POSTED_ON_OPEN_DAY', { date: d.deposit.date, businessDate: st.businessDate }));
        }
      } catch (e) {
        errors.push(...issuesOfError(e).map((i) => ({ ...i, field: i.field ?? 'depositAmount' })));
      }
    }
    return { result, entityId: reservationId, warnings, ...(errors.length ? { errors } : {}) };
  },
};

export type { RowPlan };
export { addDays, day };
