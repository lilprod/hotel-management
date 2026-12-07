import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUiStore } from '@hm/ui/core';

import type { Availability } from './api/portal';
import i18n from './i18n';
import { SITE, json, renderApp, signOut, stubApi } from './test-utils';

const URL_PATH = '/booking?checkIn=2026-12-20&checkOut=2026-12-22&adults=2&children=0';

const AVAILABILITY = (deposit: Partial<Availability['options']['deposit']> = {}): Availability => ({
  propertyId: 'p1',
  arrival: '2026-12-20',
  departure: '2026-12-22',
  nights: 2,
  options: {
    deposit: {
      required: false,
      percent: 30,
      methods: ['MIXX', 'MOOV_MONEY', 'BANK_TRANSFER'],
      instructions: { MIXX: 'Envoyez au 90 11 22 33 (Hôtel Démo).' },
      ...deposit,
    },
    holdHours: 24,
    extras: [{ code: 'airport', label: 'Transfert aéroport', unit: 'STAY', unitPrice: 15000 }],
  },
  items: [
    {
      roomTypeId: 'rt1',
      name: 'Chambre Standard',
      description: 'Calme, climatisée.',
      beds: null,
      sizeM2: 22,
      maxAdults: 2,
      amenities: [],
      photos: [],
      ratePlans: [
        {
          ratePlanId: 'rp1',
          name: 'BB',
          mealPlan: null,
          total: 74800,
          subtotal: 60000,
          taxTotal: 14800,
          taxes: [
            { code: 'TVA18', name: 'TVA 18 %', inclusive: false, amount: 10800 },
            { code: 'TAXE_SEJOUR', name: 'Taxe de séjour', inclusive: false, amount: 4000 },
          ],
          depositAmount: 22440,
          currency: 'XOF',
        },
      ],
    },
  ],
});

const RESULT = {
  reservation: {
    id: 'r1',
    number: 'RES-2026-000201',
    status: 'PENDING',
    arrival: '2026-12-20',
    departure: '2026-12-22',
    total: 74800,
    subtotal: 60000,
    taxTotal: 14800,
    taxes: [
      { code: 'TVA18', name: 'TVA 18 %', inclusive: false, amount: 10800 },
      { code: 'TAXE_SEJOUR', name: 'Taxe de séjour', inclusive: false, amount: 4000 },
    ],
    currency: 'XOF',
    expiresAt: '2026-12-05T10:00:00.000Z',
  },
  deposit: null,
};

async function runAxe(root: Element) {
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

beforeEach(async () => {
  window.localStorage.clear();
  useUiStore.setState({ mode: 'light', language: 'fr' });
  await i18n.changeLanguage('fr');
  signOut();
});
afterEach(() => vi.unstubAllGlobals());

describe('booking path', () => {
  it('searches, picks a room, books at the hotel with an Idempotency-Key and shows the hold', async () => {
    const user = userEvent.setup();
    const calls = stubApi([
      (c) => (c.path === '/site' ? json(200, SITE()) : undefined),
      (c) => (c.path === '/site/availability' ? json(200, AVAILABILITY()) : undefined),
      (c) =>
        c.path === '/site/booking-quote'
          ? json(200, {
              currency: 'XOF',
              stayTotal: 74800,
              extras: [{ code: 'airport', label: 'Transfert aéroport', qty: 1, unitPrice: 15000, amount: 15000 }],
              extrasTotal: 15000,
              total: 89800,
              depositAmount: 26940,
            })
          : undefined,
      (c) => (c.method === 'POST' && c.path === '/bookings' ? json(201, RESULT) : undefined),
    ]);
    renderApp(URL_PATH);

    expect(await screen.findByText('Chambre Standard')).toBeInTheDocument();
    expect(screen.getByText(/74\s?800/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choisir Chambre Standard' }));

    await user.type(screen.getByLabelText('Prénom'), 'Afi');
    await user.type(screen.getByLabelText('Nom'), 'Ayivi');
    await user.type(screen.getByLabelText('Adresse e-mail'), 'afi@example.com');
    await user.type(screen.getByLabelText('Téléphone'), '+228 90 11 22 33');
    expect(screen.getByText(/15\s?000/u)).toBeInTheDocument(); // the service shows its catalogue price
    await user.click(screen.getByRole('checkbox', { name: /Transfert aéroport/ }));
    // total with the service, priced by the server
    await waitFor(() => expect(screen.getAllByText(/89\s?800/u).length).toBeGreaterThan(0));
    await user.click(screen.getByRole('button', { name: 'Réserver' }));

    expect(await screen.findByText('RES-2026-000201')).toBeInTheDocument();
    expect(screen.getByText(/Chambre retenue jusqu'au/)).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST' && c.path === '/bookings')!;
    expect(post.headers['idempotency-key']).toBeTruthy();
    expect(post.body).toMatchObject({
      arrival: '2026-12-20',
      departure: '2026-12-22',
      rooms: [{ roomTypeId: 'rt1', ratePlanId: 'rp1', adults: 2, children: 0 }],
      guest: { firstName: 'Afi', lastName: 'Ayivi', email: 'afi@example.com' },
      extras: ['airport'],
      payment: { mode: 'AT_HOTEL' },
      locale: 'fr',
    });
    // The price is never sent: the server computes it.
    expect(JSON.stringify(post.body)).not.toContain('60000');
  });

  it('requires the transaction reference of a declared deposit and sends it with the method', async () => {
    const user = userEvent.setup();
    const calls = stubApi([
      (c) => (c.path === '/site' ? json(200, SITE()) : undefined),
      (c) =>
        c.path === '/site/availability' ? json(200, AVAILABILITY({ required: true })) : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/bookings'
          ? json(201, { ...RESULT, deposit: { id: 'd1', amount: 18000, status: 'SUBMITTED' } })
          : undefined,
    ]);
    renderApp(URL_PATH);
    await user.click(await screen.findByRole('button', { name: 'Choisir Chambre Standard' }));
    // Deposit only: no "pay at the hotel" option, the instructions of the method are shown.
    expect(screen.queryByLabelText("Payer à l'hôtel")).not.toBeInTheDocument();
    expect(screen.getByText('Envoyez au 90 11 22 33 (Hôtel Démo).')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Prénom'), 'Afi');
    await user.type(screen.getByLabelText('Nom'), 'Ayivi');
    await user.type(screen.getByLabelText('Adresse e-mail'), 'afi@example.com');
    await user.click(screen.getByRole('button', { name: 'Réserver' }));
    expect(
      await screen.findByText('Indiquez la référence de la transaction (3 caractères minimum).'),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/bookings')).toBe(false);

    await user.type(screen.getByLabelText('Référence de la transaction'), 'MX-2026-0042');
    await user.click(screen.getByRole('button', { name: 'Réserver' }));
    expect(await screen.findByText(/Acompte déclaré/)).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST' && c.path === '/bookings')!;
    expect(post.body).toMatchObject({
      payment: { mode: 'DEPOSIT', deposit: { method: 'MIXX', reference: 'MX-2026-0042' } },
    });
  });

  it('offers a non-binding request, with no room or price, on the Standard plan', async () => {
    const user = userEvent.setup();
    const calls = stubApi([
      (c) => (c.path === '/site' ? json(200, SITE({ booking: false })) : undefined),
      (c) =>
        c.method === 'POST' && c.path === '/bookings/requests'
          ? json(201, { id: 'q1', status: 'SUBMITTED' })
          : undefined,
    ]);
    renderApp(URL_PATH);
    expect(await screen.findByRole('heading', { name: 'Demande de séjour' })).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/site/availability')).toBe(false);
    await user.type(screen.getByLabelText('Prénom'), 'Mawuena');
    await user.type(screen.getByLabelText('Nom'), 'Adjovi');
    await user.type(screen.getByLabelText('Adresse e-mail'), 'mawuena@example.com');
    await user.click(screen.getByRole('button', { name: 'Envoyer ma demande' }));
    expect(await screen.findByText(/l'hôtel revient vers vous/)).toBeInTheDocument();
    const post = calls.find((c) => c.path === '/bookings/requests')!;
    expect(post.headers['idempotency-key']).toBeTruthy();
    expect(post.body).toMatchObject({ arrival: '2026-12-20', departure: '2026-12-22', adults: 2 });
  });

  it('falls back to the request form when the API answers 402 (plan without booking)', async () => {
    stubApi([
      (c) => (c.path === '/site' ? json(500, { title: 'x' }) : undefined),
      (c) =>
        c.path === '/site/availability'
          ? json(402, { title: 'Plan', code: 'FEATURE_NOT_IN_PLAN' })
          : undefined,
    ]);
    renderApp(URL_PATH);
    expect(await screen.findByRole('heading', { name: 'Demande de séjour' })).toBeInTheDocument();
  });

  it('hides the sections the plan does not include', async () => {
    stubApi([
      (c) => (c.path === '/site' ? json(200, SITE({ spa: false, restaurant: false })) : undefined),
    ]);
    renderApp('/');
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Spa' })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('link', { name: 'Restaurant' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Activités' }).length).toBeGreaterThan(0);
  });

  it('has no axe violations on the results, the contact step and the request form', async () => {
    const user = userEvent.setup();
    stubApi([
      (c) => (c.path === '/site' ? json(200, SITE()) : undefined),
      (c) => (c.path === '/site/availability' ? json(200, AVAILABILITY()) : undefined),
    ]);
    const { container, unmount } = renderApp(URL_PATH);
    await screen.findByText('Chambre Standard');
    expect(await runAxe(container)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Choisir Chambre Standard' }));
    await screen.findByRole('button', { name: 'Réserver' });
    expect(await runAxe(container)).toEqual([]);
    unmount();

    stubApi([(c) => (c.path === '/site' ? json(200, SITE({ booking: false })) : undefined)]);
    const second = renderApp(URL_PATH);
    await screen.findByRole('heading', { name: 'Demande de séjour' });
    expect(await runAxe(second.container)).toEqual([]);
  });
});
