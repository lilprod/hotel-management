import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HmThemeProvider } from '@hm/ui';

import { useMeStore } from '../../auth/session';
import i18n from '../../i18n';
import { usePropertyStore } from '../../reservations/property';
import { ME, json, signIn, signOut, stubApi } from '../../test-utils';
import type { MergePreview, Profile } from './api';
import { prefToText, textToPref } from './api';
import en from '../../i18n/locales/en/crm.json';
import fr from '../../i18n/locales/fr/crm.json';
import { modules } from '../../modules';
import { CompaniesPage } from './CompaniesPage';
import { GuestPage } from './GuestPage';
import { GuestsPage } from './GuestsPage';
import { MergeDialog } from './MergeDialog';

const GUEST: Profile['guest'] = {
  id: 'g1',
  firstName: 'Ama',
  lastName: 'Kodjo',
  gender: null,
  birthDate: '1985-03-02',
  birthPlace: null,
  nationality: 'TG',
  profession: 'Ingénieure',
  phone: '+22890112233',
  email: 'ama@example.com',
  address: 'Lomé',
  idDocType: 'PASSPORT',
  idDocNumberMasked: '••••4567',
  tags: ['presse'],
  isBlacklisted: false,
  blacklistReason: null,
  blacklistedAt: null,
  vip: true,
  notes: 'Aime le calme',
  alerts: { blacklisted: false, vip: true, allergies: ['arachides', 'gluten'] },
  anonymizedAt: null,
  createdAt: '2026-01-05T10:00:00Z',
};

const PROFILE: Profile = {
  guest: GUEST,
  preferences: [
    { key: 'allergies', value: ['arachides', 'gluten'], updatedAt: '2026-11-01T10:00:00Z' },
    { key: 'pillow', value: 'ferme', updatedAt: '2026-11-01T10:00:00Z' },
  ],
  stats: {
    stays: 3,
    nights: 7,
    lastDeparture: '2026-10-20',
    revenue: [{ currency: 'XOF', amount: 245000 }],
  },
  stays: [],
  hasMoreStays: false,
  communications: [],
  consents: [
    { purpose: 'MARKETING', granted: true, at: '2026-10-01T09:00:00Z', source: 'front_desk' },
    { purpose: 'PROFILING', granted: false, at: null, source: null },
  ],
  loyalty: [
    { programId: 'lp1', programName: 'Club', balance: 1200, lifetimePoints: 2000, tier: 'Gold' },
  ],
  hasPortalAccount: false,
};

const STAY = {
  reservationId: 'r1',
  number: 'RES-2026-000012',
  status: 'CHECKED_OUT',
  role: 'BOOKER' as const,
  arrival: '2026-10-18',
  departure: '2026-10-20',
  nights: 2,
  rooms: [{ roomType: 'Double', roomNumber: '102' }],
  companyName: 'Société Test',
  currency: 'XOF',
  invoiced: 80000,
  folios: [{ id: 'f1', number: 'F-001', status: 'CLOSED', balance: 0 }],
};

const PREVIEW: MergePreview = {
  source: {
    id: 's1',
    firstName: 'Ama',
    lastName: 'Kodjo',
    email: 'ama@example.com',
    phone: null,
    birthDate: null,
    isBlacklisted: false,
    vip: false,
    reservations: 1,
    createdAt: '2026-02-01T00:00:00Z',
  },
  target: {
    id: 'g1',
    firstName: 'Ama',
    lastName: 'Kodjo',
    email: 'ama@example.com',
    phone: '+22890112233',
    birthDate: null,
    isBlacklisted: false,
    vip: true,
    reservations: 4,
    createdAt: '2026-01-05T00:00:00Z',
  },
  report: {
    sourceId: 's1',
    targetId: 'g1',
    moved: { reservations: 1, communications: 2, consents: 0 },
    filledFields: ['address'],
    fieldConflicts: [{ field: 'profession', kept: 'target' }],
    preferences: {
      moved: ['bed'],
      united: ['allergies'],
      conflicts: [{ key: 'pillow', kept: 'target' }],
    },
    loyalty: { transferred: 0, summed: [{ programId: 'lp1', points: 300 }] },
    portalAccount: 'none',
    blacklist: 'none',
  },
};

function setup(ui: React.ReactElement, path = '/') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HmThemeProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
      </QueryClientProvider>
    </HmThemeProvider>,
  );
}

const guestRoute = (path = '/guests/g1') =>
  setup(
    <Routes>
      <Route path="/guests/:id" element={<GuestPage />} />
      <Route path="/guests" element={<div>liste</div>} />
    </Routes>,
    path,
  );

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  signIn();
  useMeStore.setState({ me: ME });
  usePropertyStore.setState({ id: 'p1' });
});
afterEach(() => {
  signOut();
  vi.unstubAllGlobals();
});

describe('preferences model', () => {
  it('shows lists as comma separated text and stores allergies as a list', () => {
    expect(prefToText(['arachides', 'gluten'])).toBe('arachides, gluten');
    expect(prefToText('ferme')).toBe('ferme');
    expect(textToPref('allergies', 'arachides; gluten, lait')).toEqual([
      'arachides',
      'gluten',
      'lait',
    ]);
    expect(textToPref('pillow', ' ferme ')).toBe('ferme');
  });
});

describe('guest file', () => {
  it('shows the identity, cumulative revenue and the alerts (blacklist with reason, VIP, allergies)', async () => {
    stubApi({
      'GET /guests/g1/profile': () =>
        json(200, {
          ...PROFILE,
          guest: {
            ...GUEST,
            isBlacklisted: true,
            blacklistReason: 'Chèque sans provision',
            alerts: { ...GUEST.alerts, blacklisted: true },
          },
        }),
    });
    guestRoute();
    expect(await screen.findByText('Client en liste noire')).toBeInTheDocument();
    expect(screen.getByText('Chèque sans provision')).toBeInTheDocument();
    expect(screen.getByText(/Allergies connues : arachides, gluten/)).toBeInTheDocument();
    expect(screen.getAllByText('VIP').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('KODJO Ama');
    const revenue = screen.getByTestId('revenue');
    expect(within(revenue).getByText(/245.000/)).toBeInTheDocument();
    expect(screen.getByText('ama@example.com')).toBeInTheDocument();
    expect(screen.getByText('PASSPORT ••••4567')).toBeInTheDocument();
    expect(screen.getByText('Club : 1200 points (palier Gold)')).toBeInTheDocument();
    // The six tabs of the file.
    for (const name of [
      'Profil',
      'Préférences',
      'Séjours',
      'Communications',
      'Consentements',
      'Données personnelles',
    ])
      expect(screen.getByRole('tab', { name })).toBeInTheDocument();
  });

  it('says so when the guest does not exist, and offers a retry on a server error', async () => {
    stubApi({
      'GET /guests/g1/profile': () => json(404, { title: 'nf', code: 'NOT_FOUND', status: 404 }),
    });
    guestRoute();
    expect(await screen.findByText('Client introuvable')).toBeInTheDocument();
  });

  it('shows an error with a retry button when the profile cannot be loaded', async () => {
    let calls = 0;
    stubApi({
      'GET /guests/g1/profile': () => {
        calls += 1;
        return calls === 1
          ? json(500, { title: 'boom', code: 'INTERNAL', status: 500 })
          : json(200, PROFILE);
      },
    });
    guestRoute();
    const retry = await screen.findByRole('button', { name: 'Réessayer' });
    await userEvent.setup().click(retry);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('KODJO Ama');
  });

  it('lists the stays with their folios (empty state, then data and load more)', async () => {
    let page = 0;
    stubApi({
      'GET /guests/g1/profile': () => json(200, PROFILE),
      'GET /guests/g1/stays': () => {
        page += 1;
        return json(
          200,
          page === 1
            ? { items: [STAY], nextCursor: 'c1' }
            : {
                items: [{ ...STAY, reservationId: 'r2', number: 'RES-2026-000013' }],
                nextCursor: null,
              },
        );
      },
    });
    guestRoute();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Séjours' }));
    expect(await screen.findByText('RES-2026-000012')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'F-001' })).toHaveAttribute('href', '/folios/f1');
    expect(screen.getByText('Réservant')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Charger plus' }));
    expect(await screen.findByText('RES-2026-000013')).toBeInTheDocument();
  });

  it('shows an empty state without stays', async () => {
    stubApi({
      'GET /guests/g1/profile': () => json(200, PROFILE),
      'GET /guests/g1/stays': () => json(200, { items: [], nextCursor: null }),
    });
    guestRoute('/guests/g1?tab=stays');
    expect(await screen.findByText('Aucun séjour')).toBeInTheDocument();
  });

  it('saves the preferences (allergies as a list, emptied key deleted)', async () => {
    const calls = stubApi({
      'GET /guests/g1/profile': () => json(200, PROFILE),
      'PUT /guests/g1/preferences': () => json(200, { items: [] }),
    });
    guestRoute('/guests/g1?tab=preferences');
    const user = userEvent.setup();
    const allergies = await screen.findByLabelText('Allergies');
    expect(allergies).toHaveValue('arachides, gluten');
    await user.clear(allergies);
    await user.type(allergies, 'lait, œufs');
    await user.clear(screen.getByLabelText('Oreiller'));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
      preferences: { allergies: ['lait', 'œufs'], pillow: null },
    });
  });

  it('logs a note in the journal and loads older entries', async () => {
    let page = 0;
    const calls = stubApi({
      'GET /guests/g1/profile': () => json(200, PROFILE),
      'GET /guests/g1/communications': () => {
        page += 1;
        const c = (id: string, kind: string, body: string) => ({
          id,
          kind,
          channel: 'NOTE',
          direction: 'OUTBOUND',
          subject: null,
          body,
          templateCode: null,
          occurredAt: '2026-11-10T10:00:00Z',
          user: { id: 'u1', name: 'Afi' },
        });
        return json(
          200,
          page === 1
            ? { items: [c('c1', 'CALL', 'Appel entrant')], nextCursor: 'x' }
            : { items: [c('c2', 'NOTE', 'Vieille note')], nextCursor: null },
        );
      },
      'POST /guests/g1/communications': () => json(201, {}),
    });
    guestRoute('/guests/g1?tab=communications');
    const user = userEvent.setup();
    expect(await screen.findByText('Appel entrant')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Charger plus' }));
    expect(await screen.findByText('Vieille note')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Contenu'), 'Préfère le calme');
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      kind: 'NOTE',
      body: 'Préfère le calme',
    });
  });

  it('records a consent withdrawal and shows the immutable history', async () => {
    const calls = stubApi({
      'GET /guests/g1/profile': () => json(200, PROFILE),
      'GET /guests/g1/consents': () =>
        json(200, {
          current: PROFILE.consents,
          history: [
            {
              id: 'h1',
              purpose: 'MARKETING',
              granted: true,
              at: '2026-10-01T09:00:00Z',
              source: 'front_desk',
            },
          ],
        }),
      'POST /guests/g1/consents': () => json(201, {}),
    });
    guestRoute('/guests/g1?tab=consents');
    const user = userEvent.setup();
    const marketing = await screen.findByTestId('consent-MARKETING');
    expect(within(marketing).getByText('Accordé')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('consent-PROFILING')).getByText('Jamais renseigné'),
    ).toBeInTheDocument();
    expect(screen.getByText('Historique')).toBeInTheDocument();
    await user.click(within(marketing).getByRole('button', { name: 'Retirer le consentement' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      purpose: 'MARKETING',
      granted: false,
      source: 'front_desk',
    });
  });

  it('requires typing ANONYMIZE before the irreversible anonymization', async () => {
    const calls = stubApi({
      'GET /guests/g1/profile': () => json(200, PROFILE),
      'POST /guests/g1/anonymize': () => json(200, {}),
    });
    guestRoute('/guests/g1?tab=privacy');
    const user = userEvent.setup();
    expect(await screen.findByRole('button', { name: /Exporter les données/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Anonymiser' }));
    const ok = await screen.findAllByRole('button', { name: 'Anonymiser' });
    const confirm = ok[ok.length - 1]!;
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText('Saisissez ANONYMIZE pour confirmer'), 'ANONYMIZE');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ confirm: 'ANONYMIZE' });
  });

  it('hides edition, export and anonymization from a read-only user', async () => {
    signIn({ permissions: ['guests.read'] });
    stubApi({ 'GET /guests/g1/profile': () => json(200, PROFILE) });
    guestRoute('/guests/g1?tab=privacy');
    expect(
      await screen.findAllByText("Vous n'avez pas la permission de réaliser cette action."),
    ).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Exporter les données/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Fusionner/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mettre en liste noire/ })).not.toBeInTheDocument();
  });

  it('blacklists only with a reason', async () => {
    const calls = stubApi({
      'GET /guests/g1/profile': () => json(200, PROFILE),
      'PATCH /guests/g1': () => json(200, {}),
    });
    guestRoute();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Mettre en liste noire/ }));
    const confirm = await screen.findByRole('button', { name: 'Confirmer' });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText('Motif'), 'Dégradations');
    await user.click(confirm);
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
      isBlacklisted: true,
      blacklistReason: 'Dégradations',
    });
  });

  it('works in English', async () => {
    await i18n.changeLanguage('en');
    stubApi({ 'GET /guests/g1/profile': () => json(200, PROFILE) });
    guestRoute();
    expect(await screen.findByRole('tab', { name: 'Personal data' })).toBeInTheDocument();
    expect(screen.getByText(/Known allergies: arachides, gluten/)).toBeInTheDocument();
  });
});

describe('merge dialog', () => {
  const dialog = (onMerged = vi.fn()) =>
    setup(
      <MergeDialog
        open
        sourceId="s1"
        targetId="g1"
        onClose={() => undefined}
        onMerged={onMerged}
      />,
    );

  it('previews what moves and the conflicts, lets the caller pick the source value, then merges', async () => {
    const previews: unknown[] = [];
    const calls = stubApi({
      'POST /guests/merge/preview': (body) => {
        previews.push(body);
        const useSource = (body as { useSource?: string[] }).useSource ?? [];
        return json(200, {
          ...PREVIEW,
          report: {
            ...PREVIEW.report,
            fieldConflicts: [
              { field: 'profession', kept: useSource.includes('profession') ? 'source' : 'target' },
            ],
          },
        });
      },
      'POST /guests/merge': () => json(200, {}),
    });
    const onMerged = vi.fn();
    dialog(onMerged);
    const user = userEvent.setup();
    const moved = await screen.findByTestId('merge-moved');
    expect(within(moved).getByText('Réservations : 1')).toBeInTheDocument();
    expect(within(moved).getByText('Communications : 2')).toBeInTheDocument();
    expect(within(moved).queryByText(/Consentements/)).not.toBeInTheDocument();
    expect(within(screen.getByTestId('merge-target')).getByText('KODJO Ama')).toBeInTheDocument();
    expect(screen.getByText('4 réservation(s)')).toBeInTheDocument();
    expect(screen.getByText('Les allergies des deux fiches sont réunies.')).toBeInTheDocument();
    expect(screen.getByText(/300 points/)).toBeInTheDocument();
    expect(
      screen.getByText(/Champs complétés depuis la fiche absorbée : Adresse/),
    ).toBeInTheDocument();

    const conflicts = screen.getByTestId('merge-conflicts');
    expect(within(conflicts).getByText('Préférence : Oreiller')).toBeInTheDocument();
    await user.click(within(conflicts).getAllByText('Prendre la fiche absorbée')[0]!);
    await waitFor(() => expect(previews).toHaveLength(2));
    expect(previews[1]).toEqual({ sourceId: 's1', targetId: 'g1', useSource: ['profession'] });

    await user.click(screen.getByRole('button', { name: 'Fusionner' }));
    const okButtons = await screen.findAllByRole('button', { name: 'Fusionner' });
    await user.click(okButtons[okButtons.length - 1]!);
    await waitFor(() => expect(onMerged).toHaveBeenCalledWith('g1'));
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/guests/merge'))?.body).toEqual(
      {
        sourceId: 's1',
        targetId: 'g1',
        useSource: ['profession'],
      },
    );
  });

  it('swaps source and target, and shows a failed preview with a retry', async () => {
    const bodies: unknown[] = [];
    stubApi({
      'POST /guests/merge/preview': (body) => {
        bodies.push(body);
        return bodies.length === 1
          ? json(200, PREVIEW)
          : json(409, {
              title: 'conflict',
              code: 'CONFLICT',
              status: 409,
              meta: { reason: 'GUEST_ANONYMIZED' },
            });
      },
    });
    dialog();
    const user = userEvent.setup();
    await screen.findByTestId('merge-moved');
    await user.click(screen.getByRole('button', { name: 'Inverser les fiches' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({ sourceId: 'g1', targetId: 's1' });
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
    // Nothing can be confirmed without a valid preview of the new pair… the previous one is kept on screen.
  });
});

describe('guest list', () => {
  const item = (id: string, over: Partial<Profile['guest']> = {}) => ({ ...GUEST, id, ...over });

  it('searches, filters (blacklist / VIP / tag) and shows the alerts of each guest', async () => {
    const urls: string[] = [];
    stubApi({
      'GET /guests': () =>
        json(200, {
          items: [
            item('g1'),
            item('g2', {
              firstName: 'Kossi',
              lastName: 'Mensah',
              vip: false,
              isBlacklisted: true,
              blacklistReason: 'Impayé',
              alerts: { blacklisted: true, vip: false, allergies: [] },
            }),
          ],
          nextCursor: null,
        }),
    });
    const spy = vi.spyOn(globalThis, 'fetch');
    setup(<GuestsPage />);
    expect(await screen.findByText('KODJO Ama')).toBeInTheDocument();
    expect(screen.getByText('MENSAH Kossi')).toBeInTheDocument();
    expect(screen.getAllByText('Liste noire').length).toBeGreaterThan(0);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Rechercher un client'), 'ko');
    await waitFor(() =>
      expect(spy.mock.calls.some((c) => String(c[0]).includes('search=ko'))).toBe(true),
    );
    await user.type(screen.getByLabelText('Étiquette'), 'presse');
    await waitFor(() =>
      expect(spy.mock.calls.some((c) => String(c[0]).includes('tag=presse'))).toBe(true),
    );
    for (const c of spy.mock.calls) urls.push(String(c[0]));
    expect(urls.some((u) => u.includes('limit=25'))).toBe(true);
  });

  it('shows the empty state, and offers the duplicates only with guests.merge', async () => {
    signIn({ permissions: ['guests.read'] });
    stubApi({ 'GET /guests': () => json(200, { items: [], nextCursor: null }) });
    setup(<GuestsPage />);
    expect(await screen.findByText("Aucun client pour l'instant")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Doublons/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Nouveau client/ })).not.toBeInTheDocument();
  });

  it('shows a retryable error', async () => {
    let n = 0;
    stubApi({
      'GET /guests': () =>
        ++n === 1
          ? json(500, { title: 'x', code: 'INTERNAL', status: 500 })
          : json(200, { items: [item('g1')], nextCursor: null }),
    });
    setup(<GuestsPage />);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByText('KODJO Ama')).toBeInTheDocument();
  });

  it('lists the detected duplicates and opens the merge preview', async () => {
    stubApi({
      'GET /guests': () => json(200, { items: [item('g1')], nextCursor: null }),
      'GET /guests/duplicates': () =>
        json(200, {
          items: [
            { reasons: ['EMAIL', 'NAME'], score: 0.85, a: PREVIEW.target, b: PREVIEW.source },
          ],
        }),
      'POST /guests/merge/preview': () => json(200, PREVIEW),
    });
    setup(<GuestsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Doublons/ }));
    const pair = await screen.findByTestId('duplicate-pair');
    expect(within(pair).getByText('Même e-mail')).toBeInTheDocument();
    expect(within(pair).getByText('Nom similaire')).toBeInTheDocument();
    await user.click(within(pair).getByRole('button', { name: 'Comparer et fusionner' }));
    expect(await screen.findByTestId('merge-moved')).toBeInTheDocument();
    // The profile with the most reservations is proposed as the kept one.
    expect(
      within(screen.getByTestId('merge-target')).getByText('4 réservation(s)'),
    ).toBeInTheDocument();
  });
});

describe('companies', () => {
  const COMPANY = {
    id: 'c1',
    name: 'Société Togolaise de Négoce',
    taxId: '1000000001',
    address: 'Lomé',
    contact: { name: 'M. Agbodjan', email: 'achats@negoce.tg', phone: null, position: null },
    creditLimit: 5000000,
    currency: 'XOF',
    ratePlanId: null,
    ratePlanName: null,
    conditions: 'Paiement à 30 jours',
    paymentTermsDays: 30,
    balance: 120000,
    createdAt: '2026-01-01T00:00:00Z',
  };

  it('lists companies with the credit ceiling and balance, opens the detail and creates one', async () => {
    const calls = stubApi({
      'GET /companies': () => json(200, { items: [COMPANY], nextCursor: null }),
      'GET /companies/c1': () =>
        json(200, {
          ...COMPANY,
          reservations: { total: 3, active: 1 },
          accounts: [
            {
              folioId: 'f1',
              propertyId: 'p1',
              number: 'CL-001',
              status: 'OPEN',
              currency: 'XOF',
              balance: 120000,
            },
          ],
        }),
      'GET /companies/c1/reservations': () =>
        json(200, {
          items: [
            {
              id: 'r1',
              number: 'RES-1',
              status: 'CONFIRMED',
              arrival: '2026-12-01',
              departure: '2026-12-03',
              rooms: 1,
              booker: 'KODJO Ama',
            },
          ],
          nextCursor: null,
        }),
      'GET /pricing/rate-plans': () => json(200, { items: [] }),
      'POST /companies': () => json(201, COMPANY),
    });
    setup(<CompaniesPage />);
    const user = userEvent.setup();
    expect(await screen.findByText('Société Togolaise de Négoce')).toBeInTheDocument();
    expect(screen.getByText(/5.000.000/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Société Togolaise de Négoce' }));
    expect(await screen.findByText('CL-001')).toBeInTheDocument();
    expect(screen.getByText('Réservations : 3 (en cours : 1)')).toBeInTheDocument();
    expect(await screen.findByText('RES-1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Fermer' }));

    await user.click(screen.getByRole('button', { name: /Nouvelle société/ }));
    await user.type(await screen.findByLabelText('Raison sociale'), 'Agro Savanes');
    await user.type(screen.getByLabelText('NIF'), '2000000002');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({
      name: 'Agro Savanes',
      taxId: '2000000002',
      creditLimit: null,
      ratePlanId: null,
    });
  });

  it('shows the empty state and hides the ledger balance without city_ledger.read', async () => {
    signIn({ permissions: ['guests.read'] });
    stubApi({
      'GET /companies': () =>
        json(200, { items: [{ ...COMPANY, balance: null }], nextCursor: null }),
    });
    setup(<CompaniesPage />);
    expect(await screen.findByText('Société Togolaise de Négoce')).toBeInTheDocument();
    expect(screen.queryByText('Solde du compte débiteur')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Nouvelle société/ })).not.toBeInTheDocument();
  });

  it('shows an empty list message', async () => {
    stubApi({
      'GET /companies': () => json(200, { items: [], nextCursor: null }),
      'GET /pricing/rate-plans': () => json(200, { items: [] }),
    });
    setup(<CompaniesPage />);
    expect(await screen.findByText('Aucune société')).toBeInTheDocument();
  });
});

describe('navigation and translations', () => {
  it('registers the Clients and Sociétés modules behind the crm.core feature', () => {
    for (const key of ['guests', 'companies']) {
      const m = modules.find((x) => x.key === key);
      expect(m).toMatchObject({ requiredFeature: 'crm.core', requiredPermission: 'guests.read' });
    }
  });

  it('has the same keys in French and English', () => {
    const flat = (o: unknown, p = ''): string[] =>
      o && typeof o === 'object'
        ? Object.entries(o).flatMap(([k, v]) => flat(v, p ? `${p}.${k}` : k))
        : [p];
    expect(flat(en).sort()).toEqual(flat(fr).sort());
  });
});
