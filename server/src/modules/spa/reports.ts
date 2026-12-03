/**
 * Spa & activities reports (OP-60 / OP-65): revenue by therapist, treatment and day, occupancy of
 * therapists (booked minutes / working minutes) and treatment rooms (booked minutes / opening
 * minutes, the opening of a day being the span of the therapists' hours that day). Revenue is
 * what was settled (room charge or payment) on the business dates of the period, gross amounts in
 * integer minor units; a reversed settlement does not count.
 */
import type { z } from 'zod';
import { invalid, num, parseDay } from '../property/common.js';
import { i18nName, loadProperty, therapistInclude, therapistName, type Ctx } from './common.js';
import type { reportQuery } from './schemas.js';
import { addDaysTo, localDayRange, weekdayOf } from './time.js';

type Q = z.infer<typeof reportQuery>;
const MAX_DAYS = 366;

function daysOf(from: string, to: string): string[] {
  const span = (parseDay(to).getTime() - parseDay(from).getTime()) / 86_400_000;
  if (span >= MAX_DAYS)
    throw invalid('to', `The range is limited to ${MAX_DAYS} days`, 'RANGE_TOO_LARGE');
  const out: string[] = [];
  for (let d = from; d <= to; d = addDaysTo(d, 1)) out.push(d);
  return out;
}

interface Bucket {
  id: string;
  name: string;
  count: number;
  revenue: bigint;
}
const add = (m: Map<string, Bucket>, id: string, name: string, amount: bigint) => {
  const b = m.get(id) ?? { id, name, count: 0, revenue: 0n };
  b.count += 1;
  b.revenue += amount;
  m.set(id, b);
};
const sorted = (m: Map<string, Bucket>) =>
  [...m.values()]
    .map((b) => ({ ...b, revenue: num(b.revenue) }))
    .sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name));

/** Settled spa revenue (treatments and fees) per therapist, treatment and business date. */
export async function spaRevenue(ctx: Ctx, q: Q) {
  const p = await loadProperty(ctx, q.propertyId);
  const days = daysOf(q.from, q.to);
  const rows = await ctx.db.appointment.findMany({
    where: {
      propertyId: p.id,
      businessDate: { gte: parseDay(q.from), lte: parseDay(q.to) },
      settlement: { in: ['ROOM', 'PAID'] },
      reversedAt: null,
    },
    include: {
      spaService: { select: { id: true, nameI18n: true } },
      therapist: { include: therapistInclude },
    },
  });
  const byTherapist = new Map<string, Bucket>();
  const byService = new Map<string, Bucket>();
  const byDay = new Map<string, bigint>(days.map((d) => [d, 0n]));
  let treatments = 0n;
  let fees = 0n;
  for (const a of rows) {
    const amount = a.status === 'COMPLETED' ? (a.price ?? 0n) : (a.feeAmount ?? 0n);
    if (a.status === 'COMPLETED') treatments += amount;
    else fees += amount;
    add(byTherapist, a.therapistId, therapistName(a.therapist), amount);
    add(byService, a.spaServiceId, i18nName(a.spaService.nameI18n), amount);
    const d = a.businessDate!.toISOString().slice(0, 10);
    byDay.set(d, (byDay.get(d) ?? 0n) + amount);
  }
  const completed = await ctx.db.appointment.count({
    where: {
      propertyId: p.id,
      status: 'COMPLETED',
      businessDate: { gte: parseDay(q.from), lte: parseDay(q.to) },
    },
  });
  return {
    from: q.from,
    to: q.to,
    currency: p.currency,
    total: num(treatments + fees),
    treatments: num(treatments),
    fees: num(fees),
    completed,
    byTherapist: sorted(byTherapist),
    byService: sorted(byService),
    byDay: [...byDay].map(([date, v]) => ({ date, revenue: num(v) })),
  };
}

const overlap = (a0: number, a1: number, b0: number, b1: number) =>
  Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** Occupancy of therapists and treatment rooms over the period (minutes and rate in percent). */
export async function spaOccupancy(ctx: Ctx, q: Q) {
  const p = await loadProperty(ctx, q.propertyId);
  const days = daysOf(q.from, q.to);
  const start = localDayRange(q.from, p.timezone).start;
  const end = localDayRange(q.to, p.timezone).end;
  const [therapists, rooms, appts] = await Promise.all([
    ctx.db.therapist.findMany({
      where: { isActive: true, OR: [{ propertyId: p.id }, { propertyId: null }] },
      include: therapistInclude,
      orderBy: { createdAt: 'asc' },
    }),
    ctx.db.treatmentRoom.findMany({
      where: { propertyId: p.id, isActive: true, deletedAt: null },
      orderBy: [{ sort: 'asc' }, { name: 'asc' }],
    }),
    ctx.db.appointment.findMany({
      where: {
        propertyId: p.id,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        startAt: { lt: end },
        endAt: { gt: start },
      },
      select: { therapistId: true, treatmentRoomId: true, startAt: true, endAt: true },
    }),
  ]);
  const s0 = start.getTime();
  const s1 = end.getTime();
  const minutesOf = (list: typeof appts) =>
    Math.round(
      list.reduce((s, a) => s + overlap(a.startAt.getTime(), a.endAt.getTime(), s0, s1), 0) /
        60_000,
    );
  const rate = (booked: number, available: number) =>
    available > 0 ? Math.round((booked / available) * 1000) / 10 : 0;

  let opening = 0;
  for (const d of days) {
    const wd = weekdayOf(d);
    const hours = therapists.flatMap((t) => t.hours.filter((h) => h.weekday === wd));
    if (hours.length)
      opening +=
        Math.max(...hours.map((h) => h.endMin)) - Math.min(...hours.map((h) => h.startMin));
  }
  const therapistRows = therapists.map((t) => {
    const available = days.reduce((s, d) => {
      const wd = weekdayOf(d);
      return (
        s + t.hours.filter((h) => h.weekday === wd).reduce((x, h) => x + h.endMin - h.startMin, 0)
      );
    }, 0);
    const booked = minutesOf(appts.filter((a) => a.therapistId === t.id));
    return {
      id: t.id,
      name: therapistName(t),
      availableMin: available,
      bookedMin: booked,
      rate: rate(booked, available),
    };
  });
  const roomRows = rooms.map((r) => {
    const booked = minutesOf(appts.filter((a) => a.treatmentRoomId === r.id));
    return {
      id: r.id,
      name: r.name,
      availableMin: opening,
      bookedMin: booked,
      rate: rate(booked, opening),
    };
  });
  const sum = (rows: { availableMin: number; bookedMin: number }[]) => {
    const a = rows.reduce((s, r) => s + r.availableMin, 0);
    const b = rows.reduce((s, r) => s + r.bookedMin, 0);
    return rate(b, a);
  };
  return {
    from: q.from,
    to: q.to,
    therapists: therapistRows,
    rooms: roomRows,
    therapistRate: sum(therapistRows),
    roomRate: sum(roomRows),
  };
}

/** Activities: participants and settled revenue per activity over the period. */
export async function activitiesReport(ctx: Ctx, q: Q) {
  const p = await loadProperty(ctx, q.propertyId);
  daysOf(q.from, q.to);
  const start = localDayRange(q.from, p.timezone).start;
  const end = localDayRange(q.to, p.timezone).end;
  const rows = await ctx.db.activityBooking.findMany({
    where: {
      status: { not: 'CANCELLED' },
      slot: { startAt: { gte: start, lt: end }, activity: { propertyId: p.id } },
    },
    include: { slot: { include: { activity: { select: { id: true, nameI18n: true } } } } },
  });
  const by = new Map<
    string,
    { id: string; name: string; bookings: number; participants: number; revenue: bigint }
  >();
  let revenue = 0n;
  let participants = 0;
  for (const b of rows) {
    const a = b.slot.activity;
    const r = by.get(a.id) ?? {
      id: a.id,
      name: i18nName(a.nameI18n),
      bookings: 0,
      participants: 0,
      revenue: 0n,
    };
    r.bookings += 1;
    r.participants += b.participants;
    participants += b.participants;
    if (b.settlement === 'ROOM' || b.settlement === 'PAID') {
      r.revenue += b.amount ?? 0n;
      revenue += b.amount ?? 0n;
    }
    by.set(a.id, r);
  }
  return {
    from: q.from,
    to: q.to,
    currency: p.currency,
    bookings: rows.length,
    participants,
    revenue: num(revenue),
    byActivity: [...by.values()]
      .map((r) => ({ ...r, revenue: num(r.revenue) }))
      .sort((a, b) => b.participants - a.participants || a.name.localeCompare(b.name)),
  };
}
