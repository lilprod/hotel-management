import type { AdminClient } from '../src/index.js';
import { seedId, SEED_CURRENCY } from './common.js';

/**
 * Restaurant set-up shared by the demo tenants (L11): kitchen stations, reservation rules,
 * floor plan, extra categories and a Togolese menu with the allergens that matter (EU list of 14),
 * a daily special and, optionally, the bar and room-service outlets. Everything is upserted from
 * natural keys, so existing demo rows (outlet, categories, items) are completed, never duplicated.
 */
export interface SeedMenuItem {
  key: string;
  category: string;
  fr: string;
  en: string;
  price: number;
  station?: 'GRILL' | 'CUISINE' | 'FROID' | 'BAR';
  dietaryTags?: string[];
  allergens?: string[];
  modifierGroups?: unknown[];
}

export interface SeedMenuCategory {
  key: string;
  fr: string;
  en: string;
  sort: number;
}

export interface RestaurantSeedOptions {
  slug: string;
  tenantId: string;
  propertyId: string;
  restaurantId: string;
  departmentId: string;
  taxId: string;
  categories: readonly SeedMenuCategory[];
  items: readonly SeedMenuItem[];
  /** Stations / tags to apply to menu items that already exist (by key). */
  existingStations?: Record<string, SeedMenuItem['station']>;
  tables: readonly {
    number: string;
    zone: string;
    capacity: number;
    x: number;
    y: number;
    shape: 'ROUND' | 'SQUARE' | 'RECT';
  }[];
  barId?: string;
  roomService?: boolean;
  /** Daily special: item key and price. */
  special?: { itemKey: string; price: number };
  maxCoversPerSlot: number;
  residentPriority: {
    mode: 'NONE' | 'ADVANCE_WINDOW' | 'QUOTA';
    residentAdvanceDays?: number;
    publicAdvanceDays?: number;
    quotaPercent?: number;
    quotaReleaseMinutes?: number;
  };
}

const STATIONS = [
  { code: 'GRILL', name: 'Grill' },
  { code: 'CUISINE', name: 'Cuisine chaude' },
  { code: 'FROID', name: 'Froid et desserts' },
  { code: 'BAR', name: 'Bar' },
];

const SAUCE_GROUP = {
  code: 'piment',
  name: 'Piment',
  required: false,
  multiple: false,
  options: [
    { code: 'doux', name: 'Doux', priceDelta: 0 },
    { code: 'fort', name: 'Bien pimenté', priceDelta: 0 },
    { code: 'a_part', name: 'Piment à part', priceDelta: 0 },
  ],
};

/** Togolese menu common to the demo hotels (keys are prefixed by `tg-` to stay apart from older rows). */
export const TOGO_CATEGORIES: SeedMenuCategory[] = [
  { key: 'TG_LOCAL', fr: 'Plats togolais', en: 'Togolese dishes', sort: 4 },
  { key: 'TG_DRINKS', fr: 'Boissons', en: 'Drinks', sort: 5 },
];

export const TOGO_ITEMS: SeedMenuItem[] = [
  {
    key: 'tg-fufu',
    category: 'TG_LOCAL',
    fr: 'Fufu sauce graine',
    en: 'Fufu with palm nut soup',
    price: 4_500,
    station: 'CUISINE',
    allergens: ['FISH', 'CELERY'],
    modifierGroups: [SAUCE_GROUP],
  },
  {
    key: 'tg-akoume',
    category: 'TG_LOCAL',
    fr: 'Akoumé sauce tomate et poisson fumé',
    en: 'Akoume with tomato sauce and smoked fish',
    price: 3_500,
    station: 'CUISINE',
    allergens: ['FISH'],
    modifierGroups: [SAUCE_GROUP],
  },
  {
    key: 'tg-poulet-bicyclette',
    category: 'TG_LOCAL',
    fr: 'Poulet bicyclette braisé, alloco',
    en: 'Free-range grilled chicken with fried plantain',
    price: 6_500,
    station: 'GRILL',
    dietaryTags: ['HALAL', 'GLUTEN_FREE', 'PORK_FREE'],
    allergens: ['MUSTARD'],
    modifierGroups: [SAUCE_GROUP],
  },
  {
    key: 'tg-poisson-braise',
    category: 'TG_LOCAL',
    fr: 'Capitaine braisé, attiéké',
    en: 'Grilled Nile perch with attieke',
    price: 8_000,
    station: 'GRILL',
    dietaryTags: ['GLUTEN_FREE', 'PORK_FREE'],
    allergens: ['FISH'],
    modifierGroups: [SAUCE_GROUP],
  },
  {
    key: 'tg-ademe',
    category: 'TG_LOCAL',
    fr: 'Ademè (sauce de feuilles de corète) et riz',
    en: 'Ademe (jute leaf stew) with rice',
    price: 3_000,
    station: 'CUISINE',
    dietaryTags: ['VEGETARIAN', 'PORK_FREE'],
    allergens: ['PEANUTS'],
  },
  {
    key: 'tg-pate-arachide',
    category: 'TG_LOCAL',
    fr: 'Pâte rouge, sauce arachide et crevettes',
    en: 'Red maize paste with peanut sauce and shrimps',
    price: 5_000,
    station: 'CUISINE',
    allergens: ['PEANUTS', 'CRUSTACEANS'],
  },
  {
    key: 'tg-beignets-haricot',
    category: 'TG_LOCAL',
    fr: 'Beignets de haricots (aloco-wiwi)',
    en: 'Bean fritters',
    price: 1_500,
    station: 'CUISINE',
    dietaryTags: ['VEGAN', 'VEGETARIAN'],
    allergens: ['GLUTEN'],
  },
  {
    key: 'tg-biere-flag',
    category: 'TG_DRINKS',
    fr: 'Bière Flag 65 cl',
    en: 'Flag beer 65 cl',
    price: 1_500,
    station: 'BAR',
    dietaryTags: ['VEGAN'],
    allergens: ['GLUTEN', 'SULPHITES'],
  },
  {
    key: 'tg-jus-bissap',
    category: 'TG_DRINKS',
    fr: 'Jus de bissap',
    en: 'Hibiscus juice',
    price: 1_000,
    station: 'BAR',
    dietaryTags: ['VEGAN', 'VEGETARIAN', 'LACTOSE_FREE', 'GLUTEN_FREE'],
  },
  {
    key: 'tg-jus-gingembre',
    category: 'TG_DRINKS',
    fr: 'Jus de gingembre',
    en: 'Ginger juice',
    price: 1_000,
    station: 'BAR',
    dietaryTags: ['VEGAN', 'VEGETARIAN', 'LACTOSE_FREE', 'GLUTEN_FREE', 'SPICY'],
  },
  {
    key: 'tg-sodabi',
    category: 'TG_DRINKS',
    fr: 'Sodabi (eau-de-vie de palme)',
    en: 'Sodabi (palm spirit)',
    price: 2_000,
    station: 'BAR',
    dietaryTags: ['VEGAN', 'GLUTEN_FREE'],
  },
  {
    key: 'tg-cafe-lait',
    category: 'TG_DRINKS',
    fr: 'Café au lait',
    en: 'Coffee with milk',
    price: 1_200,
    station: 'BAR',
    dietaryTags: ['VEGETARIAN'],
    allergens: ['MILK'],
  },
];

export async function seedRestaurant(admin: AdminClient, o: RestaurantSeedOptions) {
  const { slug, tenantId, propertyId, restaurantId } = o;

  // Kitchen, reservation rules and hours of the main restaurant (existing row completed).
  const reservationConfig = {
    slotMinutes: 90,
    maxCoversPerSlot: o.maxCoversPerSlot,
    residentPriority: {
      residentAdvanceDays: 30,
      publicAdvanceDays: 7,
      quotaPercent: 30,
      quotaReleaseMinutes: 120,
      ...o.residentPriority,
    },
  };
  await admin.outlet.update({
    where: { id: restaurantId },
    data: { kitchenConfig: { stations: STATIONS, screen: true }, reservationConfig },
  });

  if (o.barId)
    await admin.outlet.update({
      where: { id: o.barId },
      data: { kitchenConfig: { stations: [{ code: 'BAR', name: 'Bar' }], screen: false } },
    });
  if (o.roomService) {
    const id = seedId(`outlet:${slug}:room-service`);
    await admin.outlet.upsert({
      where: { id },
      create: {
        id,
        tenantId,
        propertyId,
        departmentId: o.departmentId,
        type: 'ROOM_SERVICE',
        name: 'Room service',
        openingHours: { daily: '06:30-23:00' },
        kitchenConfig: { stations: STATIONS.slice(0, 3), screen: true },
      },
      update: { name: 'Room service' },
    });
  }

  // Floor plan.
  for (const t of o.tables) {
    const id = seedId(`dining-table:${slug}:${t.number}`);
    const data = { zone: t.zone, capacity: t.capacity, posX: t.x, posY: t.y, shape: t.shape };
    await admin.diningTable.upsert({
      where: { id },
      create: { id, tenantId, outletId: restaurantId, number: t.number, ...data },
      update: data,
    });
  }

  // Categories (existing ones are kept) and items.
  const categoryIds = new Map<string, string>();
  for (const cat of o.categories) {
    const id = seedId(`menu-category:${slug}:${cat.key}`);
    categoryIds.set(cat.key, id);
    const nameI18n = { fr: cat.fr, en: cat.en };
    await admin.menuCategory.upsert({
      where: { id },
      create: { id, tenantId, outletId: restaurantId, nameI18n, sort: cat.sort },
      update: { nameI18n, sort: cat.sort },
    });
  }
  const itemIds = new Map<string, string>();
  for (const [key, station] of Object.entries(o.existingStations ?? {})) {
    const id = seedId(`menu-item:${slug}:${key}`);
    itemIds.set(key, id);
    await admin.menuItem.updateMany({ where: { id }, data: { station: station ?? null } });
  }
  for (const item of o.items) {
    const id = seedId(`menu-item:${slug}:${item.key}`);
    itemIds.set(item.key, id);
    const categoryId =
      categoryIds.get(item.category) ?? seedId(`menu-category:${slug}:${item.category}`);
    const data = {
      categoryId,
      taxId: o.taxId,
      nameI18n: { fr: item.fr, en: item.en },
      currency: SEED_CURRENCY,
      price: BigInt(item.price),
      departmentCode: 'RES',
      station: item.station ?? null,
      dietaryTags: item.dietaryTags ?? [],
      allergens: item.allergens ?? [],
      modifierGroups: (item.modifierGroups ?? []) as never,
      isAvailable: true,
    };
    await admin.menuItem.upsert({
      where: { id },
      create: { id, tenantId, outletId: restaurantId, ...data },
      update: data,
    });
  }

  // Daily special over the demo season.
  if (o.special) {
    const id = seedId(`daily-special:${slug}:${o.special.itemKey}`);
    const menuItemId =
      itemIds.get(o.special.itemKey) ?? seedId(`menu-item:${slug}:${o.special.itemKey}`);
    const data = {
      menuItemId,
      fromDate: new Date('2026-12-15'),
      toDate: new Date('2027-01-15'),
      currency: SEED_CURRENCY,
      specialPrice: BigInt(o.special.price),
    };
    await admin.dailySpecial.upsert({
      where: { id },
      create: { id, tenantId, outletId: restaurantId, ...data },
      update: data,
    });
  }

  return { tables: o.tables.length, items: o.items.length, categories: o.categories.length };
}
