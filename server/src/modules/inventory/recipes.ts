import type { Prisma } from '@hm/database';
import { conflict, invalid, must, num } from '../property/common.js';
import type { Ctx } from './common.js';
import { TX_OPTS, type Body, type Tx, decMilli } from './common.js';
import { milliNumber, milliString, mulDivRound, toMilli } from './qty.js';
import type { listRecipesQuery, recipeBody, updateRecipeBody } from './schemas.js';

/**
 * Technical sheets (OP-72). A recipe lists, for `yield_qty` portions, quantities in the
 * *consumption unit* of each item (grams, centilitres...). One portion consumes
 * `line qty / yield / consumption_factor` stock units.
 */
export const recipeInclude = {
  recipeLines: {
    include: {
      item: {
        select: {
          id: true,
          sku: true,
          name: true,
          unit: true,
          consumptionUnit: true,
          consumptionFactor: true,
          avgCost: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  },
  menuItems: {
    where: { deletedAt: null },
    select: {
      id: true,
      nameI18n: true,
      price: true,
      outletId: true,
      outlet: { select: { name: true } },
    },
  },
} satisfies Prisma.RecipeInclude;
export type RecipeRow = Prisma.RecipeGetPayload<{ include: typeof recipeInclude }>;

/** Stock units (thousandths) taken by `portions` portions for one recipe line. */
export function lineStockMilli(
  lineQtyMilli: bigint,
  yieldMilli: bigint,
  consumptionFactor: number,
  portions: number,
): bigint {
  return mulDivRound(
    lineQtyMilli * BigInt(portions),
    1000n,
    yieldMilli * BigInt(consumptionFactor),
  );
}

/** Cost of one portion at the current average costs (rounded once, half away from zero). */
export function portionCost(r: Pick<RecipeRow, 'yieldQty' | 'recipeLines'>): bigint {
  const y = decMilli(r.yieldQty);
  return r.recipeLines.reduce(
    (sum, l) =>
      sum + mulDivRound(decMilli(l.qty) * l.item.avgCost, 1n, y * BigInt(l.item.consumptionFactor)),
    0n,
  );
}

const i18nName = (v: unknown) => {
  const o = (v ?? {}) as { fr?: string; en?: string };
  return o.fr ?? o.en ?? '';
};

export function toRecipe(r: RecipeRow) {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    yieldQty: milliNumber(decMilli(r.yieldQty)),
    portionCost: num(portionCost(r)),
    lines: r.recipeLines.map((l) => ({
      id: l.id,
      itemId: l.itemId,
      sku: l.item.sku,
      itemName: l.item.name,
      qty: milliNumber(decMilli(l.qty)),
      consumptionUnit: l.item.consumptionUnit ?? l.item.unit,
      consumptionFactor: l.item.consumptionFactor,
      avgCost: num(l.item.avgCost),
    })),
    menuItems: r.menuItems.map((m) => ({
      id: m.id,
      name: i18nName(m.nameI18n),
      price: num(m.price),
      outletId: m.outletId,
      outletName: m.outlet.name,
    })),
  };
}

export async function listRecipes(ctx: Ctx, q: Body<typeof listRecipesQuery>) {
  const rows = await ctx.db.recipe.findMany({
    where: {
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}),
    },
    include: recipeInclude,
    orderBy: { name: 'asc' },
  });
  return { items: rows.map(toRecipe) };
}

export async function getRecipe(ctx: Ctx, id: string) {
  return toRecipe(
    must(await ctx.db.recipe.findFirst({ where: { id }, include: recipeInclude }), 'Recipe'),
  );
}

async function assertLines(ctx: Ctx, lines: readonly { itemId: string }[]) {
  const ids = lines.map((l) => l.itemId);
  if (new Set(ids).size !== ids.length)
    throw invalid('lines', 'An item appears twice', 'duplicate');
  const found = await ctx.db.inventoryItem.count({ where: { id: { in: ids }, deletedAt: null } });
  if (found !== ids.length) throw invalid('lines', 'Unknown item', 'not_found');
}

async function linkMenu(tx: Pick<Tx, 'menuItem'>, recipeId: string, ids: readonly string[]) {
  const found = await tx.menuItem.count({ where: { id: { in: [...ids] }, deletedAt: null } });
  if (found !== ids.length) throw invalid('menuItemIds', 'Unknown menu item', 'not_found');
  await tx.menuItem.updateMany({
    where: { recipeId, id: { notIn: [...ids] } },
    data: { recipeId: null },
  });
  if (ids.length)
    await tx.menuItem.updateMany({ where: { id: { in: [...ids] } }, data: { recipeId } });
}

export async function createRecipe(ctx: Ctx, input: Body<typeof recipeBody>) {
  await assertLines(ctx, input.lines);
  const id = await ctx.db.$transaction(async (tx) => {
    const r = await tx.recipe.create({
      data: {
        tenantId: ctx.tenantId,
        name: input.name,
        kind: input.kind,
        yieldQty: milliString(toMilli(input.yieldQty)),
        recipeLines: {
          create: input.lines.map((l) => ({
            tenantId: ctx.tenantId,
            itemId: l.itemId,
            qty: milliString(toMilli(l.qty)),
          })),
        },
      },
    });
    if (input.menuItemIds) await linkMenu(tx, r.id, input.menuItemIds);
    return r.id;
  }, TX_OPTS);
  await ctx.audit({
    action: 'inventory.recipe_create',
    entity: 'recipe',
    entityId: id,
    after: { name: input.name, lines: input.lines.length },
  });
  return getRecipe(ctx, id);
}

export async function updateRecipe(ctx: Ctx, id: string, input: Body<typeof updateRecipeBody>) {
  must(await ctx.db.recipe.findFirst({ where: { id } }), 'Recipe');
  if (input.lines) await assertLines(ctx, input.lines);
  await ctx.db.$transaction(async (tx) => {
    await tx.recipe.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.yieldQty !== undefined ? { yieldQty: milliString(toMilli(input.yieldQty)) } : {}),
      },
    });
    if (input.lines) {
      await tx.recipeLine.deleteMany({ where: { recipeId: id } });
      await tx.recipeLine.createMany({
        data: input.lines.map((l) => ({
          tenantId: ctx.tenantId,
          recipeId: id,
          itemId: l.itemId,
          qty: milliString(toMilli(l.qty)),
        })),
      });
    }
    if (input.menuItemIds) await linkMenu(tx, id, input.menuItemIds);
  }, TX_OPTS);
  await ctx.audit({
    action: 'inventory.recipe_update',
    entity: 'recipe',
    entityId: id,
    after: { name: input.name ?? null },
  });
  return getRecipe(ctx, id);
}

export async function deleteRecipe(ctx: Ctx, id: string) {
  const r = must(
    await ctx.db.recipe.findFirst({
      where: { id },
      include: { menuItems: { select: { id: true } }, spaServices: { select: { id: true } } },
    }),
    'Recipe',
  );
  if (r.menuItems.length || r.spaServices.length)
    throw conflict('The recipe is still linked to a menu item', { reason: 'RECIPE_IN_USE' });
  await ctx.db.recipe.delete({ where: { id } });
  await ctx.audit({
    action: 'inventory.recipe_delete',
    entity: 'recipe',
    entityId: id,
    before: { name: r.name },
  });
  return { deleted: true };
}
