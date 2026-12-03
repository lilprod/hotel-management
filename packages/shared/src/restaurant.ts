/**
 * Restaurant / points of sale (L11, OP-50..OP-54, EX-44): dietary tags, the 14 regulated allergens,
 * allergy matching against the free-text guest allergy preference, and shared labels.
 */

type Labels = { fr: string; en: string };

/** Dietary labels of a menu item (`menu_items.dietary_tags`). */
export const DIETARY_TAGS = [
  'VEGETARIAN',
  'VEGAN',
  'HALAL',
  'KOSHER',
  'GLUTEN_FREE',
  'LACTOSE_FREE',
  'PORK_FREE',
  'SPICY',
] as const;
export type DietaryTag = (typeof DIETARY_TAGS)[number];
export const DIETARY_TAG_LABELS: Record<DietaryTag, Labels> = {
  VEGETARIAN: { fr: 'Végétarien', en: 'Vegetarian' },
  VEGAN: { fr: 'Vegan', en: 'Vegan' },
  HALAL: { fr: 'Halal', en: 'Halal' },
  KOSHER: { fr: 'Casher', en: 'Kosher' },
  GLUTEN_FREE: { fr: 'Sans gluten', en: 'Gluten-free' },
  LACTOSE_FREE: { fr: 'Sans lactose', en: 'Lactose-free' },
  PORK_FREE: { fr: 'Sans porc', en: 'Pork-free' },
  SPICY: { fr: 'Épicé', en: 'Spicy' },
};

/** The 14 allergens that must be declared (EU 1169/2011 list, used as the reference list). */
export const ALLERGENS = [
  'GLUTEN',
  'CRUSTACEANS',
  'EGGS',
  'FISH',
  'PEANUTS',
  'SOY',
  'MILK',
  'TREE_NUTS',
  'CELERY',
  'MUSTARD',
  'SESAME',
  'SULPHITES',
  'LUPIN',
  'MOLLUSCS',
] as const;
export type Allergen = (typeof ALLERGENS)[number];
export const ALLERGEN_LABELS: Record<Allergen, Labels> = {
  GLUTEN: { fr: 'Gluten', en: 'Gluten' },
  CRUSTACEANS: { fr: 'Crustacés', en: 'Crustaceans' },
  EGGS: { fr: 'Œufs', en: 'Eggs' },
  FISH: { fr: 'Poisson', en: 'Fish' },
  PEANUTS: { fr: 'Arachides', en: 'Peanuts' },
  SOY: { fr: 'Soja', en: 'Soy' },
  MILK: { fr: 'Lait', en: 'Milk' },
  TREE_NUTS: { fr: 'Fruits à coque', en: 'Tree nuts' },
  CELERY: { fr: 'Céleri', en: 'Celery' },
  MUSTARD: { fr: 'Moutarde', en: 'Mustard' },
  SESAME: { fr: 'Sésame', en: 'Sesame' },
  SULPHITES: { fr: 'Sulfites', en: 'Sulphites' },
  LUPIN: { fr: 'Lupin', en: 'Lupin' },
  MOLLUSCS: { fr: 'Mollusques', en: 'Molluscs' },
};

/** Keywords (accent-free, lower case) a free-text allergy can use to name an allergen. */
const ALLERGEN_KEYWORDS: Record<Allergen, readonly string[]> = {
  GLUTEN: ['gluten', 'ble', 'wheat', 'farine', 'flour', 'coeliaque', 'celiac', 'coeliac', 'seigle'],
  CRUSTACEANS: [
    'crustace',
    'crevette',
    'shrimp',
    'prawn',
    'crabe',
    'crab',
    'homard',
    'lobster',
    'langoust',
  ],
  EGGS: ['oeuf', 'egg'],
  FISH: ['poisson', 'fish'],
  PEANUTS: ['arachide', 'cacahu', 'peanut', 'groundnut'],
  SOY: ['soja', 'soy'],
  MILK: ['lait', 'lactose', 'milk', 'dairy', 'laitier', 'fromage', 'cheese'],
  TREE_NUTS: [
    'fruits a coque',
    'fruit a coque',
    'tree nut',
    'noix',
    'amande',
    'almond',
    'noisette',
    'hazelnut',
    'cajou',
    'cashew',
    'pistache',
    'pistachio',
    'pecan',
    'walnut',
  ],
  CELERY: ['celeri', 'celery'],
  MUSTARD: ['moutarde', 'mustard'],
  SESAME: ['sesame'],
  SULPHITES: ['sulfite', 'sulphite'],
  LUPIN: ['lupin'],
  MOLLUSCS: [
    'mollusque',
    'mollusc',
    'mollusk',
    'moule',
    'mussel',
    'huitre',
    'oyster',
    'calamar',
    'squid',
    'escargot',
    'poulpe',
    'octopus',
  ],
};

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/œ/g, 'oe')
    .trim();

/**
 * Allergens named by the free-text allergies of a guest ("arachides", "Lactose", "PEANUTS",
 * "fruits de mer"…). Unknown words match nothing: they stay readable in the alert.
 */
export function matchAllergens(allergies: readonly string[]): Allergen[] {
  const found = new Set<Allergen>();
  for (const raw of allergies) {
    const text = normalize(raw);
    if (!text) continue;
    for (const code of ALLERGENS) {
      const name = code.toLowerCase();
      if (text === name || text === name.replace(/_/g, ' ')) {
        found.add(code);
        continue;
      }
      if (ALLERGEN_KEYWORDS[code].some((k) => text.includes(k))) found.add(code);
    }
    if (/fruits? de mer|seafood/.test(text)) {
      found.add('CRUSTACEANS');
      found.add('MOLLUSCS');
    }
  }
  return [...found];
}

export interface AllergyConflict {
  allergen: Allergen;
  /** The guest allergy text that raised the conflict. */
  allergy: string;
}

/** Allergens of an item that the guest declared an allergy to (EX-44). */
export function allergyConflicts(
  guestAllergies: readonly string[],
  itemAllergens: readonly string[],
): AllergyConflict[] {
  const out: AllergyConflict[] = [];
  const item = new Set(itemAllergens);
  for (const allergy of guestAllergies) {
    for (const allergen of matchAllergens([allergy]))
      if (item.has(allergen) && !out.some((c) => c.allergen === allergen))
        out.push({ allergen, allergy });
  }
  return out;
}

/** Outlet types (doc 04 `outlets.type`) handled by the restaurant module. */
export const OUTLET_TYPES = ['RESTAURANT', 'BAR', 'ROOM_SERVICE'] as const;
export type OutletKind = (typeof OUTLET_TYPES)[number];

/** Table statuses of the live floor view (derived from tables, orders and reservations). */
export const FLOOR_STATUSES = [
  'FREE',
  'OCCUPIED',
  'RESERVED',
  'BILL_REQUESTED',
  'OUT_OF_SERVICE',
] as const;
export type FloorStatus = (typeof FLOOR_STATUSES)[number];

/** Resident priority of the table reservations. */
export const RESIDENT_PRIORITY_MODES = ['NONE', 'ADVANCE_WINDOW', 'QUOTA'] as const;
export type ResidentPriorityMode = (typeof RESIDENT_PRIORITY_MODES)[number];
