import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUiStore } from '@hm/ui/core';

import type { MyReservation } from './api/portal';
import i18n from './i18n';
import { SITE, json, renderApp, signIn, signOut, stubApi } from './test-utils';

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({ on: () => undefined, off: () => undefined, disconnect: () => undefined })),
}));

const RES = (over: Partial<MyReservation> = {}): MyReservation => ({
  id: 'r1',
  number: 'RES-2026-000301',
  status: 'CONFIRMED',
  channel: 'PORTAL',
  arrival: '2026-12-20',
  departure: '2026-12-22',
  adults: 2,
  children: 0,
  currency: 'XOF',
  total: 60000,
  subtotal: 60000,
  taxTotal: 0,
  taxes: [],
  depositDue: 18000,
  expiresAt: null,
  rooms: [{ id: 'rr1', roomType: 'Chambre Standard', roomNumber: null, adults: 2, children: 0 }],
  deposits: [],
  isBooker: true,
  canModify: true,
  canCancel: true,
  canDeclareDeposit: false,
  cancelledAt: null,
  ...over,
});

const base = [(c: { path: string }) => (c.path === '/site' ? json(200, SITE()) : undefined)];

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

describe('account area', () => {
  it('sends a signed-out visitor to the login page', async () => {
    stubApi([
      ...base,
      (c) => (c.path === '/auth/refresh' ? json(401, { title: 'no' }) : undefined),
    ]);
    renderApp('/account/reservations');
    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
  });

  it('lists my reservations and opens one', async () => {
    signIn();
    const calls = stubApi([
      ...base,
      (c) => (c.path === '/me/reservations' ? json(200, { items: [RES()] }) : undefined),
      (c) => (c.path === '/me/reservations/r1' ? json(200, RES()) : undefined),
    ]);
    const user = userEvent.setup();
    renderApp('/account/reservations');
    await user.click(await screen.findByRole('link', { name: 'RES-2026-000301' }));
    // The list badge also reads "Confirmée": wait for the detail page itself.
    expect(await screen.findByText('Retour aux réservations')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Annuler la réservation' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Confirmée')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/me/reservations/r1')).toBe(true);
    expect(screen.getByRole('button', { name: 'Annuler la réservation' })).toBeInTheDocument();
  });

  it('shows the exact fee and sends it only once the guest accepted it', async () => {
    signIn();
    const calls = stubApi([
      ...base,
      (c) =>
        c.path === '/me/reservations/r1' && c.method === 'GET' ? json(200, RES()) : undefined,
      (c) =>
        c.path === '/me/reservations/r1/cancellation'
          ? json(200, { penalty: 30000, computed: 30000, currency: 'XOF', lines: [] })
          : undefined,
      (c) =>
        c.path === '/me/reservations/r1/cancel'
          ? json(200, RES({ status: 'CANCELLED' }))
          : undefined,
    ]);
    const user = userEvent.setup();
    renderApp('/account/reservations/r1');
    await user.click(await screen.findByRole('button', { name: 'Annuler la réservation' }));
    expect(await screen.findByText(/frais d'annulation de/)).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: "Confirmer l'annulation" });
    expect(confirm).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: "J'accepte ces frais d'annulation" }));
    await user.click(confirm);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/cancel'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/cancel'))!.body).toEqual({ acceptPenalty: 30000 });
  });

  it('re-quotes a change before applying it', async () => {
    signIn();
    const calls = stubApi([
      ...base,
      (c) =>
        c.path === '/me/reservations/r1' && c.method === 'GET' ? json(200, RES()) : undefined,
      (c) =>
        c.path === '/me/reservations/r1/quote'
          ? json(200, {
              arrival: '2026-12-20',
              departure: '2026-12-23',
              currency: 'XOF',
              currentTotal: 60000,
              newTotal: 90000,
              difference: 30000,
            })
          : undefined,
      (c) =>
        c.method === 'PATCH' && c.path === '/me/reservations/r1' ? json(200, RES()) : undefined,
    ]);
    const user = userEvent.setup();
    renderApp('/account/reservations/r1');
    const departure = await screen.findByLabelText('Départ');
    await user.clear(departure);
    await user.type(departure, '23/12/2026');
    await user.click(screen.getByRole('button', { name: 'Calculer le nouveau prix' }));
    expect(await screen.findByText(/nouveau total/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirmer la modification' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({
      departure: '2026-12-23',
    });
  });

  it('declares a deposit with an Idempotency-Key', async () => {
    signIn();
    const calls = stubApi([
      ...base,
      (c) =>
        c.path === '/me/reservations/r1' && c.method === 'GET'
          ? json(200, RES({ status: 'PENDING', canDeclareDeposit: true }))
          : undefined,
      (c) => (c.path === '/me/reservations/r1/deposits' ? json(201, { id: 'd1' }) : undefined),
    ]);
    const user = userEvent.setup();
    renderApp('/account/reservations/r1');
    await user.type(await screen.findByLabelText('Référence de la transaction'), 'MV-77-12');
    await user.click(screen.getByRole('button', { name: 'Déclarer mon acompte' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/deposits'))).toBe(true));
    const post = calls.find((c) => c.path.endsWith('/deposits'))!;
    expect(post.headers['idempotency-key']).toBeTruthy();
    expect(post.body).toEqual({ method: 'MIXX', reference: 'MV-77-12' });
  });

  it('sends an in-stay request and shows its status', async () => {
    signIn();
    const calls = stubApi([
      ...base,
      (c) =>
        c.path === '/me/stay'
          ? json(200, {
              stay: {
                stayId: 's1',
                propertyId: 'p1',
                reservationId: 'r1',
                roomNumber: '204',
                departure: '2026-12-22',
              },
            })
          : undefined,
      (c) =>
        c.method === 'GET' && c.path === '/me/requests'
          ? json(200, {
              items: [
                {
                  id: 'q1',
                  type: 'AMENITY',
                  details: 'Deux serviettes',
                  status: 'IN_PROGRESS',
                  createdAt: '2026-12-21T08:00:00Z',
                  updatedAt: '2026-12-21T08:05:00Z',
                },
              ],
            })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/me/requests' ? json(201, { id: 'q2' }) : undefined,
    ]);
    const user = userEvent.setup();
    renderApp('/account/stay');
    expect(await screen.findByText('En cours')).toBeInTheDocument();
    expect(screen.getByText('Chambre 204', { exact: false })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Détails'), 'Un oreiller en plus');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/me/requests')).toBe(true),
    );
    expect(calls.find((c) => c.method === 'POST' && c.path === '/me/requests')!.body).toMatchObject(
      {
        type: 'AMENITY',
        details: 'Un oreiller en plus',
      },
    );
  });

  it('shows invoices, payments and loyalty only when the plan has it', async () => {
    signIn();
    stubApi([
      (c) => (c.path === '/site' ? json(200, SITE({ loyalty: false })) : undefined),
      (c) =>
        c.path === '/me/invoices'
          ? json(200, {
              items: [
                {
                  id: 'i1',
                  number: 'FAC-2026-0007',
                  kind: 'INVOICE',
                  issueDate: '2026-12-22',
                  currency: 'XOF',
                  total: 60000,
                  status: 'ISSUED',
                },
              ],
            })
          : undefined,
      (c) => (c.path === '/me/payments' ? json(200, { items: [] }) : undefined),
    ]);
    renderApp('/account/billing');
    expect(await screen.findByText('FAC-2026-0007')).toBeInTheDocument();
    expect(screen.getByText('Aucun paiement.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Fidélité' })).not.toBeInTheDocument();
  });

  it('appends a consent choice and asks for an erasure only after confirmation', async () => {
    signIn();
    const calls = stubApi([
      ...base,
      (c) =>
        c.method === 'GET' && c.path === '/me/privacy/consents'
          ? json(200, { current: [], history: [] })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/me/privacy/consents'
          ? json(200, {
              current: [{ purpose: 'MARKETING', granted: true, at: '2026-12-04T10:00:00Z' }],
              history: [],
            })
          : undefined,
      (c) =>
        c.method === 'GET' && c.path === '/me/privacy/deletion'
          ? json(200, { items: [] })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/me/privacy/deletion'
          ? json(201, { id: 'x' })
          : undefined,
    ]);
    const user = userEvent.setup();
    renderApp('/account/privacy');
    await user.click(await screen.findByRole('checkbox', { name: 'Offres et actualités' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/consents'))!.body).toEqual({
        purpose: 'MARKETING',
        granted: true,
      }),
    );
    const ask = screen.getByRole('button', { name: "Demander l'effacement" });
    expect(ask).toBeDisabled();
    await user.click(
      screen.getByRole('checkbox', { name: "Je demande l'effacement de mes données" }),
    );
    await user.click(ask);
    await waitFor(() =>
      expect(calls.some((c) => c.path.endsWith('/privacy/deletion') && c.method === 'POST')).toBe(
        true,
      ),
    );
  });

  it('consumes a magic link once and opens the account', async () => {
    const calls = stubApi([
      ...base,
      (c) => (c.path === '/auth/refresh' ? json(401, { title: 'no' }) : undefined),
      (c) =>
        c.path === '/auth/magic-link/consume'
          ? json(200, { accessToken: 'at-9', tokenType: 'Bearer', expiresIn: 900, csrfToken: 'c' })
          : undefined,
      (c) =>
        c.path === '/auth/me'
          ? json(200, {
              account: {
                id: 'a1',
                email: 'ama@example.com',
                locale: 'fr',
                emailVerified: true,
                lastLoginAt: null,
              },
              guest: { id: 'g1', firstName: 'Ama', lastName: 'Kossi', phone: null, email: null },
              tenant: { id: 't1', slug: 'demo', name: 'Hôtel Démo' },
            })
          : undefined,
      (c) => (c.path === '/me/reservations' ? json(200, { items: [] }) : undefined),
    ]);
    renderApp('/magic?token=abcdefghijklmnopqrstuvwxyz0123');
    expect(await screen.findByText('Aucune réservation.')).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/auth/magic-link/consume')).toHaveLength(1);
  });

  it('has no axe violations on the reservation, stay, billing and privacy pages', async () => {
    signIn();
    stubApi([
      ...base,
      (c) => (c.path === '/me/reservations' ? json(200, { items: [RES()] }) : undefined),
      (c) => (c.path === '/me/stay' ? json(200, { stay: null }) : undefined),
      (c) => (c.path === '/me/invoices' ? json(200, { items: [] }) : undefined),
      (c) => (c.path === '/me/payments' ? json(200, { items: [] }) : undefined),
      (c) => (c.path === '/me/loyalty' ? json(200, { enrolled: false }) : undefined),
      (c) =>
        c.path === '/me/privacy/consents' ? json(200, { current: [], history: [] }) : undefined,
      (c) => (c.path === '/me/privacy/deletion' ? json(200, { items: [] }) : undefined),
    ]);
    for (const [path, ready] of [
      ['/account', 'Mes informations'],
      ['/account/reservations', 'RES-2026-000301'],
      ['/account/stay', 'Les services du séjour sont disponibles'],
      ['/account/billing', 'Aucune facture.'],
      ['/account/privacy', 'Mes consentements'],
    ] as const) {
      const { container, unmount } = renderApp(path);
      await screen.findByText(ready, { exact: false });
      expect(await runAxe(container), path).toEqual([]);
      unmount();
    }
  });
});

describe('in-stay bookings', () => {
  const confirmIn = (title: string) =>
    within(screen.getByRole('region', { name: title })).getByRole('button', {
      name: 'Confirmer la réservation',
    });
  const STAY = {
    stayId: 's1',
    propertyId: 'p1',
    reservationId: 'r1',
    roomNumber: '204',
    departure: '2026-12-22',
    timezone: 'Africa/Lome',
  };
  const stayApi = (services: Record<string, boolean>) => [
    ...base,
    (c: { path: string }) =>
      c.path === '/me/stay' ? json(200, { stay: STAY, services }) : undefined,
    (c: { path: string; method: string }) =>
      c.method === 'GET' && c.path === '/me/requests' ? json(200, { items: [] }) : undefined,
  ];

  it('shows only the sections of the plan', async () => {
    signIn();
    stubApi(stayApi({ restaurant: false, spa: false, activities: false }));
    renderApp('/account/stay');
    await screen.findByText("Une demande à l'hôtel");
    expect(screen.queryByText('Un soin au spa')).not.toBeInTheDocument();
    expect(screen.queryByText('Une table au restaurant')).not.toBeInTheDocument();
  });

  it('books a spa treatment, a table and an activity with the available slots', async () => {
    signIn();
    const calls = stubApi([
      ...stayApi({ restaurant: true, spa: true, activities: true }),
      (c) =>
        c.path === '/me/spa/services'
          ? json(200, {
              items: [
                {
                  id: 'sv1',
                  name: 'Massage',
                  description: null,
                  durationMin: 60,
                  price: 25000,
                  currency: 'XOF',
                },
              ],
            })
          : undefined,
      (c) =>
        c.path === '/me/spa/slots'
          ? json(200, { slots: ['2026-12-21T10:00:00.000Z', '2026-12-21T11:00:00.000Z'] })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/me/spa/appointments'
          ? json(201, { id: 'a1', startAt: '2026-12-21T10:00:00.000Z', chargedToRoom: true })
          : undefined,
      (c) =>
        c.path === '/me/restaurant/outlets'
          ? json(200, { items: [{ id: 'o1', name: 'Le Jardin', type: 'RESTAURANT', menu: [] }] })
          : undefined,
      (c) =>
        c.path === '/me/restaurant/slots'
          ? json(200, {
              resident: true,
              slots: [{ startAt: '2026-12-21T19:30:00.000Z', endAt: '2026-12-21T21:00:00.000Z' }],
            })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/me/restaurant/bookings'
          ? json(201, { id: 't1', startAt: '2026-12-21T19:30:00.000Z' })
          : undefined,
      (c) =>
        c.path === '/me/activities/slots'
          ? json(200, {
              items: [
                {
                  id: 'as1',
                  activityId: 'ac1',
                  name: 'Kayak',
                  startAt: '2026-12-21T15:00:00.000Z',
                  endAt: '2026-12-21T17:00:00.000Z',
                  remaining: 6,
                  pricePerPerson: 8000,
                  currency: 'XOF',
                },
              ],
            })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/me/activities/bookings'
          ? json(201, { id: 'b1', chargedToRoom: true })
          : undefined,
    ]);
    const user = userEvent.setup();
    const { container } = renderApp('/account/stay');
    await screen.findByText('Un soin au spa');

    await user.selectOptions(await screen.findByLabelText('Soin'), 'sv1');
    await user.click(await screen.findByLabelText('10:00'));
    await user.click(confirmIn('Un soin au spa'));
    expect(await screen.findByText(/Soin confirmé/)).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/me/spa/appointments')!.body).toMatchObject({
      serviceId: 'sv1',
      startAt: '2026-12-21T10:00:00.000Z',
    });

    await user.selectOptions(screen.getByLabelText('Restaurant'), 'o1');
    await user.click(await screen.findByLabelText('19:30'));
    await user.click(confirmIn('Une table au restaurant'));
    expect(await screen.findByText(/Table réservée pour 2/)).toBeInTheDocument();

    await user.click(await screen.findByLabelText(/Kayak/));
    await user.type(screen.getByLabelText('Nombre de participants'), '{Backspace}3');
    expect(screen.getByText(/ajoutés tout de suite/)).toBeInTheDocument();
    await user.click(confirmIn('Une activité'));
    expect(await screen.findByText(/Activité réservée\. Le montant/)).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/me/activities/bookings')!.body).toMatchObject({
      slotId: 'as1',
      participants: 3,
    });
    expect(await runAxe(container)).toEqual([]);
  });

  it('is available in English', async () => {
    signIn();
    useUiStore.setState({ language: 'en' });
    await i18n.changeLanguage('en');
    stubApi([
      ...stayApi({ restaurant: false, spa: true, activities: false }),
      (c) => (c.path === '/me/spa/services' ? json(200, { items: [] }) : undefined),
    ]);
    renderApp('/account/stay');
    expect(await screen.findByText('A spa treatment')).toBeInTheDocument();
    expect(screen.getByLabelText('Treatment')).toBeInTheDocument();
  });
});
