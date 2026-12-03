import type { Prisma } from '@hm/database';
import type { z } from 'zod';
import { conflict, formatDay, invalid, must, num, parseDay } from '../property/common.js';
import { businessDateOf, iso, loadOutlet, type Ctx, type OutletRow } from './common.js';
import type {
  availabilityBody,
  categoryBody,
  categoryPatch,
  createItemBody,
  menuQuery,
  modifierGroupSchema,
  specialBody,
  updateItemBody,
} from './schemas.js';

// ───────────────────────────── stock hook (L12) ─────────────────────────────

export interface AvailabilityProbe {
  menuItemId: string;
  recipeId: string;
}

/**
 * Stock hook: tells whether the stock still covers the recipe of each item (missing = available).
 * The stock lot (L12) plugs its provider here; without one, only the manual switch applies.
 */
export type AvailabilityProvider = (
  ctx: Ctx,
  outlet: OutletRow,
  probes: readonly AvailabilityProbe[],
) => Promise<ReadonlyMap<string, boolean>>;

let provider: AvailabilityProvider | null = null;
export function setMenuAvailabilityProvider(fn: AvailabilityProvider | null): void {
  provider = fn;
}

export async function stockAvailability(
  ctx: Ctx,
  outlet: OutletRow,
  items: readonly { id: string; recipeId: string | null }[],
): Promise<ReadonlyMap<string, boolean>> {
  const probes = items.flatMap((i) =>
    i.recipeId ? [{ menuItemId: i.id, recipeId: i.recipeId }] : [],
  );
  if (!provider || !probes.length) return new Map();
  return provider(ctx, outlet, probes);
}

// ───────────────────────────── DTOs ─────────────────────────────

type ItemRow = Prisma.MenuItemGetPayload<object>;

const i18nOut = (v: unknown) => {
  const o = (v ?? {}) as { fr?: string; en?: string };
  return { fr: o.fr ?? '', en: o.en ?? null };
};

export const toItem = (
  i: ItemRow,
  extra: {
    special?: { id: string; specialPrice: bigint; toDate: Date } | null;
    stockOk?: boolean | undefined;
  } = {},
) => ({
  id: i.id,
  outletId: i.outletId,
  categoryId: i.categoryId,
  name: i18nOut(i.nameI18n),
  description: i.descriptionI18n ? i18nOut(i.descriptionI18n) : null,
  currency: i.currency,
  price: num(i.price),
  effectivePrice: extra.special ? num(extra.special.specialPrice) : num(i.price),
  special: extra.special
    ? {
        id: extra.special.id,
        price: num(extra.special.specialPrice),
        toDate: formatDay(extra.special.toDate),
      }
    : null,
  taxId: i.taxId,
  departmentCode: i.departmentCode,
  station: i.station,
  dietaryTags: i.dietaryTags,
  allergens: i.allergens,
  modifierGroups: (i.modifierGroups as unknown as z.infer<typeof modifierGroupSchema>[]) ?? [],
  sort: i.sort,
  isAvailable: i.isAvailable,
  stockAvailable: extra.stockOk ?? true,
  available: i.isAvailable && (extra.stockOk ?? true),
  recipeId: i.recipeId,
});
export type ItemDto = ReturnType<typeof toItem>;

const toCategory = (c: Prisma.MenuCategoryGetPayload<object>) => ({
  id: c.id,
  outletId: c.outletId,
  name: i18nOut(c.nameI18n),
  sort: c.sort,
  isActive: c.isActive,
});

// ───────────────────────────── menu view ─────────────────────────────

/** Menu of an outlet with today's special prices and the live availability. */
export async function getMenu(ctx: Ctx, outletId: string, q: z.infer<typeof menuQuery>) {
  const o = await loadOutlet(ctx, outletId);
  const date = q.date ?? (await businessDateOf(ctx.db, o.propertyId));
  const day = parseDay(date);
  const all = q.includeInactive === 'true';
  const [categories, items, specials] = await Promise.all([
    ctx.db.menuCategory.findMany({
      where: { outletId, deletedAt: null, ...(all ? {} : { isActive: true }) },
      orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }],
    }),
    ctx.db.menuItem.findMany({
      where: { outletId, deletedAt: null },
      orderBy: [{ sort: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }),
    ctx.db.dailySpecial.findMany({
      where: { outletId, fromDate: { lte: day }, toDate: { gte: day } },
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  const stock = await stockAvailability(ctx, o, items);
  const special = new Map<string, (typeof specials)[number]>();
  for (const s of specials) if (!special.has(s.menuItemId)) special.set(s.menuItemId, s);
  const dtos = items.map((i) =>
    toItem(i, { special: special.get(i.id) ?? null, stockOk: stock.get(i.id) }),
  );
  const activeCategoryIds = new Set(categories.map((c) => c.id));
  return {
    outletId,
    date,
    categories: categories.map((c) => ({
      ...toCategory(c),
      items: dtos.filter((i) => i.categoryId === c.id),
    })),
    uncategorized: dtos.filter((i) => !i.categoryId || !activeCategoryIds.has(i.categoryId)),
    specials: specials.map((s) => ({
      id: s.id,
      menuItemId: s.menuItemId,
      fromDate: formatDay(s.fromDate),
      toDate: formatDay(s.toDate),
      specialPrice: num(s.specialPrice),
    })),
  };
}

// ───────────────────────────── categories ─────────────────────────────

export async function createCategory(
  ctx: Ctx,
  outletId: string,
  input: z.infer<typeof categoryBody>,
) {
  await loadOutlet(ctx, outletId, { active: true });
  const c = await ctx.db.menuCategory.create({
    data: {
      tenantId: ctx.tenantId,
      outletId,
      nameI18n: input.name,
      sort: input.sort,
      isActive: input.isActive,
    },
  });
  await ctx.audit({
    action: 'restaurant.menu.category.create',
    entity: 'menu_category',
    entityId: c.id,
    after: toCategory(c),
  });
  return toCategory(c);
}

export async function updateCategory(
  ctx: Ctx,
  outletId: string,
  id: string,
  input: z.infer<typeof categoryPatch>,
) {
  await loadOutlet(ctx, outletId);
  must(
    await ctx.db.menuCategory.findFirst({ where: { id, outletId, deletedAt: null } }),
    'Category',
  );
  const c = await ctx.db.menuCategory.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { nameI18n: input.name } : {}),
      ...(input.sort !== undefined ? { sort: input.sort } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    },
  });
  await ctx.audit({
    action: 'restaurant.menu.category.update',
    entity: 'menu_category',
    entityId: id,
    after: toCategory(c),
  });
  return toCategory(c);
}

export async function deleteCategory(ctx: Ctx, outletId: string, id: string) {
  await loadOutlet(ctx, outletId);
  must(
    await ctx.db.menuCategory.findFirst({ where: { id, outletId, deletedAt: null } }),
    'Category',
  );
  await ctx.db.$transaction(async (tx) => {
    await tx.menuItem.updateMany({ where: { categoryId: id }, data: { categoryId: null } });
    await tx.menuCategory.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    });
  });
  await ctx.audit({
    action: 'restaurant.menu.category.delete',
    entity: 'menu_category',
    entityId: id,
  });
}

// ───────────────────────────── items ─────────────────────────────

async function checkLinks(
  ctx: Ctx,
  o: OutletRow,
  input: {
    categoryId?: string | null | undefined;
    taxId?: string | null | undefined;
    station?: string | null | undefined;
  },
) {
  if (input.categoryId)
    must(
      await ctx.db.menuCategory.findFirst({
        where: { id: input.categoryId, outletId: o.id, deletedAt: null },
      }),
      'Category',
    );
  if (input.taxId)
    must(
      await ctx.db.tax.findFirst({
        where: { id: input.taxId, propertyId: o.propertyId, deletedAt: null },
      }),
      'Tax',
    );
  if (input.station) {
    const stations = (o.kitchenConfig as { stations?: { code: string }[] } | null)?.stations ?? [];
    if (!stations.some((s) => s.code === input.station))
      throw invalid('station', 'Unknown kitchen station for this outlet', 'UNKNOWN_STATION');
  }
}

export async function createItem(
  ctx: Ctx,
  outletId: string,
  input: z.infer<typeof createItemBody>,
) {
  const o = await loadOutlet(ctx, outletId, { active: true });
  await checkLinks(ctx, o, input);
  const prop = must(await ctx.db.property.findFirst({ where: { id: o.propertyId } }), 'Property');
  const i = await ctx.db.menuItem.create({
    data: {
      tenantId: ctx.tenantId,
      outletId,
      categoryId: input.categoryId ?? null,
      taxId: input.taxId ?? null,
      nameI18n: input.name,
      ...(input.description ? { descriptionI18n: input.description } : {}),
      currency: prop.currency,
      price: BigInt(input.price),
      departmentCode: input.departmentCode ?? null,
      station: input.station ?? null,
      dietaryTags: input.dietaryTags,
      allergens: input.allergens,
      modifierGroups: input.modifierGroups,
      sort: input.sort,
      isAvailable: input.isAvailable,
    },
  });
  await ctx.audit({
    action: 'restaurant.menu.item.create',
    entity: 'menu_item',
    entityId: i.id,
    after: toItem(i),
  });
  return toItem(i);
}

async function loadItem(ctx: Ctx, outletId: string, itemId: string) {
  const o = await loadOutlet(ctx, outletId);
  const i = must(
    await ctx.db.menuItem.findFirst({ where: { id: itemId, outletId, deletedAt: null } }),
    'Menu item',
  );
  return { o, i };
}

export async function updateItem(
  ctx: Ctx,
  outletId: string,
  itemId: string,
  input: z.infer<typeof updateItemBody>,
) {
  const { o, i } = await loadItem(ctx, outletId, itemId);
  await checkLinks(ctx, o, input);
  const data: Prisma.MenuItemUncheckedUpdateInput = {};
  if (input.categoryId !== undefined) data.categoryId = input.categoryId;
  if (input.name !== undefined) data.nameI18n = input.name;
  if (input.description !== undefined)
    data.descriptionI18n = input.description ?? (null as unknown as Prisma.InputJsonValue);
  if (input.price !== undefined) data.price = BigInt(input.price);
  if (input.taxId !== undefined) data.taxId = input.taxId;
  if (input.departmentCode !== undefined) data.departmentCode = input.departmentCode;
  if (input.station !== undefined) data.station = input.station;
  if (input.dietaryTags !== undefined) data.dietaryTags = input.dietaryTags;
  if (input.allergens !== undefined) data.allergens = input.allergens;
  if (input.modifierGroups !== undefined) data.modifierGroups = input.modifierGroups;
  if (input.sort !== undefined) data.sort = input.sort;
  if (input.isAvailable !== undefined) data.isAvailable = input.isAvailable;
  const u = await ctx.db.menuItem.update({ where: { id: itemId }, data });
  await ctx.audit({
    action: 'restaurant.menu.item.update',
    entity: 'menu_item',
    entityId: itemId,
    before: toItem(i),
    after: toItem(u),
  });
  return toItem(u);
}

/** Manual sold-out switch (the floor staff can flip it). */
export async function setAvailability(
  ctx: Ctx,
  outletId: string,
  itemId: string,
  input: z.infer<typeof availabilityBody>,
) {
  const { i } = await loadItem(ctx, outletId, itemId);
  const u = await ctx.db.menuItem.update({
    where: { id: itemId },
    data: { isAvailable: input.isAvailable },
  });
  await ctx.audit({
    action: 'restaurant.menu.item.availability',
    entity: 'menu_item',
    entityId: itemId,
    before: { isAvailable: i.isAvailable },
    after: { isAvailable: u.isAvailable },
  });
  return toItem(u);
}

/** Soft delete: order history keeps its lines (`order_items.menu_item_id`). */
export async function deleteItem(ctx: Ctx, outletId: string, itemId: string) {
  const { i } = await loadItem(ctx, outletId, itemId);
  await ctx.db.menuItem.update({
    where: { id: itemId },
    data: { deletedAt: new Date(), isAvailable: false },
  });
  await ctx.audit({
    action: 'restaurant.menu.item.delete',
    entity: 'menu_item',
    entityId: itemId,
    before: { name: i.nameI18n },
  });
}

// ───────────────────────────── daily specials ─────────────────────────────

export async function createSpecial(
  ctx: Ctx,
  outletId: string,
  input: z.infer<typeof specialBody>,
) {
  const o = await loadOutlet(ctx, outletId, { active: true });
  const { i } = await loadItem(ctx, outletId, input.menuItemId);
  const overlap = await ctx.db.dailySpecial.findFirst({
    where: {
      menuItemId: i.id,
      fromDate: { lte: parseDay(input.toDate) },
      toDate: { gte: parseDay(input.fromDate) },
    },
  });
  if (overlap)
    throw conflict('A special already covers part of this period', { reason: 'SPECIAL_OVERLAP' });
  const s = await ctx.db.dailySpecial.create({
    data: {
      tenantId: ctx.tenantId,
      outletId: o.id,
      menuItemId: i.id,
      fromDate: parseDay(input.fromDate),
      toDate: parseDay(input.toDate),
      currency: i.currency,
      specialPrice: BigInt(input.specialPrice),
    },
  });
  await ctx.audit({
    action: 'restaurant.menu.special.create',
    entity: 'daily_special',
    entityId: s.id,
    after: input,
  });
  return {
    id: s.id,
    menuItemId: s.menuItemId,
    fromDate: input.fromDate,
    toDate: input.toDate,
    specialPrice: input.specialPrice,
  };
}

export async function deleteSpecial(ctx: Ctx, outletId: string, specialId: string) {
  await loadOutlet(ctx, outletId);
  must(await ctx.db.dailySpecial.findFirst({ where: { id: specialId, outletId } }), 'Special');
  await ctx.db.dailySpecial.delete({ where: { id: specialId } });
  await ctx.audit({
    action: 'restaurant.menu.special.delete',
    entity: 'daily_special',
    entityId: specialId,
  });
}

export { iso };
