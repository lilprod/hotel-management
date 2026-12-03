import type { z } from 'zod';
import { invalid, num, parseDay } from '../property/common.js';
import { i18nName, type Ctx } from './common.js';
import { moneyOf, specsOf } from './orders.js';
import type { salesQuery } from './schemas.js';

const SOLD = ['PAID', 'CHARGED_TO_ROOM'] as const;
const MAX_DAYS = 366;

interface Bucket {
  key: string;
  label: string;
  orders: number;
  covers: number;
  quantity: number;
  net: number;
  tax: number;
  total: number;
}

const bucket = (key: string, label: string): Bucket => ({
  key,
  label,
  orders: 0,
  covers: 0,
  quantity: 0,
  net: 0,
  tax: 0,
  total: 0,
});

function rangeOf(q: z.infer<typeof salesQuery>) {
  const from = parseDay(q.from);
  const to = parseDay(q.to);
  if (to < from) throw invalid('to', 'The end precedes the start', 'BAD_RANGE');
  if ((to.getTime() - from.getTime()) / 86_400_000 >= MAX_DAYS)
    throw invalid('to', `The range is limited to ${MAX_DAYS} days`, 'RANGE_TOO_LARGE');
  return { from, to };
}

/**
 * Sales of the restaurant outlets by business date (settled orders only): totals, per day,
 * outlet, category, waiter and payment mode. Amounts are tax-inclusive integers; room
 * charges are reported apart from the payment modes (`ROOM_CHARGE`).
 */
export async function salesReport(ctx: Ctx, q: z.infer<typeof salesQuery>) {
  const { from, to } = rangeOf(q);
  const orders = await ctx.db.order.findMany({
    where: {
      propertyId: q.propertyId,
      status: { in: [...SOLD] },
      businessDate: { gte: from, lte: to },
      ...(q.outletId ? { outletId: q.outletId } : {}),
    },
    include: {
      outlet: { select: { id: true, name: true } },
      waiter: { select: { id: true, name: true } },
      orderItems: {
        include: {
          menuItem: {
            select: { categoryId: true, category: { select: { id: true, nameI18n: true } } },
          },
        },
      },
    },
  });

  const specs = await specsOf(
    ctx.db,
    orders.flatMap((o) => o.orderItems),
  );
  const days = new Map<string, Bucket>();
  const outlets = new Map<string, Bucket>();
  const waiters = new Map<string, Bucket>();
  const categories = new Map<string, Bucket>();
  const total = bucket('total', 'total');
  const get = (m: Map<string, Bucket>, key: string, label: string) => {
    let b = m.get(key);
    if (!b) m.set(key, (b = bucket(key, label)));
    return b;
  };

  for (const o of orders) {
    const date = o.businessDate!.toISOString().slice(0, 10);
    const buckets = [
      total,
      get(days, date, date),
      get(outlets, o.outletId, o.outlet.name),
      get(waiters, o.waiterId ?? 'none', o.waiter?.name ?? ''),
    ];
    for (const b of buckets) {
      b.orders += 1;
      b.covers += o.covers ?? 0;
      b.total += num(o.total);
      b.net += num(o.subtotal);
      b.tax += num(o.taxTotal);
    }
    for (const i of o.orderItems) {
      if (i.status === 'VOID') continue;
      const m = moneyOf(i, specs);
      const cat = i.menuItem?.category;
      const c = get(categories, cat?.id ?? 'none', cat ? i18nName(cat.nameI18n) : '');
      c.quantity += i.qty;
      c.net += num(m.net);
      c.tax += num(m.tax);
      c.total += num(m.total);
      for (const b of [
        total,
        get(days, date, date),
        get(outlets, o.outletId, o.outlet.name),
        get(waiters, o.waiterId ?? 'none', o.waiter?.name ?? ''),
      ])
        b.quantity += i.qty;
    }
  }

  // Payment modes: what was collected on the order folios; room charges are listed apart.
  const folioIds = orders.flatMap((o) => (o.status === 'PAID' && o.folioId ? [o.folioId] : []));
  const payments = folioIds.length
    ? await ctx.db.folioPayment.findMany({
        where: {
          folioId: { in: folioIds },
          reversedAt: null,
          reversedById: null,
          amount: { gt: 0 },
        },
        select: { method: true, amount: true },
      })
    : [];
  const modes = new Map<string, { method: string; count: number; amount: number }>();
  for (const p of payments) {
    const m = modes.get(p.method) ?? { method: p.method, count: 0, amount: 0 };
    m.count += 1;
    m.amount += num(p.amount);
    modes.set(p.method, m);
  }
  const roomOrders = orders.filter((o) => o.status === 'CHARGED_TO_ROOM');
  if (roomOrders.length)
    modes.set('ROOM_CHARGE', {
      method: 'ROOM_CHARGE',
      count: roomOrders.length,
      amount: roomOrders.reduce((s, o) => s + num(o.total), 0),
    });

  const discounts = await adjustmentsSummary(ctx, q, from, to);
  const list = (m: Map<string, Bucket>) => [...m.values()].sort((a, b) => b.total - a.total);
  return {
    propertyId: q.propertyId,
    outletId: q.outletId ?? null,
    from: q.from,
    to: q.to,
    currency: 'XOF',
    totals: { ...total, averageTicket: total.orders ? Math.round(total.total / total.orders) : 0 },
    byDay: [...days.values()].sort((a, b) => a.key.localeCompare(b.key)),
    byOutlet: list(outlets),
    byCategory: list(categories),
    byWaiter: list(waiters),
    byPaymentMode: [...modes.values()].sort((a, b) => b.amount - a.amount),
    adjustments: discounts,
  };
}

async function adjustmentsSummary(ctx: Ctx, q: z.infer<typeof salesQuery>, from: Date, to: Date) {
  const rows = await ctx.db.orderAdjustment.findMany({
    where: {
      businessDate: { gte: from, lte: to },
      order: { propertyId: q.propertyId, ...(q.outletId ? { outletId: q.outletId } : {}) },
    },
    select: { kind: true, amount: true },
  });
  const out: Record<string, { count: number; amount: number }> = {};
  for (const r of rows) {
    const e = (out[r.kind] ??= { count: 0, amount: 0 });
    e.count += 1;
    e.amount += num(r.amount);
  }
  return out;
}

/** Detail of the discounts, offered items and cancellations (OP-54), newest first. */
export async function adjustmentsReport(ctx: Ctx, q: z.infer<typeof salesQuery>) {
  const { from, to } = rangeOf(q);
  const rows = await ctx.db.orderAdjustment.findMany({
    where: {
      businessDate: { gte: from, lte: to },
      order: { propertyId: q.propertyId, ...(q.outletId ? { outletId: q.outletId } : {}) },
    },
    include: {
      order: { select: { number: true, outlet: { select: { name: true } } } },
      orderItem: { select: { label: true, qty: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });
  const userIds = [...new Set(rows.flatMap((r) => (r.createdBy ? [r.createdBy] : [])))];
  const users = userIds.length
    ? await ctx.db.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true },
      })
    : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  const summary: Record<string, { count: number; amount: number }> = {};
  const items = rows.map((r) => {
    const e = (summary[r.kind] ??= { count: 0, amount: 0 });
    e.count += 1;
    e.amount += num(r.amount);
    return {
      id: r.id,
      kind: r.kind,
      amount: num(r.amount),
      percent: r.percent,
      reason: r.reason,
      businessDate: r.businessDate.toISOString().slice(0, 10),
      orderNumber: r.order.number,
      outletName: r.order.outlet.name,
      itemLabel: r.orderItem ? `${r.orderItem.qty} x ${r.orderItem.label}` : null,
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdBy,
      createdByName: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
    };
  });
  return { from: q.from, to: q.to, summary, items };
}
