/**
 * DEMO CONTENT. Everything in this file is placeholder marketing content shown by the public
 * portal until the hotel's own catalogue is exposed by the portal API (room types, spa,
 * restaurant, activities, reviews). Prices, quotes and names are fictional.
 *
 * Hotel-owned data always wins: `photoUrl` on an item (e.g. a room type photo from the API)
 * takes precedence over the bundled demo photo, and contact details come from the branding.
 */
import type { IconName } from './components/Icon';
import type { DemoPhotoKey } from './media/photos';

export interface Localized {
  fr: string;
  en: string;
}

export type SectionId = 'accommodations' | 'spa' | 'restaurant' | 'activities';

export interface DemoAccommodation {
  id: string;
  name: Localized;
  blurb: Localized;
  /** Nightly rate in XOF (integer, no decimals). */
  priceFrom: number;
  currency: string;
  sleeps: number;
  surface: number;
  amenities: IconName[];
  photo: DemoPhotoKey;
  /** Photo uploaded by the hotel for this room type; overrides `photo` when set. */
  photoUrl?: string | null;
}

/** Gallery photos (with alt text) shown on each section page. */
export interface DemoGalleryItem {
  photo: DemoPhotoKey;
  alt: Localized;
}

export const demoGalleries: Record<SectionId, DemoGalleryItem[]> = {
  accommodations: [
    {
      photo: 'room-classic',
      alt: { fr: 'Chambre classique avec lit double', en: 'Classic room with double bed' },
    },
    {
      photo: 'room-deluxe',
      alt: { fr: 'Chambre deluxe et portes-fenêtres', en: 'Deluxe room with French doors' },
    },
    {
      photo: 'suite',
      alt: { fr: 'Suite ouverte avec salle de bain vitrée', en: 'Open suite with glass bathroom' },
    },
    { photo: 'bathroom', alt: { fr: 'Salle de bain avec baignoire', en: 'Bathroom with bathtub' } },
    { photo: 'lobby', alt: { fr: 'Hall et salon de l’hôtel', en: 'Hotel lobby and lounge' } },
    {
      photo: 'exterior',
      alt: { fr: 'Façade de l’hôtel et palmiers', en: 'Hotel facade and palm trees' },
    },
  ],
  spa: [
    {
      photo: 'spa',
      alt: { fr: 'Serviette, bougie et fleurs du spa', en: 'Spa towel, candle and flowers' },
    },
    {
      photo: 'bathroom',
      alt: { fr: 'Baignoire de la salle de soins', en: 'Treatment room bathtub' },
    },
    { photo: 'garden', alt: { fr: 'Patio tropical du spa', en: 'Tropical spa patio' } },
    { photo: 'pool', alt: { fr: 'Piscine au crépuscule', en: 'Pool at dusk' } },
    {
      photo: 'suite',
      alt: { fr: 'Suite ouverte, ambiance calme', en: 'Open suite, calm atmosphere' },
    },
    { photo: 'lagoon', alt: { fr: 'Plage et palmier', en: 'Beach and palm tree' } },
  ],
  restaurant: [
    {
      photo: 'dish',
      alt: { fr: 'Plats de la carte vus de dessus', en: 'Dishes from the menu, seen from above' },
    },
    {
      photo: 'restaurant',
      alt: { fr: 'Terrasse du restaurant en bord de mer', en: 'Seaside restaurant terrace' },
    },
    { photo: 'bar', alt: { fr: 'Le bar', en: 'The bar' } },
    { photo: 'garden', alt: { fr: 'Patio végétal', en: 'Green patio' } },
    { photo: 'pool', alt: { fr: 'Piscine au crépuscule', en: 'Pool at dusk' } },
    { photo: 'lobby', alt: { fr: 'Hall et salon', en: 'Lobby and lounge' } },
  ],
  activities: [
    {
      photo: 'snorkel',
      alt: { fr: 'Banc de poissons vu en snorkeling', en: 'School of fish seen while snorkeling' },
    },
    { photo: 'lagoon', alt: { fr: 'Plage et palmier', en: 'Beach and palm tree' } },
    { photo: 'garden', alt: { fr: 'Jardin tropical', en: 'Tropical garden' } },
    {
      photo: 'hero',
      alt: { fr: 'Piscine tropicale et bungalows', en: 'Tropical pool and bungalows' },
    },
    { photo: 'pool', alt: { fr: 'Piscine au crépuscule', en: 'Pool at dusk' } },
    {
      photo: 'exterior',
      alt: { fr: 'Façade de l’hôtel et palmiers', en: 'Hotel facade and palm trees' },
    },
  ],
};

export function pick(value: Localized, language: string): string {
  return language === 'en' ? value.en : value.fr;
}
