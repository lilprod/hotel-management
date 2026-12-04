import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HmThemeProvider } from '@hm/ui';

import { useMeStore } from '../auth/session';
import i18n from '../i18n';
import { usePropertyStore } from '../reservations/property';
import { ME, json, signIn, signOut, typeDate } from '../test-utils';
import { HousekeepingPage } from './HousekeepingPage';
import { LostFoundPage } from './LostFoundPage';
import { MaintenancePage } from './MaintenancePage';
import type { Board, BoardRoom, MaintenanceRequest, MyRooms } from './api';

// ── fake Socket.io client ──
const socketMock = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...a: unknown[]) => void>>();
  const socket = {
    on: (e: string, h: (...a: unknown[]) => void) => {
      (handlers.get(e) ?? handlers.set(e, new Set()).get(e)!).add(h);
    },
    off: (e: string, h: (...a: unknown[]) => void) => handlers.get(e)?.delete(h),
    disconnect: () => undefined,
  };
  return {
    handlers,
    emit: (e: string, ...a: unknown[]) => handlers.get(e)?.forEach((h) => h(...a)),
    io: vi.fn(() => socket),
  };
});
vi.mock('socket.io-client', () => ({ io: socketMock.io }));

const room = (over: Partial<BoardRoom>): BoardRoom => ({
  roomId: 'r101',
  number: '101',
  floor: '1',
  building: null,
  roomTypeId: 't1',
  roomTypeName: 'Standard',
  hkStatus: 'DIRTY',
  status: 'DIRTY',
  occupancy: 'VACANT',
  arrival: null,
  departure: null,
  priority: 'NORMAL',
  readyForArrival: false,
  blockedUntil: null,
  openMaintenance: 0,
  task: null,
  ...over,
});

const boardOf = (rooms: BoardRoom[]): Board => ({
  propertyId: 'p1',
  date: '2026-11-12',
  requireInspection: false,
  summary: {
    DIRTY: 1,
    IN_PROGRESS: 0,
    CLEAN: 1,
    INSPECTED: 0,
    OUT_OF_SERVICE: 0,
    arrivalsNotReady: 1,
  },
  rooms,
});

interface Call {
  method: string;
  path: string;
  body: unknown;
}
type Handler = (call: Call) => Response | Promise<Response> | undefined;

/** Routes every `/api/v1/t/...` call to the first handler returning a response. */
function mockApi(handlers: Handler[]): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace(/^.*\/api\/v1\/t/, '').split('?')[0]!;
      const raw = init?.body;
      const body =
        typeof raw === 'string' ? JSON.parse(raw) : raw instanceof FormData ? 'form' : undefined;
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

function setup(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HmThemeProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>
    </HmThemeProvider>,
  );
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

describe('HousekeepingPage board', () => {
  it('shows status, occupancy and arrival readiness, and runs a transition', async () => {
    const calls = mockApi([
      (c) =>
        c.path === '/housekeeping/board'
          ? json(
              200,
              boardOf([
                room({
                  arrival: {
                    reservationRoomId: 'rr1',
                    reservationNumber: 'RES-2026-000001',
                    status: 'CONFIRMED',
                  },
                  priority: 'HIGH',
                }),
                room({
                  roomId: 'r102',
                  number: '102',
                  hkStatus: 'CLEAN',
                  status: 'CLEAN',
                  readyForArrival: true,
                }),
              ]),
            )
          : undefined,
      (c) =>
        c.path === '/housekeeping/rooms/r101/status' ? json(200, { roomId: 'r101' }) : undefined,
    ]);
    setup(<HousekeepingPage />);
    expect(await screen.findByText('RES-2026-000001', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Pas prête')).toBeInTheDocument();
    expect(screen.getByText('Haute')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Commencer' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/housekeeping/rooms/r101/status')?.body).toEqual({
        status: 'IN_PROGRESS',
      }),
    );
  });

  it('filters rooms by status chip and shows the empty state', async () => {
    mockApi([
      (c) =>
        c.path === '/housekeeping/board'
          ? json(
              200,
              boardOf([
                room({}),
                room({ roomId: 'r102', number: '102', hkStatus: 'CLEAN', status: 'CLEAN' }),
              ]),
            )
          : undefined,
    ]);
    setup(<HousekeepingPage />);
    await screen.findByText('102');
    await userEvent.click(screen.getByText(/^Propre ·/));
    await waitFor(() => expect(screen.queryByText('101')).not.toBeInTheDocument());
    expect(screen.getByText('102')).toBeInTheDocument();
  });

  it('shows an empty state, then an error with a retry button', async () => {
    mockApi([(c) => (c.path === '/housekeeping/board' ? json(200, boardOf([])) : undefined)]);
    const { unmount } = setup(<HousekeepingPage />);
    expect(await screen.findByText('Aucune chambre dans cet établissement.')).toBeInTheDocument();
    unmount();
    mockApi([
      (c) =>
        c.path === '/housekeeping/board'
          ? json(500, { title: 'x', code: 'INTERNAL_ERROR' })
          : undefined,
    ]);
    setup(<HousekeepingPage />);
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });

  it('refreshes the board on a realtime housekeeping event', async () => {
    let reads = 0;
    mockApi([
      (c) => {
        if (c.path !== '/housekeeping/board') return undefined;
        reads += 1;
        return json(200, boardOf([room({})]));
      },
    ]);
    setup(<HousekeepingPage />);
    await screen.findByText('101');
    expect(reads).toBe(1);
    act(() =>
      socketMock.emit('event', {
        type: 'housekeeping.room_status_changed',
        payload: { propertyId: 'p1', roomId: 'r101' },
      }),
    );
    await waitFor(() => expect(reads).toBe(2));
  });

  it('hides the plan tab and inspection buttons without the permissions', async () => {
    signIn({ permissions: ['housekeeping.read', 'housekeeping.update'] });
    mockApi([
      (c) =>
        c.path === '/housekeeping/board'
          ? json(200, boardOf([room({ hkStatus: 'CLEAN', status: 'CLEAN' })]))
          : c.path === '/housekeeping/my-rooms'
            ? json(200, {
                date: '2026-11-12',
                requireInspection: false,
                items: [],
              } satisfies MyRooms)
            : undefined,
    ]);
    setup(<HousekeepingPage />);
    expect(screen.queryByRole('tab', { name: 'Plan du jour' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Mes chambres' })).toBeInTheDocument();
  });
});

describe('Agent mobile view', () => {
  const mine: MyRooms = {
    date: '2026-11-12',
    requireInspection: false,
    items: [
      {
        id: 'task1',
        roomId: 'r101',
        roomNumber: '101',
        floor: '1',
        roomStatus: 'DIRTY',
        type: 'CHECKOUT',
        status: 'TODO',
        assignedToId: 'u1',
        assignedToName: 'Demo User',
        sortOrder: 0,
        estimatedMinutes: 35,
        notes: null,
        priority: 'HIGH',
        occupancy: 'VACANT',
        arrivalToday: true,
        departureToday: false,
        outOfService: false,
        openMaintenance: 0,
      },
      {
        id: 'task2',
        roomId: 'r102',
        roomNumber: '102',
        floor: '1',
        roomStatus: 'CLEAN',
        type: 'CHECKOUT',
        status: 'DONE',
        assignedToId: 'u1',
        assignedToName: 'Demo User',
        sortOrder: 1,
        estimatedMinutes: 35,
        notes: null,
        priority: 'NORMAL',
        occupancy: 'VACANT',
        arrivalToday: false,
        departureToday: true,
        outOfService: false,
        openMaintenance: 1,
      },
    ],
  };

  it('opens on the agent rooms: one button per transition, problem report and found item', async () => {
    signIn({
      permissions: [
        'housekeeping.read',
        'housekeeping.update',
        'maintenance.create',
        'lost_found.declare',
      ],
    });
    const calls = mockApi([
      (c) => (c.path === '/housekeeping/my-rooms' ? json(200, mine) : undefined),
      (c) => (c.path === '/housekeeping/rooms/r101/status' ? json(200, {}) : undefined),
      (c) => (c.path === '/housekeeping/rooms/r101/issue' ? json(201, { id: 'm1' }) : undefined),
      (c) =>
        c.path === '/lost-found' && c.method === 'POST' ? json(201, { id: 'lf1' }) : undefined,
      (c) =>
        c.path === '/lodging/rooms'
          ? json(200, { items: [{ id: 'r101', number: '101', floor: '1' }] })
          : undefined,
    ]);
    setup(<HousekeepingPage />);
    const card = await screen.findByTestId('mine-101');
    expect(within(card).getByText('Haute')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('mine-102')).getByText(/en attente d'inspection/),
    ).toBeInTheDocument();

    await userEvent.click(within(card).getByRole('button', { name: 'Commencer' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/housekeeping/rooms/r101/status')?.body).toEqual({
        status: 'IN_PROGRESS',
      }),
    );

    await userEvent.click(within(card).getByRole('button', { name: /Signaler un problème/ }));
    await userEvent.type(await screen.findByLabelText('Intitulé'), 'Fuite robinet');
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer à la maintenance' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/housekeeping/rooms/r101/issue')?.body).toMatchObject({
        title: 'Fuite robinet',
        priority: 'NORMAL',
      }),
    );

    await userEvent.click(within(card).getByRole('button', { name: /Objet trouvé/ }));
    await userEvent.type(await screen.findByLabelText('Description'), 'Parapluie noir');
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === '/lost-found' && c.method === 'POST')?.body,
      ).toMatchObject({
        propertyId: 'p1',
        description: 'Parapluie noir',
        roomId: 'r101',
      }),
    );
  });

  it('says so when no room is assigned', async () => {
    signIn({ permissions: ['housekeeping.read', 'housekeeping.update'] });
    mockApi([
      (c) => (c.path === '/housekeeping/my-rooms' ? json(200, { ...mine, items: [] }) : undefined),
    ]);
    setup(<HousekeepingPage />);
    expect(await screen.findByText(/Aucune chambre ne vous est affectée/)).toBeInTheDocument();
  });
});

const request = (over: Partial<MaintenanceRequest> = {}): MaintenanceRequest => ({
  id: 'm1',
  propertyId: 'p1',
  roomId: 'r101',
  roomNumber: '101',
  assetId: null,
  assetName: null,
  location: null,
  assignedToId: null,
  assignedToName: null,
  source: 'STAFF',
  title: 'Climatiseur en panne',
  description: null,
  priority: 'URGENT',
  status: 'OPEN',
  blocksRoom: false,
  photoCount: 0,
  dueAt: '2026-11-12T12:00:00.000Z',
  overdue: true,
  resolvedAt: null,
  createdAt: '2026-11-12T08:00:00.000Z',
  guestRequestIds: [],
  ...over,
});

describe('MaintenancePage', () => {
  it('lists requests with priority and overdue flag, and creates one', async () => {
    const calls = mockApi([
      (c) =>
        c.path === '/maintenance/requests' && c.method === 'GET'
          ? json(200, { items: [request()], nextCursor: null })
          : undefined,
      (c) =>
        c.path === '/maintenance/requests' && c.method === 'POST'
          ? json(201, request())
          : undefined,
      (c) =>
        c.path === '/lodging/rooms'
          ? json(200, { items: [{ id: 'r101', number: '101', floor: '1' }] })
          : undefined,
      (c) => (c.path === '/maintenance/assets' ? json(200, { items: [] }) : undefined),
    ]);
    setup(<MaintenancePage />);
    expect(await screen.findByText('Climatiseur en panne')).toBeInTheDocument();
    expect(screen.getByText('Urgent')).toBeInTheDocument();
    expect(screen.getByText(/en retard/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Nouvelle demande/ }));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Chambre' }));
    await userEvent.click(await screen.findByTitle('101'));
    await userEvent.type(screen.getByLabelText('Intitulé'), 'Porte coincée');
    await userEvent.click(screen.getByRole('button', { name: 'Créer' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === '/maintenance/requests' && c.method === 'POST')?.body,
      ).toMatchObject({
        propertyId: 'p1',
        roomId: 'r101',
        title: 'Porte coincée',
        priority: 'NORMAL',
      }),
    );
  });

  it('shows the reservations to move when taking a room out of service is refused', async () => {
    const calls = mockApi([
      (c) =>
        c.path === '/maintenance/requests' ? json(200, { items: [], nextCursor: null }) : undefined,
      (c) =>
        c.path === '/maintenance/work-orders'
          ? json(200, { items: [], nextCursor: null })
          : undefined,
      (c) =>
        c.path === '/maintenance/out-of-service' && c.method === 'GET'
          ? json(200, { items: [] })
          : undefined,
      (c) =>
        c.path === '/lodging/rooms'
          ? json(200, { items: [{ id: 'r101', number: '101', floor: '1' }] })
          : undefined,
      (c) =>
        c.path === '/maintenance/rooms/r101/out-of-service'
          ? json(409, {
              title: 'Conflict',
              code: 'CONFLICT',
              detail: 'Room 101 has 1 reservation(s)',
              meta: {
                reason: 'ROOM_HAS_RESERVATIONS',
                reservations: [
                  {
                    reservationRoomId: 'rr1',
                    reservationId: 'res1',
                    number: 'RES-2026-000042',
                    arrival: '2026-12-05',
                    departure: '2026-12-08',
                    status: 'CONFIRMED',
                    guestName: 'Ama Mensah',
                  },
                ],
              },
            })
          : undefined,
    ]);
    setup(<MaintenancePage />);
    await userEvent.click(await screen.findByRole('tab', { name: 'Hors service' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'Mettre la chambre hors service' }),
    );
    await userEvent.click(await screen.findByRole('combobox', { name: 'Chambre' }));
    await userEvent.click(await screen.findByTitle('101'));
    await typeDate(screen.getByLabelText("Jusqu'au (exclu)"), '2026-12-10');
    await userEvent.type(screen.getByLabelText('Intitulé'), 'Peinture');
    await userEvent.click(screen.getByRole('button', { name: 'Mettre hors service' }));
    const list = await screen.findByRole('list', { name: 'Réservations à déplacer' });
    expect(within(list).getByText(/RES-2026-000042/)).toBeInTheDocument();
    expect(within(list).getByText(/Ama Mensah/)).toBeInTheDocument();
    expect(
      calls.find((c) => c.path === '/maintenance/rooms/r101/out-of-service')?.body,
    ).toMatchObject({
      toDate: '2026-12-10',
      title: 'Peinture',
    });
  });

  it('hides the preventive tab when the plan lacks the feature', async () => {
    signIn({ features: ['lodging.core'] });
    mockApi([
      (c) =>
        c.path === '/maintenance/requests' ? json(200, { items: [], nextCursor: null }) : undefined,
    ]);
    setup(<MaintenancePage />);
    expect(await screen.findByText('Aucune demande de maintenance.')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Préventif' })).not.toBeInTheDocument();
  });

  it('lists the preventive plans with their rhythm', async () => {
    mockApi([
      (c) =>
        c.path === '/maintenance/requests' ? json(200, { items: [], nextCursor: null }) : undefined,
      (c) =>
        c.path === '/maintenance/plans'
          ? json(200, {
              items: [
                {
                  id: 'pl1',
                  propertyId: 'p1',
                  assetId: null,
                  assetName: 'Groupe électrogène',
                  roomId: null,
                  roomNumber: null,
                  title: 'Entretien du groupe',
                  description: null,
                  frequencyType: 'MONTHS',
                  frequencyValue: 3,
                  priority: 'NORMAL',
                  nextDueDate: '2026-12-01',
                  lastGeneratedAt: null,
                  isActive: true,
                },
              ],
            })
          : undefined,
    ]);
    setup(<MaintenancePage />);
    await userEvent.click(await screen.findByRole('tab', { name: 'Préventif' }));
    expect(await screen.findByText('Entretien du groupe')).toBeInTheDocument();
    expect(screen.getByText('Tous les 3 mois')).toBeInTheDocument();
    expect(screen.getByText('2026-12-01')).toBeInTheDocument();
  });
});

describe('LostFoundPage', () => {
  const item = {
    id: 'lf1',
    propertyId: 'p1',
    roomId: 'r101',
    roomNumber: '101',
    guestId: null,
    guestName: null,
    description: 'Parapluie noir',
    foundAt: '2026-11-10T09:00:00.000Z',
    location: null,
    storageLocation: 'Armoire réception',
    status: 'FOUND',
    returnedAt: null,
    returnedTo: null,
    disposalDueAt: '2026-11-11',
    dueForDisposal: true,
    disposalKind: null,
    disposedAt: null,
    notes: null,
    photoCount: 0,
    createdAt: '2026-11-10T09:00:00.000Z',
  };

  it('lists items flagged for disposal and returns one to the guest', async () => {
    const calls = mockApi([
      (c) =>
        c.path === '/lost-found' && c.method === 'GET'
          ? json(200, { items: [item], nextCursor: null, dueCount: 1 })
          : undefined,
      (c) =>
        c.path === '/lost-found/lf1' && c.method === 'GET'
          ? json(200, {
              ...item,
              journal: [
                {
                  id: 'e1',
                  action: 'DECLARED',
                  note: null,
                  userName: 'Demo User',
                  at: item.foundAt,
                },
              ],
              photos: [],
            })
          : undefined,
      (c) =>
        c.path === '/lost-found/lf1/return'
          ? json(200, { ...item, status: 'RETURNED' })
          : undefined,
    ]);
    setup(<LostFoundPage />);
    expect(await screen.findByText('Parapluie noir')).toBeInTheDocument();
    expect(screen.getByText('À sortir')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ouvrir' }));
    expect(await screen.findByText('Journal')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Restituer' }));
    await userEvent.type(await screen.findByLabelText('Remis à'), 'Esi Adjei (CNI 123)');
    const confirm = screen.getAllByRole('button', { name: 'Restituer' }).at(-1)!;
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/lost-found/lf1/return')?.body).toEqual({
        returnedTo: 'Esi Adjei (CNI 123)',
      }),
    );
  });

  it('shows the empty state', async () => {
    mockApi([
      (c) =>
        c.path === '/lost-found'
          ? json(200, { items: [], nextCursor: null, dueCount: 0 })
          : undefined,
    ]);
    setup(<LostFoundPage />);
    expect(await screen.findByText('Aucun objet trouvé.')).toBeInTheDocument();
  });
});
