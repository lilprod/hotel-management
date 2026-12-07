import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HmThemeProvider } from '@hm/ui';

import { useMeStore } from '../auth/session';
import i18n from '../i18n';
import { usePropertyStore } from '../reservations/property';
import { ME, json, signIn, signOut } from '../test-utils';
import { ActivitiesPage } from './ActivitiesPage';
import type { ActivityBooking, ActivitySlot } from './api';

const socketMock = vi.hoisted(() => {
  const socket = { on: () => undefined, off: () => undefined, disconnect: () => undefined };
  return { io: vi.fn(() => socket) };
});
vi.mock('socket.io-client', () => ({ io: socketMock.io }));

const SLOT = (over: Partial<ActivitySlot> = {}): ActivitySlot => ({
  id: 'sl1',
  activityId: 'ac1',
  activityName: 'Cascade de Womé',
  category: 'EXCURSION',
  startAt: '2026-12-05T07:00:00.000Z',
  endAt: '2026-12-05T13:00:00.000Z',
  localStart: '2026-12-05T07:00',
  localEnd: '2026-12-05T13:00',
  capacity: 12,
  booked: 9,
  remaining: 3,
  guideName: 'Kossi',
  pricePerPerson: 15_000,
  currency: 'XOF',
  isCancelled: false,
  ...over,
});

const BOOKING = (over: Partial<ActivityBooking> = {}): ActivityBooking => ({
  id: 'b1',
  slotId: 'sl1',
  activityName: 'Cascade de Womé',
  startAt: '2026-12-05T07:00:00.000Z',
  guestId: 'g1',
  guestName: 'Afi Mensah',
  stayId: 'st1',
  participants: 2,
  status: 'BOOKED',
  currency: 'XOF',
  amount: 30_000,
  settlement: null,
  settledAt: null,
  folioId: null,
  ...over,
});

interface Call {
  method: string;
  path: string;
  body: unknown;
}
type Handler = (call: Call) => Response | undefined;

function mockApi(handlers: Handler[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^.*\/api\/v1\/t/, '').split('?')[0]!;
      const raw = init?.body;
      const call = { method: init?.method ?? 'GET', path, body: typeof raw === 'string' ? JSON.parse(raw) : undefined };
      calls.push(call);
      for (const h of handlers) {
        const r = h(call);
        if (r) return r;
      }
      return json(404, { title: 'nf', code: 'NOT_FOUND' });
    }),
  );
  return calls;
}

const base: Handler = (c) => {
  if (c.method !== 'GET') return undefined;
  if (c.path === '/activities/') return json(200, { items: [] });
  if (c.path === '/activities/slots')
    return json(200, { timezone: 'Africa/Lome', items: [SLOT(), SLOT({ id: 'sl2', remaining: 0, booked: 12 })] });
  if (c.path === '/activities/bookings') return json(200, { items: [BOOKING()] });
  return undefined;
};

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HmThemeProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ActivitiesPage />
        </MemoryRouter>
      </QueryClientProvider>
    </HmThemeProvider>,
  );
}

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

describe('activity slots', () => {
  it('shows remaining seats and offers booking only on open slots', async () => {
    mockApi([base]);
    setup();
    expect(await screen.findByText('3 / 12 libres')).toBeInTheDocument();
    expect(screen.getByText('0 / 12 libres')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Réserver' })).toHaveLength(1);
  });

  it('shows an empty state without slots', async () => {
    mockApi([(c) => (c.path === '/activities/slots' ? json(200, { timezone: 'Africa/Lome', items: [] }) : undefined), base]);
    setup();
    expect(await screen.findByText('Aucun créneau sur la période.')).toBeInTheDocument();
  });

  it('requires a guest, then explains a slot filled meanwhile', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/activities/bookings'
          ? json(409, { title: 'full', status: 409, code: 'CONFLICT', meta: { reason: 'SLOT_FULL' } })
          : undefined,
      (c) =>
        c.path === '/guests' ? json(200, { items: [{ id: 'g1', firstName: 'Afi', lastName: 'Mensah', phone: null }] }) : undefined,
      base,
    ]);
    setup();
    await user.click(await screen.findByRole('button', { name: 'Réserver' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Cascade de Womé/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /OK/ }));
    expect(await within(dialog).findByText('Champ requis')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await user.type(within(dialog).getByRole('combobox', { name: 'Client' }), 'Afi');
    await user.click(await screen.findByText('Afi Mensah'));
    await user.click(within(dialog).getByRole('button', { name: /OK/ }));
    expect(await screen.findByText('Créneau complet.')).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({ slotId: 'sl1', guestId: 'g1', participants: 1 });
  });

  it('hides booking without the bookings permission', async () => {
    signIn({ permissions: ['activities.read'], features: ['activities'] });
    mockApi([base]);
    setup();
    expect(await screen.findByText('3 / 12 libres')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Réserver' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Rapports' })).not.toBeInTheDocument();
  });
});

describe('activity bookings', () => {
  it('charges a booking to the room', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/activities/bookings/b1/charge-room'
          ? json(200, BOOKING({ settlement: 'ROOM', settledAt: '2026-12-05T08:00:00.000Z' }))
          : undefined,
      base,
    ]);
    setup();
    await user.click(await screen.findByRole('tab', { name: 'Réservations' }));
    expect(await screen.findByText('Afi Mensah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Imputer à la chambre' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/activities/bookings/b1/charge-room')).toBe(true));
  });

  it('shows the time in the establishment time zone, not in UTC', async () => {
    const user = userEvent.setup();
    mockApi([
      (c) =>
        c.method === 'GET' && c.path === '/activities/bookings'
          ? json(200, {
              timezone: 'Pacific/Auckland',
              items: [BOOKING({ startAt: '2026-12-05T23:30:00.000Z', localStart: '2026-12-06T12:30' })],
            })
          : undefined,
      base,
    ]);
    setup();
    await user.click(await screen.findByRole('tab', { name: 'Réservations' }));
    expect(await screen.findByText(/06\/12\/2026.*12:30/)).toBeInTheDocument();
    expect(screen.queryByText(/05\/12\/2026.*23:30/)).not.toBeInTheDocument();
  });
});
