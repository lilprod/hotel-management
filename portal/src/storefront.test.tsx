import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUiStore } from '@hm/ui/core';

import type { SiteContent } from './api/portal';
import i18n from './i18n';
import { inputToIso, isoToInput, shortDate } from './lib/dates';
import { SITE, json, renderApp, signOut, stubApi } from './test-utils';

const site = (
  features: Partial<SiteContent['features']>,
  hotel: Partial<SiteContent['hotel']> = {},
): SiteContent => {
  const s = SITE(features);
  return { ...s, hotel: { ...s.hotel, ...hotel } };
};

beforeEach(async () => {
  window.localStorage.clear();
  useUiStore.setState({ mode: 'light', language: 'fr' });
  await i18n.changeLanguage('fr');
  signOut();
});
afterEach(() => vi.unstubAllGlobals());

describe('storefront content comes from the tenant and its plan', () => {
  it('Standard plan: own address, no spa / restaurant claims, request aside only', async () => {
    stubApi([
      (c) =>
        c.path === '/site'
          ? json(
              200,
              site(
                { booking: false, spa: false, restaurant: false, activities: false },
                { name: 'Hôtel Kpalimé', address: 'Route des collines', city: 'Kpalimé' },
              ),
            )
          : undefined,
    ]);
    renderApp('/');
    const footer = await screen.findByRole('contentinfo');
    expect(await within(footer).findByText('Route des collines, Kpalimé')).toBeInTheDocument();
    expect(screen.queryByText(/Boulevard de la Marina/)).not.toBeInTheDocument();
    const highlights = screen.queryByRole('region', { name: "Les atouts de l'hôtel" });
    expect(highlights).not.toBeInTheDocument();
    expect(screen.queryByText('Piscine')).not.toBeInTheDocument();
    expect(screen.queryByText('Spa')).not.toBeInTheDocument();
    expect(screen.queryByText('Restaurant')).not.toBeInTheDocument();
  });

  it('Standard plan: the booking page only offers the stay request', async () => {
    stubApi([(c) => (c.path === '/site' ? json(200, site({ booking: false })) : undefined)]);
    renderApp('/booking');
    expect(await screen.findByText('Sans engagement')).toBeInTheDocument();
    expect(screen.queryByText('Réservation simple')).not.toBeInTheDocument();
  });

  it('Medium plan: highlights follow the modules of the plan', async () => {
    stubApi([
      (c) =>
        c.path === '/site'
          ? json(200, site({ spa: true, restaurant: true, activities: false }))
          : undefined,
    ]);
    renderApp('/');
    const region = await screen.findByRole('region', { name: "Les atouts de l'hôtel" });
    expect(within(region).getByText('Spa')).toBeInTheDocument();
    expect(within(region).getByText('Restaurant')).toBeInTheDocument();
    expect(within(region).queryByText('Activités')).not.toBeInTheDocument();
    expect(within(region).queryByText('Piscine')).not.toBeInTheDocument();
  });
});

describe('dates', () => {
  it('formats and parses day-first dates, rejecting impossible days', () => {
    expect(isoToInput('2027-01-10')).toBe('10/01/2027');
    expect(inputToIso('10/01/2027')).toBe('2027-01-10');
    expect(inputToIso('31/02/2027')).toBe('');
    expect(inputToIso('10/01')).toBe('');
    expect(shortDate('2027-01-10', 'fr')).toBe('10 janv. 2027');
  });
});
