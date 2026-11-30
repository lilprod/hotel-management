import { Prisma } from '@hm/database';
import type { z } from 'zod';
import { PermissionService } from '../../core/permissions.js';
import { conflict, formatDay, invalid, must, num, toPage } from '../property/common.js';
import type { RCtx } from '../reservations/context.js';
import type {
  CompanyDto,
  createCompanyBody,
  listCompaniesQuery,
  listCompanyReservationsQuery,
  updateCompanyBody,
} from './schemas.js';

type Row = Prisma.CompanyGetPayload<{ include: { ratePlan: { select: { name: true } } } }>;
const ACTIVE = ['PENDING', 'CONFIRMED', 'CHECKED_IN'] as const;
const include = { ratePlan: { select: { name: true } } } satisfies Prisma.CompanyInclude;

/** Balances of the city-ledger accounts are finance data: `city_ledger.read` only. */
const seesLedger = (ctx: RCtx) => PermissionService.allows(ctx.grants, 'city_ledger.read');

function toCompany(c: Row, balance: number | null): CompanyDto {
  return {
    id: c.id,
    name: c.name,
    taxId: c.taxId,
    address: c.address,
    contact: (c.contact ?? null) as CompanyDto['contact'],
    creditLimit: c.creditLimit === null ? null : num(c.creditLimit),
    currency: c.currency,
    ratePlanId: c.ratePlanId,
    ratePlanName: c.ratePlan?.name ?? null,
    conditions: c.conditions,
    paymentTermsDays: c.paymentTermsDays,
    balance,
    createdAt: c.createdAt.toISOString(),
  };
}

/** Open balance per company (sum of its city-ledger folios), one query for the whole page. */
async function balances(ctx: RCtx, ids: string[]): Promise<Map<string, number> | null> {
  if (!seesLedger(ctx)) return null;
  const rows = ids.length
    ? await ctx.db.folio.groupBy({
        by: ['companyId'],
        where: { kind: 'COMPANY', companyId: { in: ids } },
        _sum: { balance: true },
      })
    : [];
  return new Map(
    rows.flatMap((r) => (r.companyId ? [[r.companyId, num(r._sum.balance ?? 0n)] as const] : [])),
  );
}

async function loadCompany(ctx: RCtx, id: string): Promise<Row> {
  return must(
    await ctx.db.company.findFirst({ where: { id, deletedAt: null }, include }),
    'Company',
  );
}

async function checkRatePlan(ctx: RCtx, ratePlanId: string | null | undefined, companyId?: string) {
  if (!ratePlanId) return;
  const rp = await ctx.db.ratePlan.findFirst({
    where: { id: ratePlanId, deletedAt: null },
    select: { companyId: true },
  });
  if (!rp) throw invalid('ratePlanId', 'Unknown rate plan');
  if (rp.companyId && rp.companyId !== companyId)
    throw invalid('ratePlanId', 'This rate plan is dedicated to another company');
}

async function assertTaxIdFree(ctx: RCtx, taxId: string | null | undefined, exceptId?: string) {
  if (!taxId) return;
  const dup = await ctx.db.company.findFirst({
    where: {
      taxId: { equals: taxId, mode: 'insensitive' },
      deletedAt: null,
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { id: true },
  });
  if (dup)
    throw conflict('A company with this tax id already exists', {
      reason: 'COMPANY_EXISTS',
      companyId: dup.id,
    });
}

export async function listCompanies(ctx: RCtx, q: z.infer<typeof listCompaniesQuery>) {
  const rows = await ctx.db.company.findMany({
    where: {
      deletedAt: null,
      ...(q.search
        ? {
            OR: [
              { name: { contains: q.search, mode: 'insensitive' as const } },
              { taxId: { contains: q.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    },
    include,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = toPage(rows, q.limit);
  const bal = await balances(
    ctx,
    page.items.map((c) => c.id),
  );
  return {
    items: page.items.map((c) => toCompany(c, bal ? (bal.get(c.id) ?? 0) : null)),
    nextCursor: page.nextCursor,
  };
}

export async function createCompany(ctx: RCtx, input: z.infer<typeof createCompanyBody>) {
  await assertTaxIdFree(ctx, input.taxId);
  await checkRatePlan(ctx, input.ratePlanId);
  const row = await ctx.db.company.create({
    data: {
      tenantId: ctx.tenantId,
      name: input.name,
      taxId: input.taxId ?? null,
      address: input.address ?? null,
      contact: (input.contact ?? undefined) as Prisma.InputJsonValue | undefined,
      creditLimit:
        input.creditLimit === null || input.creditLimit === undefined
          ? null
          : BigInt(input.creditLimit),
      ...(input.currency ? { currency: input.currency } : {}),
      ratePlanId: input.ratePlanId ?? null,
      conditions: input.conditions ?? null,
      paymentTermsDays: input.paymentTermsDays ?? null,
    },
    include,
  });
  await ctx.audit({
    action: 'company.create',
    entity: 'company',
    entityId: row.id,
    after: { name: row.name, taxId: row.taxId },
  });
  return toCompany(row, seesLedger(ctx) ? 0 : null);
}

export async function getCompany(ctx: RCtx, id: string) {
  const c = await loadCompany(ctx, id);
  const ledger = seesLedger(ctx);
  const [total, active, accounts] = await Promise.all([
    ctx.db.reservation.count({ where: { companyId: id } }),
    ctx.db.reservation.count({ where: { companyId: id, status: { in: [...ACTIVE] } } }),
    ledger
      ? ctx.db.folio.findMany({
          where: { kind: 'COMPANY', companyId: id },
          select: {
            id: true,
            propertyId: true,
            number: true,
            status: true,
            currency: true,
            balance: true,
          },
          orderBy: [{ number: 'asc' }],
        })
      : Promise.resolve(null),
  ]);
  return {
    ...toCompany(c, accounts ? accounts.reduce((s, f) => s + num(f.balance), 0) : null),
    reservations: { total, active },
    accounts: accounts
      ? accounts.map((f) => ({
          folioId: f.id,
          propertyId: f.propertyId,
          number: f.number,
          status: f.status,
          currency: f.currency,
          balance: num(f.balance),
        }))
      : null,
  };
}

export async function updateCompany(
  ctx: RCtx,
  id: string,
  input: z.infer<typeof updateCompanyBody>,
) {
  const cur = await loadCompany(ctx, id);
  if (input.taxId !== undefined) await assertTaxIdFree(ctx, input.taxId, id);
  if (input.ratePlanId !== undefined) await checkRatePlan(ctx, input.ratePlanId, id);
  const data: Prisma.CompanyUncheckedUpdateInput = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.taxId !== undefined) data.taxId = input.taxId;
  if (input.address !== undefined) data.address = input.address;
  if (input.contact !== undefined)
    data.contact = input.contact ? (input.contact as Prisma.InputJsonValue) : Prisma.DbNull;
  if (input.creditLimit !== undefined)
    data.creditLimit = input.creditLimit === null ? null : BigInt(input.creditLimit);
  if (input.currency !== undefined) data.currency = input.currency;
  if (input.ratePlanId !== undefined) data.ratePlanId = input.ratePlanId;
  if (input.conditions !== undefined) data.conditions = input.conditions;
  if (input.paymentTermsDays !== undefined) data.paymentTermsDays = input.paymentTermsDays;
  const row = await ctx.db.company.update({ where: { id }, data, include });
  await ctx.audit({
    action: 'company.update',
    entity: 'company',
    entityId: id,
    before: {
      name: cur.name,
      taxId: cur.taxId,
      creditLimit: cur.creditLimit === null ? null : num(cur.creditLimit),
      ratePlanId: cur.ratePlanId,
    },
    after: {
      name: row.name,
      taxId: row.taxId,
      creditLimit: row.creditLimit === null ? null : num(row.creditLimit),
      ratePlanId: row.ratePlanId,
    },
  });
  const bal = await balances(ctx, [id]);
  return toCompany(row, bal ? (bal.get(id) ?? 0) : null);
}

/** Soft delete; refused while reservations are active or the city-ledger account is not settled. */
export async function deleteCompany(ctx: RCtx, id: string) {
  const c = await loadCompany(ctx, id);
  const [active, open] = await Promise.all([
    ctx.db.reservation.count({ where: { companyId: id, status: { in: [...ACTIVE] } } }),
    ctx.db.folio.count({ where: { kind: 'COMPANY', companyId: id, NOT: { balance: 0n } } }),
  ]);
  if (active)
    throw conflict('The company has active reservations', {
      reason: 'COMPANY_HAS_RESERVATIONS',
      active,
    });
  if (open)
    throw conflict('The company account has an unsettled balance', {
      reason: 'COMPANY_HAS_BALANCE',
    });
  await ctx.db.company.update({ where: { id }, data: { deletedAt: new Date() } });
  await ctx.audit({
    action: 'company.delete',
    entity: 'company',
    entityId: id,
    before: { name: c.name, taxId: c.taxId },
  });
  return { id, deleted: true as const };
}

/** Reservations booked on behalf of the company, newest first. */
export async function listCompanyReservations(
  ctx: RCtx,
  id: string,
  q: z.infer<typeof listCompanyReservationsQuery>,
) {
  await loadCompany(ctx, id);
  const rows = await ctx.db.reservation.findMany({
    where: { companyId: id },
    select: {
      id: true,
      number: true,
      status: true,
      propertyId: true,
      arrival: true,
      departure: true,
      bookerGuest: { select: { firstName: true, lastName: true } },
      _count: { select: { reservationRooms: true } },
    },
    orderBy: [{ arrival: 'desc' }, { id: 'desc' }],
    take: q.limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = toPage(rows, q.limit);
  return {
    items: page.items.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      propertyId: r.propertyId,
      arrival: formatDay(r.arrival),
      departure: formatDay(r.departure),
      rooms: r._count.reservationRooms,
      booker: r.bookerGuest
        ? `${r.bookerGuest.lastName.toUpperCase()} ${r.bookerGuest.firstName}`
        : null,
    })),
    nextCursor: page.nextCursor,
  };
}
