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
import type { Level, MinibarRoom, PurchaseOrder, Suggestion, Warehouse } from './api';
import { InventoryPage } from './InventoryPage';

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

const WAREHOUSES: Warehouse[] = [
  { id: 'w1', propertyId: 'p1', name: 'Réserve centrale', kind: 'STORE', isActive: true },
  { id: 'w2', propertyId: 'p1', name: 'Bar', kind: 'BAR', isActive: true },
];

const LEVEL = (over: Partial<Level>): Level => ({
  itemId: 'i1',
  sku: 'RIZ-25',
  itemName: 'Riz parfumé',
  unit: 'kg',
  category: 'Épicerie',
  warehouseId: 'w1',
  warehouseName: 'Réserve centrale',
  kind: 'STORE',
  qty: 40,
  minQty: 10,
  reorderQty: 50,
  avgCost: 800,
  value: 32_000,
  supplierName: null,
  status: 'OK',
  ...over,
});

const LEVELS = {
  items: [
    LEVEL({}),
    LEVEL({
      itemId: 'i2',
      sku: 'HUI-5',
      itemName: 'Huile',
      unit: 'L',
      qty: 3,
      minQty: 5,
      avgCost: 1_200,
      value: 3_600,
      status: 'LOW',
    }),
    LEVEL({
      itemId: 'i3',
      sku: 'SEL-1',
      itemName: 'Sel fin',
      unit: 'kg',
      qty: 0,
      minQty: 2,
      avgCost: 300,
      value: 0,
      status: 'OUT',
    }),
  ],
  nextCursor: null,
  totalValue: 35_600,
};

const PO = (over: Partial<PurchaseOrder> = {}): PurchaseOrder => ({
  id: 'po1',
  propertyId: 'p1',
  number: 'BC-2026-00001',
  status: 'SENT',
  supplierId: 's1',
  supplierName: 'Grossiste Lomé',
  warehouseId: 'w1',
  warehouseName: 'Réserve centrale',
  expectedAt: null,
  total: 100_000,
  currency: 'XOF',
  notes: null,
  cancelReason: null,
  lines: [
    {
      id: 'l1',
      itemId: 'i1',
      sku: 'RIZ-25',
      itemName: 'Riz parfumé',
      unit: 'kg',
      purchaseFactor: 1,
      qty: 100,
      receivedQty: 40,
      unitCost: 1_000,
      amount: 100_000,
    },
  ],
  ...over,
});

const SUGGESTION: Suggestion = {
  id: 'sg1',
  itemId: 'i2',
  sku: 'HUI-5',
  itemName: 'Huile',
  unit: 'L',
  purchaseUnit: null,
  purchaseFactor: 1,
  warehouseName: 'Réserve centrale',
  supplierId: 's1',
  supplierName: 'Grossiste Lomé',
  suggestedQty: 24,
  currentQty: 3,
  avgDaily: 2,
  leadDays: 5,
  safetyQty: 4,
  onOrderQty: 0,
  reason: 'DEMAND',
  status: 'OPEN',
  estimatedCost: 28_800,
};

const ROOMS: { items: MinibarRoom[] } = {
  items: [
    {
      roomId: 'r101',
      number: '101',
      floor: 1,
      roomTypeName: 'Standard',
      inHouse: true,
      stayId: 'st1',
      lastCountAt: null,
      template: {
        id: 'tp1',
        name: 'Standard',
        items: [
          {
            itemId: 'i9',
            sku: 'EAU-50',
            name: 'Eau 50 cl',
            unit: 'bouteille',
            qty: 4,
            price: 500,
            taxId: null,
          },
        ],
      },
    },
  ],
};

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
  if (c.path === '/inventory/warehouses') return json(200, { items: WAREHOUSES });
  if (c.path === '/inventory/levels') return json(200, LEVELS);
  if (c.path === '/inventory/items') return json(200, { items: [], nextCursor: null });
  if (c.path === '/inventory/alerts')
    return json(200, { items: [LEVELS.items[1], LEVELS.items[2]] });
  return undefined;
};

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HmThemeProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <InventoryPage />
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

describe('stock levels', () => {
  it('lists levels with their status and the total value', async () => {
    mockApi([base]);
    setup();
    expect(await screen.findByText('Riz parfumé')).toBeInTheDocument();
    expect(screen.getByText('Huile')).toBeInTheDocument();
    expect(screen.getByText('Bas')).toBeInTheDocument();
    expect(screen.getByText('Rupture')).toBeInTheDocument();
    expect(screen.getByText(/35.?600 XOF/)).toBeInTheDocument();
  });

  it('shows an empty state when there is no stock', async () => {
    mockApi([
      (c) =>
        c.path === '/inventory/levels'
          ? json(200, { items: [], nextCursor: null, totalValue: 0 })
          : undefined,
      base,
    ]);
    setup();
    expect(await screen.findByText('Aucun stock à afficher.')).toBeInTheDocument();
  });

  it('shows an error with a retry button when loading fails', async () => {
    let fail = true;
    mockApi([
      (c) =>
        c.path === '/inventory/levels' && fail
          ? json(500, { title: 'boom', code: 'INTERNAL' })
          : undefined,
      base,
    ]);
    setup();
    const retry = await screen.findByRole('button', { name: 'Réessayer' });
    fail = false;
    await userEvent.click(retry);
    expect(await screen.findByText('Riz parfumé')).toBeInTheDocument();
  });

  it('refreshes on a realtime low-stock event', async () => {
    const calls = mockApi([base]);
    setup();
    await screen.findByText('Riz parfumé');
    const before = calls.filter((c) => c.path === '/inventory/levels').length;
    socketMock.emit('event', { type: 'inventory.low_stock', payload: {} });
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/inventory/levels').length).toBeGreaterThan(before),
    );
  });

  it('lists the items under their threshold in the alerts view', async () => {
    mockApi([base]);
    setup();
    await userEvent.click(await screen.findByText('Alertes'));
    expect(await screen.findByText('Sel fin')).toBeInTheDocument();
    expect(screen.queryByText('Riz parfumé')).not.toBeInTheDocument();
  });

  it('records a stock entry from the levels screen', async () => {
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/inventory/movements/entry' ? json(201, {}) : undefined,
      (c) =>
        c.path === '/inventory/items'
          ? json(200, {
              items: [
                {
                  id: 'i1',
                  sku: 'RIZ-25',
                  name: 'Riz parfumé',
                  unit: 'kg',
                  purchaseUnit: null,
                  purchaseFactor: 1,
                  consumptionUnit: null,
                  consumptionFactor: 1,
                  category: null,
                  minQty: 10,
                  reorderQty: 50,
                  safetyQty: 0,
                  avgCost: 800,
                  salePrice: null,
                  supplierId: null,
                  supplierName: null,
                  leadTimeDays: null,
                  isActive: true,
                },
              ],
              nextCursor: null,
            })
          : undefined,
      base,
    ]);
    setup();
    await screen.findByText('Riz parfumé');
    await userEvent.click(screen.getByRole('button', { name: 'Entrée de stock' }));
    const dialog = await screen.findByRole('dialog');
    const pick = async (label: RegExp, option: string) => {
      await userEvent.click(within(dialog).getByLabelText(label));
      await userEvent.click(await screen.findByTitle(option));
    };
    await pick(/Magasin/, 'Réserve centrale');
    await pick(/Article/, 'Riz parfumé (kg)');
    await userEvent.type(within(dialog).getByLabelText('Quantité'), '12');
    await userEvent.type(within(dialog).getByLabelText('Coût unitaire'), '900');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/inventory/movements/entry')?.body).toMatchObject({
        warehouseId: 'w1',
        itemId: 'i1',
        qty: 12,
        unitCost: 900,
      }),
    );
  });
});

describe('permissions', () => {
  it('hides the write actions and the minibar tab from a read-only user', async () => {
    signIn({ permissions: ['inventory.read'] });
    mockApi([base]);
    setup();
    await screen.findByText('Riz parfumé');
    expect(screen.queryByRole('button', { name: 'Entrée de stock' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajuster au comptage' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Minibar' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Rapports' })).toBeInTheDocument();
  });

  it('shows only the minibar to an agent who can consume', async () => {
    signIn({ permissions: ['inventory.consume'] });
    mockApi([base]);
    setup();
    expect(await screen.findByRole('tab', { name: 'Minibar' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Achats' })).not.toBeInTheDocument();
  });
});

describe('purchasing', () => {
  const posHandler: Handler = (c) => {
    if (c.method === 'GET' && c.path === '/inventory/purchase-orders')
      return json(200, { items: [PO()], nextCursor: null });
    if (c.method === 'GET' && c.path === '/inventory/purchase-orders/po1') return json(200, PO());
    return undefined;
  };

  it('receives part of a purchase order', async () => {
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/inventory/purchase-orders/po1/receive'
          ? json(200, PO({ status: 'PARTIAL' }))
          : undefined,
      posHandler,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Achats' }));
    await userEvent.click(await screen.findByText('BC-2026-00001'));
    await userEvent.click(await screen.findByRole('button', { name: 'Réceptionner' }));
    const dialog = (await screen.findAllByRole('dialog')).at(-1)!;
    const qty = await within(dialog).findByLabelText('Reçu Riz parfumé');
    await userEvent.clear(qty);
    await userEvent.type(qty, '30');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === '/inventory/purchase-orders/po1/receive')?.body,
      ).toMatchObject({ warehouseId: 'w1', lines: [{ lineId: 'l1', qty: 30 }] }),
    );
  });

  it('only offers to send a draft order', async () => {
    mockApi([
      (c) =>
        c.path === '/inventory/purchase-orders/po1'
          ? json(200, PO({ status: 'DRAFT' }))
          : undefined,
      posHandler,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Achats' }));
    await userEvent.click(await screen.findByText('BC-2026-00001'));
    expect(
      await screen.findByRole('button', { name: 'Envoyer au fournisseur' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Réceptionner' })).not.toBeInTheDocument();
  });
});

describe('suggestions', () => {
  it('shows the computation behind a suggestion and drafts a purchase order', async () => {
    const calls = mockApi([
      (c) =>
        c.path === '/inventory/suggestions' && c.method === 'GET'
          ? json(200, { items: [SUGGESTION] })
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/inventory/suggestions/purchase-order'
          ? json(201, { orders: [{ id: 'po2', number: 'BC-2026-00002' }] })
          : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Suggestions' }));
    expect(await screen.findByText('Huile')).toBeInTheDocument();
    expect(screen.getByText('Demande')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('checkbox')[1]!);
    await userEvent.click(screen.getByRole('button', { name: 'Créer un bon de commande' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/inventory/suggestions/purchase-order')?.body).toEqual({
        suggestionIds: ['sg1'],
      }),
    );
  });
});

describe('minibar count', () => {
  it('computes the amount to bill and posts the remaining quantities', async () => {
    const calls = mockApi([
      (c) => (c.path === '/inventory/minibar/rooms' ? json(200, ROOMS) : undefined),
      (c) =>
        c.method === 'POST' && c.path === '/inventory/minibar/counts'
          ? json(201, { id: 'mc1', roomNumber: '101', totalAmount: 1_000, refill: [] })
          : undefined,
      base,
    ]);
    setup();
    await userEvent.click(await screen.findByRole('tab', { name: 'Minibar' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Chambre 101' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText('Restant Eau 50 cl');
    await userEvent.clear(input);
    await userEvent.type(input, '2');
    expect(within(dialog).getByText(/À facturer : 1.?000 XOF/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Valider le comptage' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/inventory/minibar/counts')?.body).toEqual({
        roomId: 'r101',
        lines: [{ itemId: 'i9', remaining: 2 }],
      }),
    );
  });
});
