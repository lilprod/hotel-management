import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { formatMoney, money } from '@hm/shared';

import { useSite } from '../api/portal';
import { AccommodationCard } from '../components/AccommodationCard';
import { Gallery } from '../components/Gallery';
import { Icon } from '../components/Icon';
import { PageHero } from '../components/PageHero';
import { demoGalleries, demoSections, pick } from '../demo-content';
import type { SectionId } from '../demo-content';
import { Reveal } from '../lib/Reveal';
import { accommodationCards } from '../site-content';
import type { DemoPhotoKey } from '../media/photos';
import NotFoundPage from './NotFoundPage';
import './sections.css';

export type SectionKey = SectionId;

interface Offer {
  key: string;
  name: string;
  desc: string;
  price?: number;
  currency: string;
  duration?: string;
}

const heroPhoto: Record<SectionId, DemoPhotoKey> = {
  accommodations: 'exterior',
  spa: 'spa',
  restaurant: 'restaurant',
  activities: 'snorkel',
};

/** Public content section (accommodations, spa, restaurant, activities): banner, offers, gallery. */
export default function SectionPage({ section }: { section: SectionKey }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { site } = useSite();
  const gallery = demoGalleries[section].map((g) => ({ demo: g.photo, alt: pick(g.alt, lang) }));

  // The hotel's own offers when the API answered; the demo content otherwise.
  const offers: Offer[] =
    section === 'accommodations'
      ? []
      : section === 'spa' && site?.spa
        ? site.spa.services.map((x) => ({
            key: x.id,
            name: x.name,
            desc: '',
            price: x.price,
            currency: x.currency,
            duration: `${x.durationMin} min`,
          }))
        : section === 'restaurant' && site?.restaurant
          ? site.restaurant.outlets.map((x) => ({
              key: x.id,
              name: x.name,
              desc: '',
              currency: 'XOF',
            }))
          : section === 'activities' && site?.activities
            ? site.activities.items.map((x) => ({
                key: x.id,
                name: x.name,
                desc: x.description ?? '',
                price: x.pricePerPerson,
                currency: x.currency,
                ...(x.durationMin ? { duration: `${x.durationMin} min` } : {}),
              }))
            : demoSections[section].offers.map((o) => ({
                key: o.name.fr,
                name: pick(o.name, lang),
                desc: pick(o.desc, lang),
                ...(o.price ? { price: o.price } : {}),
                currency: 'XOF',
                ...(o.duration ? { duration: pick(o.duration, lang) } : {}),
              }));
  const intro =
    section === 'spa'
      ? site?.spa?.text
      : section === 'restaurant'
        ? site?.restaurant?.text
        : section === 'activities'
          ? site?.activities?.text
          : site?.hotel.intro;

  // A section the plan does not include does not exist for the visitor.
  if (site && section !== 'accommodations' && !site.features[section]) return <NotFoundPage />;

  return (
    <>
      <PageHero
        titleId="section-title"
        title={t(`pages:sections.${section}.title`)}
        lead={t(`pages:sections.${section}.lead`)}
        photo={heroPhoto[section]}
      />

      <section className="section section-intro" aria-labelledby="offers-title">
        <div className="container">
          <Reveal className="intro-text">
            <p className="intro-lead">{intro ?? t(`pages:sections.${section}.intro`)}</p>
          </Reveal>
          <h2 id="offers-title" className="section-title">
            {t(`pages:sections.${section}.offersTitle`)}
          </h2>

          {section === 'accommodations' ? (
            <ul className="unit-grid is-large">
              {accommodationCards(site).map((unit, i) => (
                <li key={unit.id}>
                  <Reveal delay={i * 100}>
                    <AccommodationCard unit={unit} featured />
                  </Reveal>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="offer-list">
              {offers.map((offer, i) => (
                <li key={offer.key}>
                  <Reveal delay={i * 90} className="offer">
                    <div className="offer-main">
                      <h3>{offer.name}</h3>
                      {offer.desc ? <p>{offer.desc}</p> : null}
                    </div>
                    <p className="offer-side">
                      {offer.price ? (
                        <strong>
                          <span className="offer-from">{t('pages:sections.from')} </span>
                          {formatMoney(money(offer.price, offer.currency))}
                        </strong>
                      ) : null}
                      {offer.duration ? (
                        <span className="offer-duration">
                          <Icon name="clock" size={16} />
                          {offer.duration}
                        </span>
                      ) : null}
                    </p>
                  </Reveal>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="section section-gallery" aria-labelledby="gallery-title">
        <div className="container">
          <h2 id="gallery-title" className="section-title">
            {t(`pages:sections.${section}.galleryTitle`)}
          </h2>
          <Gallery photos={gallery} />
          <p className="section-cta">
            <Link className="button" to="/booking">
              {t('pages:sections.bookCta')}
            </Link>
          </p>
        </div>
      </section>
    </>
  );
}
