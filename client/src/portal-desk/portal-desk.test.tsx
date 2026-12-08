import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HmThemeProvider } from '@hm/ui';

import { useMeStore } from '../auth/session';
import i18n from '../i18n';
import { usePropertyStore } from '../reservations/property';
import { ME, json, signIn, signOut } from '../test-utils';
import type { ContactMessageRow, DepositRow, PortalBooking } from './api';
import { PortalDeskPage } from './PortalDeskPage';

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({ on: () => undefined, off: () => undefined, disconnect: () => undefined })),
}));

interface Call {
  method: string;
  path: string;
  body: unknown;
}

const BOOKING = (over: Partial<PortalBooking> = {}): PortalBooking => ({
  id: 'r1',
  number: 'RES-2026-000101',
  status: 'PENDING',
  arrival: '2026-12-20',
  departure: '2026-12-22',
  adults: 2,
  children: 0,
  notes: null,
  total: 60000,
  currency: 'XOF',
  expiresAt: null,
  createdAt: '2026-12-04T08:00:00.000Z',
  guest: { id: 'g1', firstName: 'Afi', lastName: 'Ayivi', email: null, phone: '+22890112233' },
  rooms: ['Chambre Standard'],
  deposits: [],
  ...over,
});

const DEPOSIT = (over: Partial<DepositRow> = {}): DepositRow => ({
  id: 'd1',
  amount: 18000,
  currency: 'XOF',
  method: 'MIXX',
  reference: 'MX-2026-0042',
  status: 'SUBMITTED',
  rejectReason: null,
  createdAt: '2026-12-04T08:00:00.000Z',
  reviewedAt: null,
  attachmentUrl: null,
  reservation: {
    id: 'r2',
    number: 'RES-2026-000102',
    status: 'PENDING',
    arrival: '2026-12-20',
    departure: '2026-12-22',
    guest: { firstName: 'Akossiwa', lastName: 'Lawson', phone: '+22890112244' },
  },
  ...over,
});

function mockApi(handlers: ((c: Call) => Response | undefined)[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const path = url
        .replace(/^.*\/api\/v1\/t/, '')
        .split('?')[0]!
        .replace(/(.)\/$/, '$1');
      const raw = init?.body;
      const call = {
        method: init?.method ?? 'GET',
        path,
        body: typeof raw === 'string' ? JSON.parse(raw) : undefined,
      };
      calls.push(call);
      for (const h of handlers) {
        const r = h(call);
        if (r) return Promise.resolve(r);
      }
      return Promise.resolve(json(404, { title: 'nf', code: 'NOT_FOUND' }));
    }),
  );
  return calls;
}

const MESSAGE = (over: Partial<ContactMessageRow> = {}): ContactMessageRow => ({
  id: 'm1',
  propertyId: 'p1',
  guestId: null,
  name: 'Yawa Kpodo',
  email: 'yawa.kpodo@client.example',
  phone: '+22890112277',
  subject: 'Séminaire de 20 personnes',
  message: 'Disposez-vous d’une salle équipée ?\nMerci.',
  locale: 'fr',
  status: 'NEW',
  handledBy: null,
  handledByName: null,
  handledAt: null,
  createdAt: '2026-12-08T08:42:00.000Z',
  ...over,
});

const summary = (c: Call) =>
  c.path === '/portal/summary'
    ? json(200, { bookings: 1, deposits: 1, requests: 0, guestRequests: 0, dataRequests: 0 })
    : undefined;

function wrap(ui: ReactElement, path = '/portal') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HmThemeProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
      </QueryClientProvider>
    </HmThemeProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  signIn({ permissions: ['portal.read', 'portal.manage', 'folio.pay'], features: ['*'] });
  useMeStore.setState({ me: ME });
  usePropertyStore.setState({ id: 'p1' });
});
afterEach(() => {
  signOut();
  vi.unstubAllGlobals();
});

describe('portal desk', () => {
  it('lists portal reservations and confirms one without deposit', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      summary,
      (c) =>
        c.method === 'GET' && c.path === '/portal/bookings'
          ? json(200, { items: [BOOKING()] })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/portal/bookings/r1/confirm'
          ? json(200, { id: 'r1' })
          : undefined,
    ]);
    wrap(<PortalDeskPage />);
    expect(await screen.findByText('RES-2026-000101')).toBeInTheDocument();
    expect(screen.getByText('Afi Ayivi')).toBeInTheDocument();
    expect(screen.getByText("À l'hôtel")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/portal/bookings/r1/confirm')).toBe(true),
    );
  });

  it('declining needs a reason before anything is sent', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      summary,
      (c) => (c.path === '/portal/bookings' ? json(200, { items: [BOOKING()] }) : undefined),
      (c) => (c.path === '/portal/bookings/r1/decline' ? json(200, { id: 'r1' }) : undefined),
    ]);
    wrap(<PortalDeskPage />);
    await user.click(await screen.findByRole('button', { name: 'Refuser' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    expect(
      await within(dialog).findByText("Indiquez un motif d'au moins 3 caractères"),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.path.endsWith('/decline'))).toBe(false);
    await user.type(within(dialog).getByRole('textbox'), 'Complet');
    await user.click(within(dialog).getByRole('button', { name: 'Refuser' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/portal/bookings/r1/decline')).toBe(true),
    );
    expect(calls.find((c) => c.path.endsWith('/decline'))!.body).toMatchObject({
      reason: 'Complet',
    });
  });

  it('validates a declared deposit and rejects another with a reason', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      summary,
      (c) => (c.path === '/portal/bookings' ? json(200, { items: [] }) : undefined),
      (c) =>
        c.method === 'GET' && c.path === '/portal/deposits'
          ? json(200, {
              items: [
                DEPOSIT(),
                DEPOSIT({
                  id: 'd2',
                  reference: 'MV-9',
                  method: 'MOOV_MONEY',
                  reservation: { ...DEPOSIT().reservation, number: 'RES-2026-000103' },
                }),
              ],
            })
          : undefined,
      (c) => (c.path === '/portal/deposits/d1/approve' ? json(200, { paymentId: 'p' }) : undefined),
      (c) => (c.path === '/portal/deposits/d2/reject' ? json(200, { id: 'd2' }) : undefined),
    ]);
    wrap(<PortalDeskPage />);
    await user.click(await screen.findByRole('tab', { name: /Acomptes déclarés/ }));
    expect(await screen.findByText('MX-2026-0042')).toBeInTheDocument();
    expect(screen.getByText('Mixx by Yas')).toBeInTheDocument();
    const [validate] = screen.getAllByRole('button', { name: 'Valider' });
    await user.click(validate!);
    // Confirmation first: nothing is paid until the amount and reference are confirmed.
    const confirm = await screen.findByRole('tooltip');
    expect(
      within(confirm).getByText(/Valider l'acompte de .* pour RES-2026-000102/),
    ).toBeInTheDocument();
    expect(within(confirm).getByText(/MX-2026-0042/)).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/portal/deposits/d1/approve')).toBe(false);
    await user.click(within(confirm).getByRole('button', { name: 'Valider' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/portal/deposits/d1/approve')).toBe(true),
    );

    const rejects = screen.getAllByRole('button', { name: 'Rejeter' });
    await user.click(rejects[1]!);
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Référence introuvable');
    await user.click(within(dialog).getByRole('button', { name: 'Rejeter' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/portal/deposits/d2/reject')).toBe(true),
    );
    expect(calls.find((c) => c.path.endsWith('/d2/reject'))!.body).toEqual({
      reason: 'Référence introuvable',
    });
  });

  it('hides the validation buttons without folio.pay and the online tabs on the Standard plan', async () => {
    signIn({ permissions: ['portal.read'], features: ['lodging.core'] });
    mockApi([
      summary,
      (c) => (c.path === '/portal/booking-requests' ? json(200, { items: [] }) : undefined),
    ]);
    wrap(<PortalDeskPage />);
    expect(await screen.findByText('Aucune demande de séjour en attente')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Acomptes déclarés/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Réservations du portail/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Effacement/ })).not.toBeInTheDocument();
  });

  it('lists the website messages, opens one and marks it handled', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      summary,
      (c) => (c.path === '/portal/bookings' ? json(200, { items: [] }) : undefined),
      (c) =>
        c.method === 'GET' && c.path === '/portal/contact-messages'
          ? json(200, { items: [MESSAGE()], nextCursor: null })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/portal/contact-messages/m1/handle'
          ? json(200, MESSAGE({ status: 'HANDLED', handledAt: '2026-12-08T09:00:00.000Z' }))
          : undefined,
    ]);
    wrap(<PortalDeskPage />);
    await user.click(await screen.findByRole('tab', { name: /Messages du site/ }));
    expect(await screen.findByText('Séminaire de 20 personnes')).toBeInTheDocument();
    expect(screen.getByText('Yawa Kpodo')).toBeInTheDocument();
    expect(screen.getByText('Nouveau')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Lire' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('contact-message-body')).toHaveTextContent(
      'Disposez-vous d’une salle équipée ?',
    );
    expect(within(dialog).getByRole('link', { name: 'yawa.kpodo@client.example' })).toHaveAttribute(
      'href',
      'mailto:yawa.kpodo@client.example',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Marquer comme traité' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/portal/contact-messages/m1/handle')).toBe(true),
    );
    // The filter switches the queue to the handled messages.
    await user.click(screen.getByText('Traités'));
    await waitFor(() =>
      expect(
        (vi.mocked(fetch).mock.calls as [string][]).some(([u]) => u.includes('status=HANDLED')),
      ).toBe(true),
    );
  });

  it('the bell link ?tab=messages opens the website messages directly', async () => {
    mockApi([
      summary,
      (c) =>
        c.method === 'GET' && c.path === '/portal/contact-messages'
          ? json(200, { items: [MESSAGE()], nextCursor: null })
          : undefined,
      (c) => (c.path === '/portal/bookings' ? json(200, { items: [] }) : undefined),
    ]);
    wrap(<PortalDeskPage />, '/portal?tab=messages');
    expect(
      await screen.findByRole('tab', { name: /Messages du site/, selected: true }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Séminaire de 20 personnes')).toBeInTheDocument();
  });

  it('shows the messages read-only without portal.manage, in English too', async () => {
    signIn({ permissions: ['portal.read'], features: ['lodging.core'] });
    await i18n.changeLanguage('en');
    mockApi([
      summary,
      (c) => (c.path === '/portal/booking-requests' ? json(200, { items: [] }) : undefined),
      (c) =>
        c.path === '/portal/contact-messages'
          ? json(200, { items: [MESSAGE()], nextCursor: null })
          : undefined,
    ]);
    const user = userEvent.setup();
    wrap(<PortalDeskPage />);
    await user.click(await screen.findByRole('tab', { name: /Website messages/ }));
    expect(await screen.findByText('Séminaire de 20 personnes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Read' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as handled' })).not.toBeInTheDocument();
  });
});
