import type { SiteContent, UnitType } from './api/portal';
import type { IconName } from './components/Icon';
import type { DemoAccommodation } from './demo-content';
import type { DemoPhotoKey } from './media/photos';

const ICONS: ReadonlySet<string> = new Set([
  'ac',
  'wifi',
  'tv',
  'coffee',
  'balcony',
  'bath',
  'pool',
]);
const FALLBACK_PHOTOS: DemoPhotoKey[] = ['room-classic', 'room-deluxe'];

/** A unit type of the hotel (API) as a card; photos uploaded by the hotel win over the demo ones. */
export function unitToCard(u: UnitType, index: number): DemoAccommodation {
  return {
    id: u.id,
    name: { fr: u.name, en: u.name },
    blurb: { fr: u.description ?? '', en: u.description ?? '' },
    priceFrom: u.fromPrice?.amount ?? 0,
    currency: u.fromPrice?.currency ?? 'XOF',
    sleeps: u.maxAdults + u.maxChildren,
    surface: u.sizeM2 ?? 0,
    amenities: u.amenities.filter((a) => ICONS.has(a)) as IconName[],
    photo: FALLBACK_PHOTOS[index % FALLBACK_PHOTOS.length] ?? 'room-classic',
    photoUrl: u.photos[0] ?? null,
  };
}

/** The hotel's own unit types only: nothing is shown before (or without) the tenant's data. */
export function accommodationCards(site: SiteContent | undefined): DemoAccommodation[] {
  return site ? site.unitTypes.map(unitToCard) : [];
}

const AMENITY_HIGHLIGHTS = ['pool', 'wifi', 'shuttle'] as const;

/**
 * Selling points of the hotel, all derived from the tenant: the amenities of its unit types and
 * the modules of its plan (restaurant, spa, activities). No claim the tenant did not make.
 */
export function highlightsOf(site: SiteContent | undefined): { icon: IconName; key: string }[] {
  if (!site) return [];
  const amenities = new Set(site.unitTypes.flatMap((u) => u.amenities));
  const out: { icon: IconName; key: string }[] = AMENITY_HIGHLIGHTS.filter((k) =>
    amenities.has(k),
  ).map((k) => ({ icon: k as IconName, key: k }));
  if (site.features.restaurant) out.push({ icon: 'restaurant', key: 'restaurant' });
  if (site.features.spa) out.push({ icon: 'spa', key: 'spa' });
  if (site.features.activities) out.push({ icon: 'compass', key: 'activities' });
  return out;
}
