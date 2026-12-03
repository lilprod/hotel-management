/**
 * Demo stock data (L12): for every demo tenant whose plan includes the `inventory` feature
 * (MEDIUM and PREMIUM; not STANDARD), six stores (économat, cuisine, bar, housekeeping,
 * maintenance, minibar), Togolese items with their purchase / stock / consumption units, opening
 * stock written as immutable IN movements (levels and weighted average cost agree with them),
 * recipes for the dishes of the restaurant menu, two suppliers, one sent purchase order and a
 * minibar composition per room type.
 *
 * Idempotent: deterministic ids, upserts that never touch quantities or costs once created, and
 * `skipDuplicates` for the immutable ledger and the purchase order lines.
 */
import type { AdminClient } from '../src/index.js';
import { SEED_REFERENCE_DATE, seedId, silentLog, type Logger } from './common.js';
import { demoIds } from './demo-common.js';
import { JESS_SLUG } from './demo-jess.js';
import { KPALIME_SLUG } from './demo-kpalime.js';
import { LOME_SLUG } from './demo-lome.js';

type StoreKey = 'store' | 'kitchen' | 'bar' | 'hk' | 'maint' | 'minibar';

interface SeedItem {
  key: string;
  name: string;
  /** Stock unit. */
  unit: string;
  purchaseUnit?: string;
  purchaseFactor?: number;
  consumptionUnit?: string;
  consumptionFactor?: number;
  category: string;
  /** Average cost per stock unit (XOF). */
  cost: number;
  salePrice?: number;
  min: number;
  reorder: number;
  safety?: number;
  supplier?: 'grossiste' | 'brasserie';
  /** Opening quantity per store (stock unit). */
  stock: Partial<Record<StoreKey, number>>;
}

const ITEMS: SeedItem[] = [
  { key: 'riz', name: 'Riz parfumé', unit: 'kg', purchaseUnit: 'sac 25 kg', purchaseFactor: 25, consumptionUnit: 'g', consumptionFactor: 1000, category: 'Épicerie', cost: 650, min: 25, reorder: 100, safety: 25, supplier: 'grossiste', stock: { store: 120, kitchen: 30 } },
  { key: 'huile-palme', name: 'Huile de palme', unit: 'L', purchaseUnit: 'bidon 20 L', purchaseFactor: 20, consumptionUnit: 'cl', consumptionFactor: 100, category: 'Épicerie', cost: 1_200, min: 10, reorder: 40, safety: 10, supplier: 'grossiste', stock: { store: 40, kitchen: 8 } },
  { key: 'farine-manioc', name: 'Farine de manioc (gari)', unit: 'kg', purchaseUnit: 'sac 25 kg', purchaseFactor: 25, consumptionUnit: 'g', consumptionFactor: 1000, category: 'Épicerie', cost: 500, min: 20, reorder: 75, supplier: 'grossiste', stock: { store: 60, kitchen: 15 } },
  { key: 'igname', name: 'Igname', unit: 'kg', consumptionUnit: 'g', consumptionFactor: 1000, category: 'Frais', cost: 400, min: 15, reorder: 40, supplier: 'grossiste', stock: { store: 30, kitchen: 20 } },
  { key: 'tomate', name: 'Tomates fraîches', unit: 'kg', consumptionUnit: 'g', consumptionFactor: 1000, category: 'Frais', cost: 700, min: 8, reorder: 20, supplier: 'grossiste', stock: { kitchen: 12 } },
  { key: 'oignon', name: 'Oignons', unit: 'kg', consumptionUnit: 'g', consumptionFactor: 1000, category: 'Frais', cost: 550, min: 8, reorder: 20, supplier: 'grossiste', stock: { kitchen: 14 } },
  { key: 'piment', name: 'Piment frais', unit: 'kg', consumptionUnit: 'g', consumptionFactor: 1000, category: 'Frais', cost: 1_500, min: 2, reorder: 5, supplier: 'grossiste', stock: { kitchen: 4 } },
  { key: 'arachide', name: 'Pâte d’arachide', unit: 'kg', consumptionUnit: 'g', consumptionFactor: 1000, category: 'Épicerie', cost: 1_800, min: 3, reorder: 10, supplier: 'grossiste', stock: { kitchen: 6 } },
  { key: 'poulet', name: 'Poulet bicyclette', unit: 'kg', consumptionUnit: 'g', consumptionFactor: 1000, category: 'Viandes et poissons', cost: 2_800, min: 10, reorder: 30, safety: 10, supplier: 'grossiste', stock: { kitchen: 18 } },
  { key: 'capitaine', name: 'Capitaine (poisson)', unit: 'kg', consumptionUnit: 'g', consumptionFactor: 1000, category: 'Viandes et poissons', cost: 3_500, min: 8, reorder: 25, safety: 8, supplier: 'grossiste', stock: { kitchen: 14 } },
  { key: 'poisson-fume', name: 'Poisson fumé', unit: 'kg', consumptionUnit: 'g', consumptionFactor: 1000, category: 'Viandes et poissons', cost: 4_000, min: 3, reorder: 8, supplier: 'grossiste', stock: { kitchen: 5 } },
  { key: 'biere-flag', name: 'Bière Flag 65 cl', unit: 'bouteille', purchaseUnit: 'casier 12', purchaseFactor: 12, category: 'Boissons', cost: 450, salePrice: 1_500, min: 48, reorder: 240, safety: 48, supplier: 'brasserie', stock: { store: 240, bar: 72, minibar: 40 } },
  { key: 'eau-50cl', name: 'Eau minérale 50 cl', unit: 'bouteille', purchaseUnit: 'pack 12', purchaseFactor: 12, category: 'Boissons', cost: 180, salePrice: 700, min: 60, reorder: 240, supplier: 'brasserie', stock: { store: 240, bar: 48, minibar: 60 } },
  { key: 'soda', name: 'Soda 33 cl', unit: 'canette', purchaseUnit: 'casier 24', purchaseFactor: 24, category: 'Boissons', cost: 300, salePrice: 1_200, min: 48, reorder: 240, supplier: 'brasserie', stock: { store: 192, bar: 48, minibar: 50 } },
  { key: 'jus-ananas', name: 'Jus d’ananas 25 cl', unit: 'bouteille', purchaseUnit: 'carton 24', purchaseFactor: 24, category: 'Boissons', cost: 350, salePrice: 1_500, min: 24, reorder: 96, supplier: 'brasserie', stock: { store: 96, bar: 24, minibar: 30 } },
  { key: 'arachides-grillees', name: 'Arachides grillées (sachet)', unit: 'sachet', category: 'Épicerie', cost: 120, salePrice: 800, min: 30, reorder: 100, stock: { store: 100, minibar: 40 } },
  { key: 'savon', name: 'Savon 30 g', unit: 'pièce', purchaseUnit: 'carton 200', purchaseFactor: 200, category: 'Amenities', cost: 60, min: 200, reorder: 800, safety: 100, supplier: 'grossiste', stock: { store: 400, hk: 150 } },
  { key: 'shampooing', name: 'Shampooing 30 ml', unit: 'pièce', purchaseUnit: 'carton 200', purchaseFactor: 200, category: 'Amenities', cost: 90, min: 200, reorder: 800, safety: 100, supplier: 'grossiste', stock: { store: 300, hk: 260 } },
  { key: 'papier-toilette', name: 'Papier toilette', unit: 'rouleau', purchaseUnit: 'carton 48', purchaseFactor: 48, category: 'Amenities', cost: 150, min: 150, reorder: 480, supplier: 'grossiste', stock: { store: 240, hk: 120 } },
  { key: 'ampoule-led', name: 'Ampoule LED 9 W', unit: 'pièce', category: 'Maintenance', cost: 1_100, min: 10, reorder: 30, supplier: 'grossiste', stock: { maint: 6 } },
  { key: 'joint-robinet', name: 'Joint de robinet', unit: 'pièce', category: 'Maintenance', cost: 300, min: 10, reorder: 40, supplier: 'grossiste', stock: { maint: 25 } },
];

/** Recipes per portion: quantities in the consumption unit of each item (g, cl). */
const RECIPES: { menuKey: string; name: string; lines: [string, number][] }[] = [
  { menuKey: 'tg-fufu', name: 'Fufu sauce graine', lines: [['igname', 300], ['huile-palme', 5], ['tomate', 80], ['oignon', 40], ['poisson-fume', 60]] },
  { menuKey: 'tg-akoume', name: 'Akoumé sauce tomate et poisson fumé', lines: [['farine-manioc', 150], ['tomate', 150], ['oignon', 50], ['huile-palme', 4], ['poisson-fume', 80], ['piment', 5]] },
  { menuKey: 'tg-poulet-bicyclette', name: 'Poulet bicyclette braisé', lines: [['poulet', 350], ['oignon', 30], ['piment', 5], ['huile-palme', 3]] },
  { menuKey: 'tg-poisson-braise', name: 'Capitaine braisé', lines: [['capitaine', 400], ['oignon', 40], ['tomate', 60], ['piment', 5]] },
  { menuKey: 'tg-ademe', name: 'Ademè et riz', lines: [['riz', 120], ['huile-palme', 6], ['oignon', 40], ['tomate', 50]] },
  { menuKey: 'tg-pate-arachide', name: 'Pâte rouge, sauce arachide', lines: [['farine-manioc', 150], ['arachide', 80], ['tomate', 60], ['oignon', 40], ['huile-palme', 3]] },
];

const ids = {
  warehouse: (slug: string, k: StoreKey) => seedId(`warehouse:${slug}:${k}`),
  item: (slug: string, k: string) => seedId(`inventory-item:${slug}:${k}`),
  level: (slug: string, item: string, k: StoreKey) => seedId(`stock-level:${slug}:${item}:${k}`),
  opening: (slug: string, item: string, k: StoreKey) => seedId(`stock-opening:${slug}:${item}:${k}`),
  supplier: (slug: string, k: string) => seedId(`supplier:${slug}:${k}`),
  recipe: (slug: string, k: string) => seedId(`recipe:${slug}:${k}`),
  recipeLine: (slug: string, k: string, item: string) => seedId(`recipe-line:${slug}:${k}:${item}`),
  po: (slug: string) => seedId(`purchase-order:${slug}:1`),
  poLine: (slug: string, item: string) => seedId(`purchase-order-line:${slug}:1:${item}`),
  template: (slug: string, code: string) => seedId(`minibar-template:${slug}:${code}`),
};

const STORES: { key: StoreKey; name: string; kind: string; dept: string | null }[] = [
  { key: 'store', name: 'Économat', kind: 'STORE', dept: null },
  { key: 'kitchen', name: 'Cuisine', kind: 'KITCHEN', dept: 'RES' },
  { key: 'bar', name: 'Bar', kind: 'BAR', dept: 'RES' },
  { key: 'hk', name: 'Housekeeping', kind: 'HOUSEKEEPING', dept: 'HK' },
  { key: 'maint', name: 'Maintenance', kind: 'MAINTENANCE', dept: 'MAINT' },
  { key: 'minibar', name: 'Minibar', kind: 'MINIBAR', dept: null },
];

async function hasInventory(admin: AdminClient, tenantId: string): Promise<boolean> {
  const sub = await admin.subscription.findFirst({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    select: { plan: { select: { planFeatures: { select: { featureKey: true } } } } },
  });
  return !!sub?.plan.planFeatures.some((f) => f.featureKey === 'inventory');
}

const DAY = 86_400_000;

async function seedStockTenant(admin: AdminClient, slug: string, log: Logger) {
  const tenantId = demoIds.tenant(slug);
  const propertyId = demoIds.property(slug);
  if (!(await hasInventory(admin, tenantId))) {
    log(`stock: ${slug} skipped (plan without inventory)`);
    return { slug, items: 0, recipes: 0 };
  }
  const restaurant = await admin.outlet.findFirst({
    where: { tenantId, propertyId, type: 'RESTAURANT' },
    orderBy: { createdAt: 'asc' },
  });
  const barOutlet = await admin.outlet.findFirst({
    where: { tenantId, propertyId, type: 'BAR' },
    orderBy: { createdAt: 'asc' },
  });

  // Stores.
  for (const s of STORES) {
    const id = ids.warehouse(slug, s.key);
    const outletId = s.key === 'kitchen' ? restaurant?.id : s.key === 'bar' ? barOutlet?.id : undefined;
    const data = {
      name: s.name,
      kind: s.kind,
      isActive: true,
      departmentId: s.dept ? demoIds.department(slug, s.dept) : null,
      outletId: outletId ?? null,
    };
    await admin.warehouse.upsert({
      where: { id },
      create: { id, tenantId, propertyId, ...data },
      update: data,
    });
  }

  // Suppliers.
  const suppliers = {
    grossiste: { name: 'Grossiste Assigamé (fictif)', contactName: 'M. Assigamé', phone: '+22890000101', leadTimeDays: 2, paymentTerms: '30 jours' },
    brasserie: { name: 'Brasserie du Golfe (fictive)', contactName: 'Mme Dogbé', phone: '+22890000102', leadTimeDays: 3, paymentTerms: 'Comptant' },
  } as const;
  for (const [k, s] of Object.entries(suppliers)) {
    const id = ids.supplier(slug, k);
    await admin.supplier.upsert({ where: { id }, create: { id, tenantId, ...s }, update: s });
  }

  // Items, levels and opening stock (movements are immutable: created once).
  const openedAt = new Date(SEED_REFERENCE_DATE.getTime() - 30 * DAY);
  for (const it of ITEMS) {
    const id = ids.item(slug, it.key);
    const fixed = {
      name: it.name,
      unit: it.unit,
      purchaseUnit: it.purchaseUnit ?? null,
      purchaseFactor: it.purchaseFactor ?? 1,
      consumptionUnit: it.consumptionUnit ?? null,
      consumptionFactor: it.consumptionFactor ?? 1,
      category: it.category,
      minQty: it.min.toFixed(3),
      reorderQty: it.reorder.toFixed(3),
      safetyQty: (it.safety ?? 0).toFixed(3),
      salePrice: it.salePrice === undefined ? null : BigInt(it.salePrice),
      supplierId: it.supplier ? ids.supplier(slug, it.supplier) : null,
      leadTimeDays: it.supplier ? suppliers[it.supplier].leadTimeDays : null,
      isActive: true,
    };
    await admin.inventoryItem.upsert({
      where: { id },
      create: { id, tenantId, sku: it.key.toUpperCase(), currency: 'XOF', avgCost: BigInt(it.cost), ...fixed },
      update: fixed,
    });
    for (const [store, qty] of Object.entries(it.stock) as [StoreKey, number][]) {
      const warehouseId = ids.warehouse(slug, store);
      await admin.stockLevel.upsert({
        where: { itemId_warehouseId: { itemId: id, warehouseId } },
        create: { id: ids.level(slug, it.key, store), tenantId, itemId: id, warehouseId, qty: qty.toFixed(3) },
        update: {},
      });
      await admin.stockMovement.createMany({
        data: [
          {
            id: ids.opening(slug, it.key, store),
            tenantId,
            itemId: id,
            warehouseId,
            type: 'IN',
            qty: qty.toFixed(3),
            currency: 'XOF',
            unitCost: BigInt(it.cost),
            totalCost: BigInt(Math.round(qty * it.cost)),
            balanceAfter: qty.toFixed(3),
            reason: 'Stock d’ouverture',
            createdAt: openedAt,
          },
        ],
        skipDuplicates: true,
      });
    }
  }

  // Recipes of the dishes that exist on the menu.
  let recipes = 0;
  for (const r of RECIPES) {
    const menuItemId = seedId(`menu-item:${slug}:${r.menuKey}`);
    const dish = await admin.menuItem.findFirst({ where: { id: menuItemId, tenantId } });
    if (!dish) continue;
    const id = ids.recipe(slug, r.menuKey);
    await admin.recipe.upsert({
      where: { id },
      create: { id, tenantId, name: r.name, kind: 'MENU_ITEM', yieldQty: '1.000' },
      update: { name: r.name },
    });
    for (const [item, qty] of r.lines) {
      const lineId = ids.recipeLine(slug, r.menuKey, item);
      await admin.recipeLine.upsert({
        where: { id: lineId },
        create: { id: lineId, tenantId, recipeId: id, itemId: ids.item(slug, item), qty: qty.toFixed(3) },
        update: { qty: qty.toFixed(3) },
      });
    }
    await admin.menuItem.update({ where: { id: menuItemId }, data: { recipeId: id } });
    recipes += 1;
  }

  // One purchase order, sent to the grossiste (number reserved in the gap-free sequence).
  const year = SEED_REFERENCE_DATE.getUTCFullYear();
  const poLines = [
    { item: 'riz', qty: 4 },
    { item: 'huile-palme', qty: 3 },
  ];
  const lineRows = poLines.map((l) => {
    const it = ITEMS.find((i) => i.key === l.item)!;
    const factor = it.purchaseFactor ?? 1;
    const unitCost = it.cost * factor;
    return { ...l, factor, unitCost, amount: unitCost * l.qty, unit: it.purchaseUnit ?? it.unit };
  });
  const poId = ids.po(slug);
  await admin.purchaseOrder.upsert({
    where: { id: poId },
    create: {
      id: poId,
      tenantId,
      propertyId,
      supplierId: ids.supplier(slug, 'grossiste'),
      warehouseId: ids.warehouse(slug, 'store'),
      number: `BC-${year}-00001`,
      status: 'SENT',
      orderedAt: SEED_REFERENCE_DATE,
      sentAt: SEED_REFERENCE_DATE,
      expectedAt: new Date(SEED_REFERENCE_DATE.getTime() + 2 * DAY),
      currency: 'XOF',
      total: BigInt(lineRows.reduce((s, l) => s + l.amount, 0)),
      notes: 'Réapprovisionnement hebdomadaire',
    },
    update: {},
  });
  await admin.purchaseOrderLine.createMany({
    data: lineRows.map((l) => ({
      id: ids.poLine(slug, l.item),
      tenantId,
      purchaseOrderId: poId,
      itemId: ids.item(slug, l.item),
      qty: l.qty.toFixed(3),
      purchaseFactor: l.factor,
      unit: l.unit,
      currency: 'XOF',
      unitCost: BigInt(l.unitCost),
      amount: BigInt(l.amount),
    })),
    skipDuplicates: true,
  });
  await admin.sequence.upsert({
    where: { scope_key_year: { scope: `${tenantId}:${propertyId}`, key: 'purchase_order', year } },
    create: { tenantId, scope: `${tenantId}:${propertyId}`, key: 'purchase_order', year, nextValue: 2n },
    update: {},
  });

  // Minibar: a composition per room type, richer for the higher categories.
  const roomTypes = await admin.roomType.findMany({
    where: { tenantId, propertyId },
    orderBy: { code: 'asc' },
  });
  const taxId = demoIds.tax(slug, 'TVA18');
  const hasTax = !!(await admin.tax.findFirst({ where: { id: taxId, tenantId } }));
  for (const rt of roomTypes) {
    const premium = rt.code !== 'STD' && rt.code !== 'SGL' && rt.code !== 'STA';
    const lines = [
      { key: 'eau-50cl', qty: 2 },
      { key: 'soda', qty: 2 },
      { key: 'biere-flag', qty: 2 },
      { key: 'arachides-grillees', qty: 2 },
      ...(premium ? [{ key: 'jus-ananas', qty: 2 }] : []),
    ];
    const id = ids.template(slug, rt.code);
    const data = {
      name: `Minibar ${rt.code}`,
      roomTypeId: rt.id,
      items: lines.map((l) => ({ itemId: ids.item(slug, l.key), qty: l.qty, ...(hasTax ? { taxId } : {}) })),
    };
    await admin.minibarTemplate.upsert({
      where: { id },
      create: { id, tenantId, propertyId, ...data },
      update: data,
    });
  }
  log(`stock: ${slug} ${ITEMS.length} items, ${recipes} recipes, ${roomTypes.length} minibar compositions`);
  return { slug, items: ITEMS.length, recipes };
}

export async function seedDemoStock(admin: AdminClient, options: { log?: Logger } = {}) {
  const log = options.log ?? silentLog;
  const out = [];
  for (const slug of [LOME_SLUG, KPALIME_SLUG, JESS_SLUG]) out.push(await seedStockTenant(admin, slug, log));
  return out;
}
