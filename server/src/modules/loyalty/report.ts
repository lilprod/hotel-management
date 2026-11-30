import { Prisma } from '@hm/database';
import type { z } from 'zod';
import { num } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import { TX_OPTS } from '../reservations/service.js';
import { activeProgram, type Tx } from './repository.js';

const dbOf = (ctx: RCtx): Tx => ctx.db as unknown as Tx;
import type { reportQuery } from './schemas.js';

const TYPES = ['EARN', 'REDEEM', 'EXPIRE', 'ADJUST', 'REVERSAL'] as const;
type Type = (typeof TYPES)[number];

/**
 * Accounting report of the loyalty liability (doc 07 §4): points in circulation and their value
 * (points × current point value), flows of the period per type (earned, redeemed, expired,
 * adjusted, reversed), the amount actually settled with points on folios, and a series per day or
 * month. Periods are calendar days in the tenant's time zone, `from` and `to` included.
 */
export async function loyaltyReport(ctx: RCtx, q: z.infer<typeof reportQuery>) {
  const tenant = await ctx.services.admin.tenant.findUnique({
    where: { id: ctx.tenantId },
    select: { timezone: true },
  });
  const tz = tenant?.timezone || 'UTC';
  const program = await activeProgram(dbOf(ctx));
  const value = program ? num(program.pointValue) : 0;
  const unit = q.groupBy === 'day' ? 'day' : 'month';
  const fmt = q.groupBy === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM';
  const start = Prisma.sql`((${q.from}::date)::timestamp AT TIME ZONE ${tz})`;
  const end = Prisma.sql`(((${q.to}::date + 1))::timestamp AT TIME ZONE ${tz})`;

  const { flows, series, redeemed, outstanding, byTier } = await ctx.db.$transaction(async (tx) => {
    const flows = await tx.$queryRaw<{ type: Type; points: bigint; count: bigint }[]>`
      SELECT type::text AS type, COALESCE(SUM(points), 0)::bigint AS points, COUNT(*)::bigint AS count
        FROM loyalty_transactions
       WHERE created_at >= ${start} AND created_at < ${end}
       GROUP BY type`;
    const series = await tx.$queryRaw<{ period: string; type: Type; points: bigint }[]>`
      SELECT to_char(date_trunc(${unit}, created_at AT TIME ZONE ${tz}), ${fmt}) AS period,
             type::text AS type, COALESCE(SUM(points), 0)::bigint AS points
        FROM loyalty_transactions
       WHERE created_at >= ${start} AND created_at < ${end}
       GROUP BY 1, 2 ORDER BY 1`;
    const [redeemed] = await tx.$queryRaw<{ amount: bigint }[]>`
      SELECT COALESCE(SUM(amount), 0)::bigint AS amount
        FROM folio_payments
       WHERE method = 'LOYALTY_POINTS' AND status IN ('CONFIRMED', 'REVERSED')
         AND created_at >= ${start} AND created_at < ${end}`;
    const where = program ? { programId: program.id } : { id: { in: [] as string[] } };
    const outstanding = await tx.loyaltyAccount.aggregate({
      where,
      _sum: { balance: true },
      _count: { _all: true },
    });
    const byTier = await tx.loyaltyAccount.groupBy({
      by: ['tierId'],
      where,
      _sum: { balance: true },
      _count: { _all: true },
    });
    return { flows, series, redeemed, outstanding, byTier };
  }, TX_OPTS);

  const totals = Object.fromEntries(
    TYPES.map((t) => {
      const f = flows.find((x) => x.type === t);
      const points = f ? num(f.points) : 0;
      return [t, { points, value: points * value, count: f ? num(f.count) : 0 }];
    }),
  ) as Record<Type, { points: number; value: number; count: number }>;
  const periods = new Map<
    string,
    {
      period: string;
      earned: number;
      redeemed: number;
      expired: number;
      adjusted: number;
      reversed: number;
    }
  >();
  const key: Record<Type, 'earned' | 'redeemed' | 'expired' | 'adjusted' | 'reversed'> = {
    EARN: 'earned',
    REDEEM: 'redeemed',
    EXPIRE: 'expired',
    ADJUST: 'adjusted',
    REVERSAL: 'reversed',
  };
  for (const s of series) {
    const row = periods.get(s.period) ?? {
      period: s.period,
      earned: 0,
      redeemed: 0,
      expired: 0,
      adjusted: 0,
      reversed: 0,
    };
    row[key[s.type]] += num(s.points);
    periods.set(s.period, row);
  }
  const tiers = program?.loyaltyTiers ?? [];
  const points = outstanding._sum.balance ?? 0;
  return {
    program: program
      ? { id: program.id, name: program.name, currency: program.currency, pointValue: value }
      : null,
    from: q.from,
    to: q.to,
    timezone: tz,
    outstanding: { points, value: points * value, accounts: outstanding._count._all },
    totals,
    redeemedAmount: num(redeemed?.amount ?? 0n),
    series: [...periods.values()],
    byTier: byTier
      .map((b) => ({
        tierId: b.tierId,
        name: tiers.find((t) => t.id === b.tierId)?.name ?? null,
        accounts: b._count._all,
        points: b._sum.balance ?? 0,
      }))
      .sort((a, b) => b.points - a.points),
  };
}
