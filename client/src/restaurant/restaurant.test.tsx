import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HmThemeProvider } from '@hm/ui';

import { useMeStore } from '../auth/session';
import i18n from '../i18n';
import { usePropertyStore } from '../reservations/property';
import { ME, json, signIn, signOut } from '../test-utils';
import type {
  AdjustmentsReport,
  Floor,
  KitchenTicket,
  Menu,
  Order,
  Outlet,
  SalesReport,
  TableReservation,
} from './api';
import { RestaurantPage } from './RestaurantPage';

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

const OUTLET: Outlet = {
  id: 'o1',
  propertyId: 'p1',
  type: 'RESTAURANT',
  name: 'Restaurant principal',
  departmentId: null,
  departmentCode: 'RES',
  openingHours: { lunch: '12:00-15:00' },
  kitchenConfig: { stations: [{ code: 'GRILL', name: 'Grill' }], screen: true },
  reservationConfig: {
    slotMinutes: 90,
    maxCoversPerSlot: 30,
    residentPriority: { mode: 'QUOTA' },
  },
  isActive: true,
};

const table = (number: string, status: Floor['tables'][number]['status'], extra = {}) => ({
  id: `t${number}`,
  number,
  zone: 'Salle',
  capacity: 4,
  posX: 0,
  posY: 0,
  shape: 'SQUARE' as const,
  isActive: true,
  status,
  orders: [],
  reservation: null,
  ...extra,
});

const FLOOR: Floor = {
  outletId: 'o1',
  summary: { FREE: 1, OCCUPIED: 1, RESERVED: 1, BILL_REQUESTED: 1, OUT_OF_SERVICE: 0 },
  tables: [
    table('T1', 'FREE'),
    table('T2', 'OCCUPIED', {
      orders: [
        {
          id: 'ord1',
          number: 'CMD-1',
          status: 'OPEN',
          covers: 2,
          total: 5_000,
          openedAt: '2026-11-12T12:00:00Z',
          billRequestedAt: null,
          pendingItems: 0,
          readyItems: 0,
        },
      ],
    }),
    table('T3', 'RESERVED', {
      reservation: {
        id: 'b1',
        guestName: 'M. Kossi',
        partySize: 4,
        startAt: '2026-11-12T19:30:00Z',
        isResident: true,
      },
    }),
    table('T4', 'BILL_REQUESTED'),
  ],
  looseOrders: [],
};

const ITEM = (id: string, fr: string, over = {}) => ({
  id,
  categoryId: 'c1',
  name: { fr, en: null },
  description: null,
  price: 5_000,
  effectivePrice: 5_000,
  special: null,
  taxId: null,
  station: 'GRILL',
  dietaryTags: [],
  allergens: [],
  modifierGroups: [],
  isAvailable: true,
  available: true,
  ...over,
});

const MENU: Menu = {
  outletId: 'o1',
  date: '2026-11-12',
  categories: [
    {
      id: 'c1',
      name: { fr: 'Plats', en: null },
      sort: 1,
      items: [
        ITEM('m1', 'Poisson braisé', { allergens: ['FISH'] }),
        ITEM('m2', 'Salade verte', { price: 2_000, effectivePrice: 2_000 }),
        ITEM('m3', 'Fufu', { available: false, isAvailable: false }),
      ],
    },
  ],
  uncategorized: [],
  specials: [],
};

const ORDER = (over: Partial<Order> = {}): Order => ({
  id: 'ord1',
  number: 'CMD-1',
  outletId: 'o1',
  outletName: 'Restaurant principal',
  type: 'DINE_IN',
  status: 'OPEN',
  tableId: 'tT2',
  tableNumber: 'T2',
  roomId: null,
  roomNumber: null,
  stayId: null,
  guestId: 'g1',
  guestName: 'Ama Kofi',
  guestAlerts: { allergies: ['poisson'] },
  covers: 2,
  currency: 'XOF',
  total: 5_000,
  discountTotal: 0,
  billRequestedAt: null,
  items: [
    {
      id: 'i1',
      menuItemId: 'm2',
      label: 'Salade verte',
      qty: 1,
      unitPrice: 5_000,
      lineTotal: 5_000,
      discountAmount: 0,
      discountReason: null,
      isComplimentary: false,
      charged: 5_000,
      status: 'PENDING',
      station: null,
      modifiers: [],
      note: null,
      allergyAlerts: [],
    },
  ],
  ...over,
});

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
  if (c.method === 'GET' && c.path === '/restaurant/outlets') return json(200, { items: [OUTLET] });
  if (c.method === 'GET' && c.path === '/restaurant/outlets/o1/floor') return json(200, FLOOR);
  if (c.method === 'GET' && c.path === '/restaurant/outlets/o1/menu') return json(200, MENU);
  return undefined;
};

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HmThemeProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <RestaurantPage />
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
  socketMock.handlers.clear();
});
afterEach(() => {
  signOut();
  vi.unstubAllGlobals();
});

describe('floor plan and order taking', () => {
  it('shows the four service statuses and opens the order of an occupied table', async () => {
    mockApi([(c) => (c.path === '/restaurant/orders/ord1' ? json(200, ORDER()) : undefined), base]);
    setup();
    for (const label of ['Libre T1', 'Occupée T2', 'Réservée T3', 'Addition demandée T4'])
      expect(await screen.findByRole('button', { name: label })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réservée T3' })).toHaveAttribute(
      'data-status',
      'RESERVED',
    );
    expect(screen.getByText(/M\. Kossi/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Occupée T2' }));
    expect(await screen.findByText('Commande CMD-1')).toBeInTheDocument();
    expect(screen.getByText(/Allergies déclarées : poisson/)).toBeInTheDocument();
    // the sold-out dish cannot be ordered
    expect(screen.getByRole('button', { name: 'Fufu' })).toBeDisabled();
    // allergens are shown translated (a tag), never as the raw English code
    const dish = screen.getByRole('button', { name: 'Poisson braisé' });
    expect(within(dish).getByText('Poisson')).toBeInTheDocument();
    expect(within(dish).queryByText('FISH')).not.toBeInTheDocument();
  });

  it('opens a new order on a free table', async () => {
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/restaurant/orders'
          ? json(201, ORDER({ id: 'ord9', number: 'CMD-9', items: [], total: 0 }))
          : undefined,
      (c) =>
        c.path === '/restaurant/orders/ord9'
          ? json(200, ORDER({ id: 'ord9', number: 'CMD-9', items: [], total: 0 }))
          : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Libre T1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByText('Commande CMD-9')).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST' && c.path === '/restaurant/orders');
    expect(post?.body).toMatchObject({
      outletId: 'o1',
      type: 'DINE_IN',
      tableId: 'tT1',
      covers: 2,
    });
  });

  it('warns about an allergy and only orders after the waiter confirms (EX-44)', async () => {
    let attempts = 0;
    const calls = mockApi([
      (c) =>
        c.path === '/restaurant/orders/ord1' && c.method === 'GET' ? json(200, ORDER()) : undefined,
      (c) => {
        if (c.method === 'POST' && c.path === '/restaurant/orders/ord1/items') {
          attempts += 1;
          return (c.body as { acknowledgeAllergies: boolean }).acknowledgeAllergies
            ? json(201, ORDER())
            : json(409, {
                title: 'Conflict',
                status: 409,
                code: 'CONFLICT',
                meta: {
                  reason: 'ALLERGY_CONFLICT',
                  conflicts: [
                    {
                      menuItemId: 'm1',
                      name: 'Poisson braisé',
                      allergen: 'FISH',
                      allergenLabel: 'Poisson',
                      allergy: 'poisson',
                    },
                  ],
                },
              });
        }
        return undefined;
      },
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Occupée T2' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Poisson braisé' }));
    expect(await screen.findByText(/Poisson braisé : Poisson/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Ajouter quand même' }));
    await waitFor(() => expect(attempts).toBe(2));
    const sent = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/items'));
    expect(sent[0]!.body).toMatchObject({ acknowledgeAllergies: false });
    expect(sent[1]!.body).toMatchObject({ acknowledgeAllergies: true });
  });

  it('sends the pending lines to the kitchen', async () => {
    const calls = mockApi([
      (c) =>
        c.path === '/restaurant/orders/ord1' && c.method === 'GET' ? json(200, ORDER()) : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/restaurant/orders/ord1/send'
          ? json(200, { tickets: [] })
          : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Occupée T2' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Envoyer en cuisine' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/restaurant/orders/ord1/send')).toBe(true),
    );
  });
});

describe('discounts, offers and cancellations (OP-54)', () => {
  const orderHandler: Handler = (c) =>
    c.path === '/restaurant/orders/ord1' && c.method === 'GET' ? json(200, ORDER()) : undefined;

  it('hides the sensitive actions without their permission', async () => {
    signIn({ permissions: ['restaurant.orders.read', 'restaurant.orders.update'] });
    mockApi([orderHandler, base]);
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Occupée T2' }));
    await screen.findByText('Commande CMD-1');
    expect(screen.queryByRole('button', { name: 'Remise' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Offrir' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Annuler la commande' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Encaisser' })).not.toBeInTheDocument();
  });

  it('requires a reason before applying a discount', async () => {
    const calls = mockApi([
      orderHandler,
      (c) =>
        c.method === 'POST' && c.path === '/restaurant/orders/ord1/discount'
          ? json(200, ORDER())
          : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Occupée T2' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Remise' }));
    const confirm = await screen.findByRole('button', { name: 'Confirmer' });
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Motif (obligatoire)'), 'Client fidèle');
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/discount'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/discount'))!.body).toMatchObject({
      percent: 10,
      reason: 'Client fidèle',
    });
  });

  it('cancels a line with a reason', async () => {
    const calls = mockApi([
      orderHandler,
      (c) =>
        c.method === 'POST' && c.path.endsWith('/items/i1/void') ? json(200, ORDER()) : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Occupée T2' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Annuler la ligne' }));
    await userEvent.type(await screen.findByLabelText('Motif (obligatoire)'), 'Erreur de saisie');
    await userEvent.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/items/i1/void'))).toBe(true));
  });

  it('charges to the room and shows the API conflict when the guest is not in house', async () => {
    mockApi([
      (c) =>
        c.path === '/restaurant/orders/ord1' && c.method === 'GET'
          ? json(200, ORDER({ items: [{ ...ORDER().items[0]!, status: 'SENT' }] }))
          : undefined,
      (c) =>
        c.method === 'POST' && c.path.endsWith('/room-charge')
          ? json(409, {
              title: 'Conflict',
              status: 409,
              code: 'CONFLICT',
              meta: { reason: 'NO_ACTIVE_STAY' },
            })
          : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('button', { name: 'Occupée T2' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Sur la chambre' }));
    expect(await screen.findByText(/pas en séjour/)).toBeInTheDocument();
  });
});

describe('kitchen screen', () => {
  const TICKET: KitchenTicket = {
    orderId: 'ord1',
    number: 'CMD-1',
    type: 'DINE_IN',
    tableNumber: 'T2',
    roomNumber: null,
    waiterName: 'Ama',
    ageMinutes: 7,
    hasAllergyAlert: true,
    items: [
      {
        id: 'i1',
        label: 'Poisson braisé',
        qty: 2,
        status: 'SENT',
        station: 'GRILL',
        modifiers: ['Piment'],
        note: null,
        allergyAlerts: [{ allergen: 'FISH', allergy: 'poisson', label: 'Poisson' }],
      },
    ],
  };

  it('lists the tickets with the allergy alert, advances an item and refreshes live', async () => {
    let tickets = [TICKET];
    const calls = mockApi([
      (c) => (c.path === '/restaurant/kitchen' ? json(200, { tickets, stations: [] }) : undefined),
      (c) =>
        c.method === 'POST' && c.path.endsWith('/items/i1/status') ? json(200, ORDER()) : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Cuisine' }));
    expect(await screen.findByText('Poisson braisé')).toBeInTheDocument();
    expect(screen.getAllByText('ALLERGIE').length).toBeGreaterThan(0);
    expect(screen.getByText(/Poisson \(poisson\)/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Préparer' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/status'))?.body).toEqual({ status: 'PREPARING' }),
    );

    tickets = [];
    act(() => {
      socketMock.emit('event', {
        type: 'restaurant.item_status',
        payload: { propertyId: 'p1', orderId: 'ord1' },
      });
    });
    expect(await screen.findByText('Aucune commande en cours.')).toBeInTheDocument();
  });

  it('shows an error state with a retry', async () => {
    mockApi([
      (c) =>
        c.path === '/restaurant/kitchen'
          ? json(500, { title: 'boom', status: 500, code: 'INTERNAL_ERROR' })
          : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Cuisine' }));
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });
});

describe('menu admin', () => {
  it('lists dishes with allergens and switches a dish to sold out', async () => {
    const calls = mockApi([
      (c) => (c.method === 'PUT' && c.path.endsWith('/availability') ? json(200, {}) : undefined),
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Carte' }));
    expect(await screen.findByText('Poisson braisé')).toBeInTheDocument();
    expect(screen.getByText('Poisson')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('switch', { name: 'Disponible Salade verte' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.path).toBe(
        '/restaurant/outlets/o1/menu/items/m2/availability',
      ),
    );
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ isAvailable: false });
  });

  it('shows an empty state when the menu has no dish', async () => {
    mockApi([
      (c) =>
        c.path === '/restaurant/outlets/o1/menu'
          ? json(200, { ...MENU, categories: [], uncategorized: [] })
          : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Carte' }));
    expect(await screen.findByText('La carte est vide.')).toBeInTheDocument();
  });
});

describe('table reservations', () => {
  const BOOKING: TableReservation = {
    id: 'b1',
    outletId: 'o1',
    guestName: 'M. Kossi',
    phone: null,
    partySize: 4,
    startAt: '2026-11-12T19:30:00Z',
    endAt: '2026-11-12T21:00:00Z',
    tableId: 'tT3',
    tableNumber: 'T3',
    stayId: 's1',
    isResident: true,
    status: 'BOOKED',
    notes: null,
  };

  it('lists the day with the resident flag and seats a booking', async () => {
    const calls = mockApi([
      (c) =>
        c.path === '/restaurant/table-reservations'
          ? json(200, { items: [BOOKING], covers: 4, residentCovers: 4 })
          : undefined,
      (c) =>
        c.path === '/restaurant/table-reservations/availability'
          ? json(200, {
              slots: [
                {
                  startAt: '2026-11-12T19:00:00Z',
                  remainingResident: 20,
                  remainingPublic: 14,
                  keptForResidents: 6,
                  bookable: true,
                },
              ],
            })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path.endsWith('/status')
          ? json(200, { reservation: BOOKING, order: null })
          : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Réservations' }));
    expect(await screen.findByText('M. Kossi')).toBeInTheDocument();
    expect(screen.getByText('Résident')).toBeInTheDocument();
    expect(screen.getByText(/4 couvert\(s\) réservés, dont 4 résidents/)).toBeInTheDocument();
    expect(await screen.findByText(/6 gardées pour les résidents/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Installer' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === '/restaurant/table-reservations/b1/status')?.body,
      ).toEqual({
        status: 'SEATED',
      }),
    );
  });

  it('shows an empty state for a day without booking', async () => {
    mockApi([
      (c) =>
        c.path === '/restaurant/table-reservations'
          ? json(200, { items: [], covers: 0, residentCovers: 0 })
          : undefined,
      (c) => (c.path.endsWith('/availability') ? json(200, { slots: [] }) : undefined),
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Réservations' }));
    expect(await screen.findByText('Aucune réservation ce jour.')).toBeInTheDocument();
  });
});

describe('reports', () => {
  it('shows the sales and the discount journal', async () => {
    const bucket = (key: string, label: string, total: number) => ({
      key,
      label,
      orders: 2,
      quantity: 5,
      total,
    });
    const sales: SalesReport = {
      from: '2026-11-12',
      to: '2026-11-12',
      totals: { ...bucket('total', 'total', 25_000), averageTicket: 12_500 },
      byDay: [bucket('2026-11-12', '2026-11-12', 25_000)],
      byOutlet: [bucket('o1', 'Restaurant principal', 25_000)],
      byCategory: [bucket('c1', 'Plats', 25_000)],
      byWaiter: [bucket('w1', 'Ama Waiter', 25_000)],
      byPaymentMode: [
        { method: 'CARD', count: 1, amount: 15_000 },
        { method: 'ROOM_CHARGE', count: 1, amount: 10_000 },
      ],
      adjustments: {},
    };
    const adj: AdjustmentsReport = {
      summary: { DISCOUNT: { count: 1, amount: 1_000 } },
      items: [
        {
          id: 'a1',
          kind: 'DISCOUNT',
          amount: 1_000,
          percent: 10,
          reason: 'Client fidèle',
          businessDate: '2026-11-12',
          orderNumber: 'CMD-1',
          outletName: 'Restaurant principal',
          itemLabel: null,
          createdByName: 'Manager',
        },
      ],
    };
    mockApi([
      (c) => (c.path === '/restaurant/reports/sales' ? json(200, sales) : undefined),
      (c) => (c.path === '/restaurant/reports/adjustments' ? json(200, adj) : undefined),
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Rapports' }));
    expect(await screen.findByText('Ama Waiter')).toBeInTheDocument();
    expect(screen.getAllByText(/25\s?000 XOF/).length).toBeGreaterThan(0);
    expect(screen.getByText('Plats')).toBeInTheDocument();
    expect(await screen.findByText('Client fidèle')).toBeInTheDocument();
    expect(screen.getByText('Manager')).toBeInTheDocument();
  });

  it('hides the reports tab without restaurant.reports.read', async () => {
    signIn({ permissions: ['restaurant.orders.read'] });
    mockApi([base]);
    setup();
    await screen.findByRole('tab', { name: 'Service' });
    expect(screen.queryByRole('tab', { name: 'Rapports' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Configuration' })).not.toBeInTheDocument();
  });
});

describe('English interface', () => {
  it('translates the service view', async () => {
    await i18n.changeLanguage('en');
    mockApi([base]);
    setup();
    expect(await screen.findByRole('button', { name: 'Free T1' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Kitchen' })).toBeInTheDocument();
  });
});

describe('empty state', () => {
  it('invites to create an outlet when none exists', async () => {
    mockApi([(c) => (c.path === '/restaurant/outlets' ? json(200, { items: [] }) : undefined)]);
    setup();
    expect(await screen.findByText(/Aucun point de vente/)).toBeInTheDocument();
  });
});
