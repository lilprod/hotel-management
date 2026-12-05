import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HmThemeProvider } from '@hm/ui';
import { App as AntApp } from 'antd';

import { useMeStore } from '../auth/session';
import i18n from '../i18n';
import { ME, json, signIn, signOut } from '../test-utils';
import type { CatalogueEntry, Dashboard, DepartmentsResponse, ForecastResponse, KpiBlock, Kpi, TabularReport } from './api';
import { DashboardView } from './DashboardView';
import { ReportsPage } from './ReportsPage';
import { bpText, durationText, pointsText, variationText } from './format';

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

const kpi = (over: Partial<Kpi> = {}): Kpi => ({
  sold: 25,
  available: 59,
  roomRevenue: 770_000,
  totalRevenue: 990_000,
  days: 12,
  occupancyBp: 4237,
  adr: 30_800,
  revpar: 13_051,
  ...over,
});
const block = (over: Partial<KpiBlock> = {}): KpiBlock => ({
  period: { from: '2026-11-01', to: '2026-11-12' },
  kpi: kpi(),
  estimated: true,
  n1: {
    period: { from: '2025-11-01', to: '2025-11-12' },
    kpi: kpi({ occupancyBp: 2000, adr: 25_000, revpar: 5000 }),
    estimated: false,
    variationBp: { occupancyPointsBp: 2237, adr: 2320, revpar: 15_102, roomRevenue: null, totalRevenue: null },
  },
  previous: {
    period: { from: '2026-10-01', to: '2026-10-12' },
    kpi: kpi(),
    variationBp: { occupancyPointsBp: -300, adr: -150, revpar: 400, roomRevenue: null, totalRevenue: null },
  },
  ...over,
});

const DASH: Dashboard = {
  empty: false,
  properties: [{ id: 'p1', name: 'Hôtel Démo Lomé' }],
  propertyId: 'p1',
  currency: 'XOF',
  timezone: 'Africa/Lome',
  businessDate: '2026-11-12',
  lastClosedDate: '2026-11-11',
  today: {
    date: '2026-11-12',
    estimated: true,
    occupancy: { sold: 3, available: 4, bp: 7500 },
    movements: {
      arrivals: { expected: 3, done: 1 },
      departures: { expected: 2, done: 2 },
      inHouse: 5,
    },
    revenue: { total: 130_000, byDepartment: { ROOM: 110_000, RES: 20_000 } },
  },
  month: {
    from: '2026-11-01',
    to: '2026-11-12',
    estimated: true,
    revenue: { total: 990_000, byDepartment: { ROOM: 770_000, RES: 220_000 } },
  },
  kpis: { day: block(), mtd: block(), ytd: block({ previous: null }) },
  series: {
    daily: [
      { date: '2026-11-11', estimated: false, hasData: true, occupancyBp: 4000, adr: 30_000, revpar: 12_000, roomRevenue: 60_000, totalRevenue: 80_000 },
      { date: '2026-11-12', estimated: true, hasData: true, occupancyBp: 7500, adr: 36_667, revpar: 27_500, roomRevenue: 110_000, totalRevenue: 130_000 },
    ],
    monthly: [
      { month: '2026-10', estimated: false, occupancyBp: 5000, adr: 30_000, revpar: 15_000, roomRevenue: 1, totalRevenue: 2_000_000, n1: { occupancyBp: 4000, adr: 28_000, revpar: 11_000, totalRevenue: 1_800_000, hasData: true } },
      { month: '2026-11', estimated: true, occupancyBp: 4237, adr: 30_800, revpar: 13_051, roomRevenue: 1, totalRevenue: 990_000, n1: { occupancyBp: 2000, adr: 25_000, revpar: 5000, totalRevenue: 300_000, hasData: true } },
    ],
  },
};

const CATALOGUE: CatalogueEntry[] = [
  { key: 'kpi', group: 'lodging', period: true, allowed: true, reason: null },
  { key: 'revenue', group: 'finance', period: true, allowed: true, reason: null },
  { key: 'forecast', group: 'planning', period: false, allowed: false, reason: 'permission' },
  { key: 'spa', group: 'spa', period: true, allowed: false, reason: 'plan' },
];

const KPI_REPORT: TabularReport = {
  key: 'kpi',
  title: 'Indicateurs',
  subtitle: 'Hôtel Démo',
  currency: 'XOF',
  from: '2026-11-01',
  to: '2026-11-11',
  generatedAt: '2026-11-12T08:00:00.000Z',
  summary: [{ label: 'ADR', value: 30_000, type: 'money' }],
  sections: [
    {
      columns: [
        { label: 'Date', type: 'date' },
        { label: 'Chambres vendues', type: 'int' },
        { label: 'TO (%)', type: 'bp' },
      ],
      rows: [['2026-11-05', 2, 4000]],
      totals: ['Total', 22, 4000],
    },
  ],
  notes: ['Jours clôturés uniquement'],
};

const DEPTS: DepartmentsResponse = {
  propertyId: 'p1',
  currency: 'XOF',
  from: '2026-11-01',
  to: '2026-11-11',
  available: ['restaurant', 'maintenance'],
  blocks: {
    restaurant: {
      covers: 1802,
      orders: 60,
      revenue: 900_000,
      averageTicket: 15_000,
      revenuePerCover: 7500,
      byOutlet: [{ id: 'o1', name: 'Restaurant', orders: 60, covers: 120, revenue: 900_000 }],
      byWaiter: [{ id: 'w1', name: 'Kodjo Mensah', orders: 30, covers: 60, revenue: 450_000 }],
    },
    maintenance: {
      open: 2,
      created: 5,
      resolved: 3,
      avgResolutionMinutes: 125,
      byPriority: [{ priority: 'URGENT', open: 1, created: 2, resolved: 1, avgResolutionMinutes: 60 }],
    },
  },
};

const FORECAST: ForecastResponse = {
  empty: false,
  currency: 'XOF',
  businessDate: '2026-11-12',
  horizon: 90,
  method: { onTheBooks: 'OTB', pickup: 'pick-up rule' },
  windows: [
    { horizon: 30, from: '2026-11-12', to: '2026-12-11', available: 120, otbRooms: 40, otbOccupancyBp: 3333, otbRevenue: 1_200_000, pendingRooms: 6, pendingRevenue: 180_000, projectedRooms: 60, projectedOccupancyBp: 5000, projectedRevenue: 1_800_000, projectionShareBp: 10_000 },
    { horizon: 60, from: '2026-11-12', to: '2027-01-10', available: 240, otbRooms: 50, otbOccupancyBp: 2083, otbRevenue: 1_500_000, pendingRooms: 6, pendingRevenue: 180_000, projectedRooms: 90, projectedOccupancyBp: 3750, projectedRevenue: 2_700_000, projectionShareBp: 9000 },
    { horizon: 90, from: '2026-11-12', to: '2027-02-09', available: 360, otbRooms: 55, otbOccupancyBp: 1527, otbRevenue: 1_650_000, pendingRooms: 6, pendingRevenue: 180_000, projectedRooms: 110, projectedOccupancyBp: 3055, projectedRevenue: 3_300_000, projectionShareBp: 8000 },
  ],
  days: [
    { date: '2026-11-12', available: 4, otbRooms: 3, otbRevenue: 110_000, pendingRooms: 1, pendingRevenue: 99_000, projectedRooms: 4, projectedRevenue: 140_000, basis: 'projection', method: 'pickup' },
  ],
};

interface Call {
  method: string;
  path: string;
  query: string;
  body: unknown;
}
type Handler = (c: Call) => Response | undefined;

function mockApi(handlers: Record<string, () => Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const [p, query = ''] = url.replace(/^.*\/api\/v1\/t/, '').split('?');
      const raw = init?.body;
      const call = { method: init?.method ?? 'GET', path: p!, query, body: typeof raw === 'string' ? JSON.parse(raw) : undefined };
      calls.push(call);
      const h = handlers[`${call.method} ${call.path}`];
      return h ? h() : json(404, { title: 'nf', code: 'NOT_FOUND' });
    }),
  );
  return calls;
}
void (null as unknown as Handler);

function wrap(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <HmThemeProvider>
      <AntApp>
        <QueryClientProvider client={qc}>
          <MemoryRouter>{ui}</MemoryRouter>
        </QueryClientProvider>
      </AntApp>
    </HmThemeProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  signIn();
  useMeStore.setState({ me: ME });
  socketMock.handlers.clear();
});
afterEach(() => {
  signOut();
  vi.unstubAllGlobals();
});

describe('formatting', () => {
  it('formats basis points with integer maths in both languages', () => {
    expect(bpText(4237, 'fr')).toBe('42,3 %');
    expect(bpText(4237, 'fr', 2)).toBe('42,37 %');
    expect(bpText(4237, 'en', 2)).toBe('42.37%');
    expect(variationText(-1500, 'fr')).toBe('-15,0 %');
    expect(variationText(null, 'fr')).toBe('—');
    expect(pointsText(2237, 'fr')).toBe('+22,4 pt');
    expect(durationText(125)).toBe('2 h 05');
    expect(durationText(35)).toBe('35 min');
  });
});

describe('dashboard (OP-100)', () => {
  it('shows occupancy, movements, TO / ADR / RevPAR with N-1 and previous, revenue by department', async () => {
    mockApi({ 'GET /analytics/dashboard': () => json(200, DASH) });
    wrap(<DashboardView />);
    expect(await screen.findByText('Arrivées')).toBeInTheDocument();
    expect(screen.getByText('1 / 3')).toBeInTheDocument(); // arrivals done / planned
    expect(screen.getByText('2 / 2')).toBeInTheDocument(); // departures
    // The day card: 75 % occupancy is the estimate of the open day.
    const day = screen.getByLabelText('Journée');
    expect(within(day).getByText('Estimé')).toBeInTheDocument();
    const mtd = screen.getByLabelText('Mois en cours');
    expect(within(mtd).getByText('42,3 %')).toBeInTheDocument();
    expect(within(mtd).getByText(/30\s?800 XOF/)).toBeInTheDocument();
    expect(within(mtd).getByText(/13\s?051 XOF/)).toBeInTheDocument();
    expect(within(mtd).getAllByText(/vs N-1/).length).toBe(3);
    expect(within(mtd).getAllByText(/vs période préc\./).length).toBe(3);
    // The year has no previous period.
    expect(within(screen.getByLabelText('Année en cours')).queryByText(/vs période préc\./)).toBeNull();
    // Revenue of the month by department.
    expect(screen.getByText('CA du mois par département')).toBeInTheDocument();
    expect(screen.getAllByText('Hébergement').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Restauration et bar').length).toBeGreaterThan(0);
    // Charts are labelled images, with their figures kept in the tables.
    expect(screen.getByRole('img', { name: /30 derniers jours/ })).toBeInTheDocument();
    // Advanced plan: no upsell.
    expect(screen.queryByText('Allez plus loin avec les analyses avancées')).toBeNull();
  });

  it('says there is no N-1 history instead of comparing with nothing', async () => {
    const noN1 = block({
      n1: { period: { from: '2025-11-01', to: '2025-11-12' }, kpi: kpi({ available: 0, sold: 0, occupancyBp: 0, adr: 0, revpar: 0 }), estimated: false, variationBp: { occupancyPointsBp: 4237, adr: null, revpar: null, roomRevenue: null, totalRevenue: null } },
    });
    mockApi({ 'GET /analytics/dashboard': () => json(200, { ...DASH, kpis: { day: noN1, mtd: noN1, ytd: noN1 } }) });
    wrap(<DashboardView />);
    expect((await screen.findAllByText('Pas d’historique N-1')).length).toBe(9);
  });

  it('Standard plan: keeps the indicators and shows the upsell banner', async () => {
    signIn({ features: ['lodging.core'], permissions: ['analytics.read'] });
    mockApi({ 'GET /analytics/dashboard': () => json(200, DASH) });
    wrap(<DashboardView />);
    expect(await screen.findByText('Allez plus loin avec les analyses avancées')).toBeInTheDocument();
    expect((await screen.findAllByText('Taux d’occupation')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('ADR').length).toBeGreaterThan(0);
    expect(screen.getAllByText('RevPAR').length).toBeGreaterThan(0);
    expect(screen.queryByText('Rapports et analyses')).toBeNull();
  });

  it('refetches when a domain event of the day arrives (Socket.io -> TanStack Query)', async () => {
    const calls = mockApi({ 'GET /analytics/dashboard': () => json(200, DASH) });
    wrap(<DashboardView />);
    await screen.findByText('Arrivées');
    const count = () => calls.filter((c) => c.path === '/analytics/dashboard').length;
    expect(count()).toBe(1);
    const envelope = [...(socketMock.handlers.get('event') ?? [])];
    expect(envelope.length).toBeGreaterThan(0);
    envelope.forEach((h) => h({ type: 'reservation.created', payload: { propertyId: 'p1' } }));
    await waitFor(() => expect(count()).toBe(2));
    // An unrelated event does not refetch.
    envelope.forEach((h) => h({ type: 'restaurant.kitchen_ticket', payload: {} }));
    await new Promise((r) => setTimeout(r, 30));
    expect(count()).toBe(2);
  });

  it('has an empty state and an error state with retry', async () => {
    mockApi({ 'GET /analytics/dashboard': () => json(200, { empty: true, properties: [], currency: 'XOF', timezone: null }) });
    wrap(<DashboardView />);
    expect(await screen.findByText('Aucune donnée pour le moment.')).toBeInTheDocument();
    vi.unstubAllGlobals();
    mockApi({ 'GET /analytics/dashboard': () => json(500, { title: 'boom', code: 'INTERNAL_ERROR' }) });
    wrap(<DashboardView />);
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });

  it('is available in English', async () => {
    await i18n.changeLanguage('en');
    mockApi({ 'GET /analytics/dashboard': () => json(200, DASH) });
    wrap(<DashboardView />);
    expect(await screen.findByText('Arrivals')).toBeInTheDocument();
    expect(screen.getAllByText('vs N-1').length).toBeGreaterThan(0);
    expect(within(screen.getByLabelText('Month to date')).getByText('42.3%')).toBeInTheDocument();
  });
});

describe('reports page (OP-101 to OP-104)', () => {
  const routes = {
    'GET /analytics/reports': () => json(200, CATALOGUE),
    'GET /analytics/reports/kpi': () => json(200, KPI_REPORT),
    'GET /analytics/departments': () => json(200, DEPTS),
    'GET /analytics/forecast': () => json(200, FORECAST),
    'GET /analytics/schedules': () => json(200, []),
    'GET /analytics/deliveries': () => json(200, []),
  };

  it('lists the catalogue with locked reports, previews one and keeps the filters', async () => {
    const calls = mockApi(routes);
    wrap(<ReportsPage />);
    expect(await screen.findByText('Indicateurs d’hébergement (TO, ADR, RevPAR)', { selector: 'strong, span' })).toBeInTheDocument();
    // The report shown on screen: integer basis points rendered as a percentage.
    expect(await screen.findByText('05/11/2026')).toBeInTheDocument();
    expect(screen.queryByText('2026-11-05')).toBeNull();
    expect(screen.getAllByText('40,00 %').length).toBeGreaterThan(0);
    expect(screen.getByText('Jours clôturés uniquement')).toBeInTheDocument();
    // Locked entries say why.
    const locked = screen.getAllByRole('button', { hidden: false }).filter((b) => b.getAttribute('aria-disabled') === 'true');
    expect(locked.length).toBe(2);
    expect(screen.getByText('Droits')).toBeInTheDocument();
    expect(screen.getByText('Offre')).toBeInTheDocument();
    const report = calls.find((c) => c.path === '/analytics/reports/kpi')!;
    expect(report.query).toContain('propertyId=p1');
    expect(report.query).toMatch(/from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/);
  });

  it('opens the export dialog with PDF, Excel and CSV and downloads through the API', async () => {
    mockApi({ ...routes, 'GET /analytics/reports/kpi/export': () => new Response('x', { status: 200 }) });
    const create = vi.fn(() => 'blob:x');
    const original = URL.createObjectURL;
    URL.createObjectURL = create as unknown as typeof URL.createObjectURL;
    wrap(<ReportsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Exporter/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('PDF')).toBeInTheDocument();
    expect(within(dialog).getByText('Excel')).toBeInTheDocument();
    expect(within(dialog).getByText('CSV')).toBeInTheDocument();
    await user.click(within(dialog).getByText('CSV'));
    await user.click(within(dialog).getByRole('button', { name: /Télécharger/ }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    const calls = (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0]);
    expect(calls.some((u) => u.includes('/analytics/reports/kpi/export') && u.includes('format=csv'))).toBe(true);
    URL.createObjectURL = original;
  });

  it('shows the department KPI blocks the plan returns, and nothing else', async () => {
    mockApi(routes);
    wrap(<ReportsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Départements' }));
    expect((await screen.findAllByText('Couverts')).length).toBeGreaterThan(0);
    expect(screen.queryByText('1,802')).toBeNull();
    expect(screen.getByText(/^1\s802$/)).toBeInTheDocument();
    expect(screen.getByText('Ticket moyen')).toBeInTheDocument();
    expect(screen.getByText('Kodjo Mensah')).toBeInTheDocument();
    expect(screen.getByText('2 h 05')).toBeInTheDocument(); // mean resolution time
    expect(screen.queryByText('Occupation des praticiens')).toBeNull(); // no spa in this plan
    expect(screen.queryByText('Valeur du stock')).toBeNull();
  });

  it('shows the forecast with bookings and projection apart, and the pending reservations separately', async () => {
    mockApi(routes);
    wrap(<ReportsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Prévisions' }));
    expect(await screen.findByText('Sur réservations')).toBeInTheDocument();
    expect(screen.getAllByText('Projection').length).toBeGreaterThan(0);
    expect(screen.getByText('En attente de confirmation (non comptées)')).toBeInTheDocument();
    expect(screen.getByText(/6 chambres-nuits pour 180\s?000 XOF/)).toBeInTheDocument();
    await user.click(screen.getByText('60 jours'));
    expect(await screen.findByText('Du 12 nov. 2026 au 10 janv. 2027')).toBeInTheDocument();
    expect(screen.getByText(/90 % des nuits comportent une projection/)).toBeInTheDocument();
    expect(screen.getAllByText('12/11/2026').length).toBeGreaterThan(0);
  });

  it('hides the advanced tabs without the feature and the staff tab without analytics.staff', async () => {
    signIn({ features: ['lodging.core'], permissions: ['analytics.read'] });
    mockApi(routes);
    const std = wrap(<ReportsPage />);
    expect(await screen.findByText('Allez plus loin avec les analyses avancées')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Départements' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Prévisions' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Personnel' })).toBeNull();
    std.unmount();
    signIn({ features: ['analytics.advanced'], permissions: ['analytics.read', 'analytics.advanced'] });
    wrap(<ReportsPage />);
    expect(await screen.findByRole('tab', { name: 'Prévisions' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Personnel' })).toBeNull();
  });

  it('Medium plan: no scheduling, the tab explains the plan; Premium lists the plans and the history', async () => {
    signIn({ features: ['analytics.advanced'], permissions: ['analytics.*', 'reports.*'] });
    mockApi(routes);
    const medium = wrap(<ReportsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Envois planifiés' }));
    expect(await screen.findByText('Non inclus dans votre offre')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Nouvel envoi/ })).toBeNull();
    medium.unmount();

    signIn({ features: ['analytics.advanced', 'reports.scheduled'], permissions: ['*'] });
    mockApi({
      ...routes,
      'GET /analytics/schedules': () =>
        json(200, [
          {
            id: 's1',
            name: 'Indicateurs hebdomadaires',
            reportKey: 'kpi',
            propertyId: 'p1',
            frequency: 'WEEKLY',
            weekday: 1,
            monthDay: null,
            sendTime: '07:00',
            timezone: 'Africa/Lome',
            formats: ['pdf', 'xlsx'],
            locale: 'fr',
            recipientUserIds: ['u1'],
            isActive: true,
            nextRunAt: '2026-11-16T07:00:00.000Z',
            lastRunAt: null,
          },
        ]),
      'GET /analytics/deliveries': () =>
        json(200, [
          {
            id: 'd1',
            scheduleId: 's1',
            scheduleName: 'Indicateurs hebdomadaires',
            reportKey: 'kpi',
            periodFrom: '2026-11-02',
            periodTo: '2026-11-08',
            status: 'SENT',
            formats: ['pdf'],
            recipients: [{ userId: 'u1', email: 'owner@demo.test' }],
            fileIds: [],
            error: null,
            sentAt: '2026-11-09T07:00:00.000Z',
            createdAt: '2026-11-09T07:00:00.000Z',
          },
        ]),
    });
    wrap(<ReportsPage />);
    await userEvent.setup().click(await screen.findByRole('tab', { name: 'Envois planifiés' }));
    expect(await screen.findByText('Chaque lundi à 07:00')).toBeInTheDocument();
    expect(screen.getByText('owner@demo.test')).toBeInTheDocument();
    expect(screen.getByText('Envoyé')).toBeInTheDocument();
    expect(screen.getByText('2 nov. 2026 → 8 nov. 2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Nouvel envoi/ })).toBeInTheDocument();
  });
});
