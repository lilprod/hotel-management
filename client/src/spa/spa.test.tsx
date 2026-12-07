import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HmThemeProvider } from '@hm/ui';

import { useMeStore } from '../auth/session';
import i18n from '../i18n';
import { usePropertyStore } from '../reservations/property';
import { ME, json, signIn, signOut } from '../test-utils';
import type { Appointment, Planning, Slot, SpaService } from './api';
import { BookingModal } from './BookingModal';
import { SpaPage } from './SpaPage';

const socketMock = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...a: unknown[]) => void>>();
  const socket = {
    on: (e: string, h: (...a: unknown[]) => void) => {
      (handlers.get(e) ?? handlers.set(e, new Set()).get(e)!).add(h);
    },
    off: (e: string, h: (...a: unknown[]) => void) => handlers.get(e)?.delete(h),
    disconnect: () => undefined,
  };
  return { handlers, io: vi.fn(() => socket) };
});
vi.mock('socket.io-client', () => ({ io: socketMock.io }));

const DAY = new Date().toISOString().slice(0, 10);

const SERVICE: SpaService = {
  id: 'sv1',
  propertyId: 'p1',
  name: { fr: 'Massage au karité' },
  label: 'Massage au karité',
  description: null,
  category: 'MASSAGE',
  durationMin: 60,
  prepMin: 10,
  bufferMin: 0,
  price: 25_000,
  currency: 'XOF',
  taxId: null,
  requiredSkill: 'MASSAGE',
  roomTypeRequired: null,
  preferredTherapistGender: null,
  allergens: ['karité'],
  contraindications: [],
  isActive: true,
};

const APPT = (over: Partial<Appointment> = {}): Appointment => ({
  id: 'a1',
  propertyId: 'p1',
  guestId: 'g1',
  guestName: 'Afi Mensah',
  serviceId: 'sv1',
  serviceName: 'Massage au karité',
  therapistId: 'th1',
  therapistName: 'Ama Kodjo',
  treatmentRoomId: 'r1',
  treatmentRoomName: 'Cabine Lagune',
  startAt: `${DAY}T10:00:00.000Z`,
  endAt: `${DAY}T11:00:00.000Z`,
  localStart: `${DAY}T10:00`,
  localEnd: `${DAY}T11:00`,
  status: 'BOOKED',
  price: 25_000,
  currency: 'XOF',
  feeAmount: null,
  settlement: null,
  settledAt: null,
  folioId: null,
  stayId: null,
  packageEntitlementId: null,
  reversedAt: null,
  allergyAlerts: null,
  preferences: null,
  notes: null,
  ...over,
});

const PLANNING: Planning = {
  date: DAY,
  timezone: 'Africa/Lome',
  therapists: [
    { id: 'th1', name: 'Ama Kodjo', gender: 'F', skills: ['MASSAGE'], color: null, hours: [{ startMin: 540, endMin: 1080 }] },
    { id: 'th2', name: 'Koffi Agbo', gender: 'M', skills: ['MASSAGE'], color: null, hours: [{ startMin: 600, endMin: 1200 }] },
  ],
  rooms: [{ id: 'r1', name: 'Cabine Lagune', capabilities: ['MASSAGE'] }],
  appointments: [APPT()],
  unavailabilities: [],
};

const SLOTS: Slot[] = [
  {
    start: `${DAY}T14:00:00.000Z`,
    end: `${DAY}T15:00:00.000Z`,
    localStart: `${DAY}T14:00`,
    localEnd: `${DAY}T15:00`,
    therapistId: 'th1',
    therapistName: 'Ama Kodjo',
    therapistGender: 'F',
    roomId: 'r1',
    roomName: 'Cabine Lagune',
    genderMatch: true,
  },
  {
    start: `${DAY}T15:00:00.000Z`,
    end: `${DAY}T16:00:00.000Z`,
    localStart: `${DAY}T15:00`,
    localEnd: `${DAY}T16:00`,
    therapistId: 'th2',
    therapistName: 'Koffi Agbo',
    therapistGender: 'M',
    roomId: 'r1',
    roomName: 'Cabine Lagune',
    genderMatch: false,
  },
];

interface Call {
  method: string;
  path: string;
  body: unknown;
}
type Handler = (call: Call) => Response | Promise<Response> | undefined;

function mockApi(handlers: Handler[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^.*\/api\/v1\/t/, '').split('?')[0]!;
      const raw = init?.body;
      const body = typeof raw === 'string' ? JSON.parse(raw) : undefined;
      const call = { method: init?.method ?? 'GET', path, body };
      calls.push(call);
      for (const h of handlers) {
        const r = await h(call);
        if (r) return r;
      }
      return json(404, { title: 'nf', code: 'NOT_FOUND' });
    }),
  );
  return calls;
}

const base: Handler = (c) => {
  if (c.method !== 'GET') return undefined;
  if (c.path === '/spa/planning') return json(200, PLANNING);
  if (c.path === '/spa/services') return json(200, { items: [SERVICE] });
  if (c.path === '/spa/availability') return json(200, { timezone: 'Africa/Lome', slots: SLOTS });
  if (c.path === '/spa/appointments') return json(200, { items: [APPT()] });
  if (c.path === '/spa/appointments/a1') return json(200, APPT());
  return undefined;
};

function wrap(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HmThemeProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>
    </HmThemeProvider>,
  );
}

const problem = (status: number, reason: string, meta: Record<string, unknown> = {}) =>
  json(status, { title: reason, status, code: status === 409 ? 'CONFLICT' : 'UNPROCESSABLE', meta: { reason, ...meta } });

function openBooking() {
  return wrap(
    <BookingModal propertyId="p1" open prefill={{ date: DAY, serviceId: 'sv1', guestId: 'g1' }} onClose={() => undefined} />,
  );
}

async function pickFirstProposal(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Chercher des créneaux' }));
  const list = await screen.findByLabelText('Propositions');
  await user.click(within(list).getAllByRole('button', { name: 'Choisir' })[0]!);
  return list;
}

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  signIn();
  useMeStore.setState({ me: ME });
  usePropertyStore.setState({ id: 'p1' });
  socketMock.handlers.clear();
});
afterEach(() => {
  signOut();
  vi.unstubAllGlobals();
});

describe('spa planning', () => {
  it('shows one row per therapist with the day appointments', async () => {
    mockApi([base]);
    wrap(<SpaPage />);
    expect(await screen.findByLabelText('Planning des thérapeutes')).toBeInTheDocument();
    expect(screen.getAllByText('Ama Kodjo').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Koffi Agbo').length).toBeGreaterThan(0);
    expect(screen.getByText(/Massage au karité · Afi Mensah/)).toBeInTheDocument();
    expect(screen.getByText('Africa/Lome')).toBeInTheDocument();
  });

  // Geometry of the timeline under jsdom: label 200, cell 16 (15 min), header 38 + 20, row 34.
  const slotX = (slot: number) => 200 + slot * 16 + 8;
  const rowY = (row: number) => 58 + row * 34 + 17;
  const pointer = (target: Element | Window, type: string, x: number, y: number) =>
    fireEvent(target, new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }));

  it('moves an appointment by drag and drop: new start and therapist sent to the server', async () => {
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/spa/appointments/a1/move'
          ? json(200, APPT({ therapistId: 'th2', therapistName: 'Koffi Agbo', startAt: `${DAY}T12:00:00.000Z` }))
          : undefined,
      base,
    ]);
    const { container } = wrap(<SpaPage />);
    await waitFor(() => expect(container.querySelector('[data-tl-seg="a1"]')).toBeInTheDocument());
    expect(container.querySelector('[data-tl-row="th1"] [data-tl-seg="a1"]')).toBeInTheDocument();
    const seg = container.querySelector('[data-tl-seg="a1"]')!;
    // grab the appointment (10:00-11:00) at 10:30 on Ama's row, drop it two hours later on Koffi's
    pointer(seg, 'pointerdown', slotX(42), rowY(0));
    pointer(window, 'pointermove', slotX(50), rowY(1));
    expect(container.querySelector('[data-tl-ghost="move"]')).toBeInTheDocument();
    pointer(window, 'pointerup', slotX(50), rowY(1));
    await waitFor(() => expect(calls.some((c) => c.path === '/spa/appointments/a1/move')).toBe(true));
    const move = calls.find((c) => c.path === '/spa/appointments/a1/move')!;
    expect(move.method).toBe('POST');
    expect(move.body).toEqual({ startAt: `${DAY}T12:00:00.000Z`, therapistId: 'th2' });
  });

  it('rolls the appointment back and explains when the server refuses the move', async () => {
    mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/spa/appointments/a1/move'
          ? problem(409, 'THERAPIST_BUSY')
          : undefined,
      base,
    ]);
    const { container } = wrap(<SpaPage />);
    await waitFor(() => expect(container.querySelector('[data-tl-seg="a1"]')).toBeInTheDocument());
    const seg = container.querySelector('[data-tl-seg="a1"]')!;
    pointer(seg, 'pointerdown', slotX(42), rowY(0));
    pointer(window, 'pointermove', slotX(50), rowY(1));
    pointer(window, 'pointerup', slotX(50), rowY(1));
    await waitFor(() =>
      expect(container.querySelector('[data-tl-row="th1"] [data-tl-seg="a1"]')).toBeInTheDocument(),
    );
    expect(container.querySelector('[data-tl-row="th2"] [data-tl-seg="a1"]')).toBeNull();
  });

  it('shows an empty state when no therapist is active', async () => {
    mockApi([(c) => (c.path === '/spa/planning' ? json(200, { ...PLANNING, therapists: [], appointments: [] }) : undefined), base]);
    wrap(<SpaPage />);
    expect(await screen.findByText('Aucun thérapeute actif.')).toBeInTheDocument();
  });

  it('shows an error with a retry button when the planning fails', async () => {
    let fail = true;
    mockApi([
      (c) => (c.path === '/spa/planning' && fail ? json(500, { title: 'boom', code: 'INTERNAL' }) : undefined),
      base,
    ]);
    wrap(<SpaPage />);
    const retry = await screen.findByRole('button', { name: /Réessayer/ });
    fail = false;
    await userEvent.setup().click(retry);
    expect(await screen.findByLabelText('Planning des thérapeutes')).toBeInTheDocument();
  });

  it('hides the booking button and the reports tab without the permissions', async () => {
    signIn({ permissions: ['spa.appointments.read'], features: ['spa'] });
    mockApi([base]);
    wrap(<SpaPage />);
    expect(await screen.findByLabelText('Planning des thérapeutes')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Nouveau rendez-vous/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Rapports' })).not.toBeInTheDocument();
  });
});

describe('booking', () => {
  it('labels the modal buttons in French (no antd default "Cancel")', async () => {
    mockApi([base]);
    openBooking();
    await screen.findByText('Réserver un soin');
    expect(await screen.findByRole('button', { name: 'Annuler' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });

  it('lists proposals with therapist, room and gender mismatch, then books the picked slot', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      (c) => (c.method === 'POST' && c.path === '/spa/appointments' ? json(201, APPT({ id: 'a2' })) : undefined),
      base,
    ]);
    openBooking();
    const list = await pickFirstProposal(user);
    expect(within(list).getByText('14:00')).toBeInTheDocument();
    expect(within(list).getByText('Koffi Agbo')).toBeInTheDocument();
    expect(within(list).getByText('Thérapeute d’un autre genre que souhaité')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Réserver$/ }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/spa/appointments')).toBe(true));
    const post = calls.find((c) => c.method === 'POST' && c.path === '/spa/appointments')!;
    expect(post.body).toMatchObject({
      propertyId: 'p1',
      serviceId: 'sv1',
      guestId: 'g1',
      startAt: SLOTS[0]!.start,
      therapistId: 'th1',
      treatmentRoomId: 'r1',
      acknowledgeAlerts: false,
    });
  });

  it('requires the alerts to be acknowledged before booking again', async () => {
    const user = userEvent.setup();
    const posts: unknown[] = [];
    mockApi([
      (c) => {
        if (c.method !== 'POST' || c.path !== '/spa/appointments') return undefined;
        posts.push(c.body);
        return (c.body as { acknowledgeAlerts: boolean }).acknowledgeAlerts
          ? json(201, APPT({ id: 'a3' }))
          : problem(422, 'ALERTS', { alerts: [{ kind: 'ALLERGY', item: 'karité', allergy: 'karité' }] });
      },
      base,
    ]);
    openBooking();
    await pickFirstProposal(user);
    await user.click(screen.getByRole('button', { name: /Réserver$/ }));
    expect(await screen.findByText('Alertes client')).toBeInTheDocument();
    expect(screen.getByText(/Allergie/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Réserver$/ })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'J’ai pris connaissance des alertes' }));
    await user.click(screen.getByRole('button', { name: /Réserver$/ }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ acknowledgeAlerts: true });
  });

  it('explains a slot taken meanwhile and reloads the proposals', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      (c) => (c.method === 'POST' && c.path === '/spa/appointments' ? problem(409, 'SLOT_TAKEN') : undefined),
      base,
    ]);
    openBooking();
    await pickFirstProposal(user);
    const before = calls.filter((c) => c.path === '/spa/availability').length;
    await user.click(screen.getByRole('button', { name: /Réserver$/ }));
    expect(await screen.findByText('Ce créneau vient d’être pris. Choisissez une autre proposition.')).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.path === '/spa/availability').length).toBeGreaterThan(before));
    expect(screen.getByRole('button', { name: /Réserver$/ })).toBeDisabled();
  });

  it('says so when the day has no free slot', async () => {
    const user = userEvent.setup();
    mockApi([(c) => (c.path === '/spa/availability' ? json(200, { timezone: 'Africa/Lome', slots: [] }) : undefined), base]);
    openBooking();
    await user.click(screen.getByRole('button', { name: 'Chercher des créneaux' }));
    expect(await screen.findByText('Aucun créneau ce jour-là. Essayez une autre date.')).toBeInTheDocument();
  });
});

describe('history', () => {
  it('lists the appointments of the period with status and settlement', async () => {
    const user = userEvent.setup();
    mockApi([
      (c) =>
        c.path === '/spa/appointments'
          ? json(200, { items: [APPT({ status: 'COMPLETED', settlement: 'ROOM', settledAt: `${DAY}T12:00:00.000Z` })] })
          : undefined,
      base,
    ]);
    wrap(<SpaPage />);
    await user.click(await screen.findByRole('tab', { name: 'Historique' }));
    expect(await screen.findByText('Afi Mensah')).toBeInTheDocument();
    expect(screen.getByText('Terminé')).toBeInTheDocument();
    expect(screen.getByText('Sur la chambre')).toBeInTheDocument();
  });
});
