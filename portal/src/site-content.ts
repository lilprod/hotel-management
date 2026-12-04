import type { SiteContent, UnitType } from './api/portal';
import type { IconName } from './components/Icon';
import { demoAccommodations } from './demo-content';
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

/** The hotel's own unit types when the API answered with some, the demo catalogue otherwise. */
export function accommodationCards(site: SiteContent | undefined): DemoAccommodation[] {
  return site && site.unitTypes.length ? site.unitTypes.map(unitToCard) : demoAccommodations;
}
