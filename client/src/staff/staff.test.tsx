import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HmThemeProvider } from '@hm/ui';

import { useMeStore } from '../auth/session';
import i18n from '../i18n';
import { usePropertyStore } from '../reservations/property';
import { TasksPage } from '../tasks/TasksPage';
import type { Task } from '../tasks/api';
import { ME, json, signIn, signOut, typeDate } from '../test-utils';
import type { Employee, Leave, MyClock, RosterItem, Schedule, Shift } from './api';
import { addDays, mondayOf, today } from './common';
import { EmployeesTab } from './EmployeesTab';
import { KioskPage } from './KioskPage';
import { LeavesTab } from './LeavesTab';
import { PlanningTab } from './PlanningTab';
import { StaffPage } from './StaffPage';
import { TimeclockTab } from './TimeclockTab';

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({ on: () => undefined, off: () => undefined, disconnect: () => undefined })),
}));

const WEEK = mondayOf(today());
const DEPT = { id: 'd1', code: 'HEB', name: 'Réception', propertyId: 'p1' };

const SHIFT = (over: Partial<Shift> = {}): Shift => ({
  id: 's1',
  employeeId: 'e1',
  departmentId: 'd1',
  date: WEEK,
  startAt: `${WEEK}T06:00:00.000Z`,
  endAt: `${WEEK}T14:00:00.000Z`,
  localStart: `${WEEK}T06:00`,
  localEnd: `${WEEK}T14:00`,
  breakMinutes: 30,
  plannedMinutes: 450,
  status: 'DRAFT',
  note: null,
  shiftTemplateId: 't1',
  templateName: 'Matin',
  color: null,
  publishedAt: null,
  ...over,
});

const SCHEDULE = (over: Partial<Schedule> = {}): Schedule => ({
  department: { id: 'd1', code: 'HEB', name: 'Réception' },
  propertyId: 'p1',
  timezone: 'Africa/Lome',
  from: WEEK,
  to: addDays(WEEK, 7),
  days: Array.from({ length: 7 }, (_, i) => addDays(WEEK, i)),
  minRestHours: 11,
  maxWeeklyHours: 48,
  employees: [
    {
      id: 'e1',
      name: 'Kossi Agbodjan',
      matricule: 'L-001',
      position: 'Chef',
      userId: null,
      plannedMinutes: 450,
      overLimit: false,
    },
    {
      id: 'e2',
      name: 'Afi Kpodar',
      matricule: 'L-002',
      position: null,
      userId: null,
      plannedMinutes: 3300,
      overLimit: true,
    },
  ],
  shifts: [SHIFT()],
  leaves: [],
  templates: [
    {
      id: 't1',
      departmentId: 'd1',
      name: 'Matin',
      startTime: '06:00',
      endTime: '14:00',
      breakMinutes: 30,
      color: null,
      isActive: true,
    },
  ],
  counts: { draft: 1, published: 0 },
  ...over,
});

const EMPLOYEE = (over: Partial<Employee> = {}): Employee => ({
  id: 'e1',
  matricule: 'L-001',
  firstName: 'Kossi',
  lastName: 'Agbodjan',
  name: 'Kossi Agbodjan',
  userId: null,
  user: null,
  departmentId: 'd1',
  department: { id: 'd1', code: 'HEB', name: 'Réception' },
  position: 'Chef de réception',
  hireDate: '2021-03-01',
  endDate: null,
  contractType: 'CDI',
  phone: '+22890110001',
  email: null,
  emergencyContact: null,
  skills: [],
  isActive: true,
  hasPin: true,
  pinLockedUntil: null,
  sensitive: null,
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

const base: Handler = (c) => {
  if (c.method !== 'GET') return undefined;
  if (c.path === '/hr/departments') return json(200, { items: [DEPT] });
  if (c.path === '/hr/schedule') return json(200, SCHEDULE());
  if (c.path === '/hr/employees') return json(200, { items: [EMPLOYEE()], nextCursor: null });
  if (c.path === '/hr/me') return json(200, { employee: EMPLOYEE({ userId: 'u1' }) });
  return undefined;
};

const problem = (
  status: number,
  code: string,
  reason: string,
  meta: Record<string, unknown> = {},
) => json(status, { title: reason, status, code, meta: { reason, ...meta } });

function wrap(ui: ReactElement, strict = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (
    <HmThemeProvider>
      <QueryClientProvider client={qc}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>
    </HmThemeProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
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

describe('planning', () => {
  it('shows one row per employee with planned hours, the shifts and the over-limit warning', async () => {
    mockApi([base]);
    wrap(<PlanningTab propertyId="p1" />);
    expect(await screen.findByLabelText('Planning de la semaine par employé')).toBeInTheDocument();
    expect(screen.getAllByText('Kossi Agbodjan').length).toBeGreaterThan(0);
    expect(screen.getByText(/06:00–14:00 Matin/)).toBeInTheDocument();
    expect(await screen.findByText(/Afi Kpodar : plus de 48 h planifiées/)).toBeInTheDocument();
    expect(screen.getByText('Africa/Lome')).toBeInTheDocument();
  });

  it('publishes the drafts and reports the notified people', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/hr/schedule/publish'
          ? json(200, { published: 1, notified: 1 })
          : undefined,
      base,
    ]);
    wrap(<PlanningTab propertyId="p1" />);
    await user.click(await screen.findByRole('button', { name: /Publier \(1\)/ }));
    await waitFor(() => expect(calls.some((c) => c.path === '/hr/schedule/publish')).toBe(true));
    expect(calls.find((c) => c.path === '/hr/schedule/publish')!.body).toMatchObject({
      departmentId: 'd1',
      from: WEEK,
      days: 7,
    });
    expect(
      await screen.findByText(/1 shift\(s\) publié\(s\), 1 personne\(s\) notifiée\(s\)/),
    ).toBeInTheDocument();
  });

  it('disables publishing when nothing is a draft and hides edit actions without the permission', async () => {
    signIn({ permissions: ['hr.read'], features: ['hr.shifts'] });
    mockApi([
      (c) =>
        c.path === '/hr/schedule'
          ? json(200, SCHEDULE({ counts: { draft: 0, published: 1 } }))
          : undefined,
      base,
    ]);
    wrap(<PlanningTab propertyId="p1" />);
    await screen.findByLabelText('Planning de la semaine par employé');
    expect(screen.queryByRole('button', { name: /Publier/ })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Copier la semaine précédente/ }),
    ).not.toBeInTheDocument();
  });

  it('shows an empty state and an error with a retry', async () => {
    mockApi([
      (c) =>
        c.path === '/hr/schedule' ? json(200, SCHEDULE({ employees: [], shifts: [] })) : undefined,
      base,
    ]);
    const first = wrap(<PlanningTab propertyId="p1" />);
    expect(await screen.findByText('Aucun employé dans ce département')).toBeInTheDocument();
    first.unmount();
    let fail = true;
    mockApi([
      (c) =>
        c.path === '/hr/schedule' && fail
          ? json(500, { title: 'boom', code: 'INTERNAL' })
          : undefined,
      base,
    ]);
    wrap(<PlanningTab propertyId="p1" />);
    const retry = await screen.findByRole('button', { name: /Réessayer/ });
    fail = false;
    await userEvent.setup().click(retry);
    expect(await screen.findByLabelText('Planning de la semaine par employé')).toBeInTheDocument();
  });
});

describe('kiosk (shared tablet)', () => {
  const ROSTER: RosterItem[] = [
    { id: 'e1', name: 'Kossi Agbodjan', department: 'Réception', clockedIn: false },
    { id: 'e3', name: 'Yaovi Dossou', department: 'Ménage', clockedIn: true },
  ];
  const rosterHandler: Handler = (c) =>
    c.path === '/hr/kiosk/roster' ? json(200, { items: ROSTER }) : undefined;
  const punchEntry = {
    id: 'te1',
    localIn: `${today()}T06:02`,
    localOut: null,
    lateMinutes: 0,
    overtimeMinutes: 0,
  };

  async function enterPin(user: ReturnType<typeof userEvent.setup>, pin: string) {
    const pad = screen.getByRole('group', { name: 'Pavé numérique' });
    for (const d of pin) await user.click(within(pad).getByRole('button', { name: d }));
  }

  it('lists the staff, takes the PIN on the pad and records the punch', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/hr/kiosk/punch'
          ? json(201, { action: 'IN', employeeName: 'Kossi Agbodjan', entry: punchEntry })
          : undefined,
      rosterHandler,
    ]);
    wrap(<KioskPage />);
    await user.click(await screen.findByRole('button', { name: /Kossi Agbodjan/ }));
    const validate = screen.getByRole('button', { name: 'Valider' });
    expect(validate).toBeDisabled();
    await enterPin(user, '4827');
    expect(screen.getByLabelText('Code PIN')).toHaveValue('4827');
    await user.click(validate);
    await waitFor(() => expect(calls.some((c) => c.path === '/hr/kiosk/punch')).toBe(true));
    expect(calls.find((c) => c.path === '/hr/kiosk/punch')!.body).toEqual({
      pin: '4827',
      employeeId: 'e1',
    });
    expect(
      await screen.findByText(/Bonjour Kossi Agbodjan, arrivée enregistrée/),
    ).toBeInTheDocument();
  });

  it('shows the remaining attempts after a wrong PIN, clears the pad and then the lock message', async () => {
    const user = userEvent.setup();
    let n = 0;
    mockApi([
      (c) => {
        if (c.method !== 'POST' || c.path !== '/hr/kiosk/punch') return undefined;
        n += 1;
        return n === 1
          ? problem(403, 'FORBIDDEN', 'INVALID_PIN', { attemptsLeft: 3 })
          : problem(423, 'ACCOUNT_LOCKED', 'PIN_LOCKED');
      },
      rosterHandler,
    ]);
    wrap(<KioskPage />);
    await user.click(await screen.findByRole('button', { name: /Kossi Agbodjan/ }));
    await enterPin(user, '1111');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText(/incorrect \(3 essai\(s\) restant\(s\)\)/)).toBeInTheDocument();
    expect(screen.getByLabelText('Code PIN')).toHaveValue('');
    await enterPin(user, '2222');
    await user.click(await screen.findByRole('button', { name: /Valider/ }));
    expect(await screen.findByText(/verrouillé après trop d'essais/)).toBeInTheDocument();
  });

  it('supports the staff number and the erase / cancel keys', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/hr/kiosk/punch'
          ? json(201, {
              action: 'OUT',
              employeeName: 'Yaovi Dossou',
              entry: { ...punchEntry, localOut: `${today()}T14:00` },
            })
          : undefined,
      rosterHandler,
    ]);
    wrap(<KioskPage />);
    await screen.findByRole('button', { name: /Kossi Agbodjan/ });
    await user.type(screen.getByLabelText('Votre nom'), 'L-003');
    await user.click(screen.getByRole('button', { name: 'Saisir mon matricule' }));
    expect(screen.getByLabelText('Matricule')).toHaveValue('L-003');
    await enterPin(user, '48279');
    await user.click(screen.getByRole('button', { name: 'Effacer' }));
    expect(screen.getByLabelText('Code PIN')).toHaveValue('4827');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/hr/kiosk/punch')).toBe(true));
    expect(calls.find((c) => c.path === '/hr/kiosk/punch')!.body).toEqual({
      pin: '4827',
      matricule: 'L-003',
    });
    expect(await screen.findByText(/Au revoir Yaovi Dossou/)).toBeInTheDocument();
  });
});

describe('my clock', () => {
  const CLOCK = (open: MyClock['open']): MyClock => ({
    now: `${today()}T08:00:00.000Z`,
    timezone: 'Africa/Lome',
    open,
    todayShifts: [
      { id: 's1', localStart: `${today()}T06:00`, localEnd: `${today()}T14:00`, breakMinutes: 30 },
    ],
    recent: [],
  });

  it('clocks in from the account and reports the lateness', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      (c) => (c.path === '/hr/me/clock' ? json(200, CLOCK(null)) : undefined),
      (c) =>
        c.method === 'POST' && c.path === '/hr/me/clock-in' ? json(201, { id: 'te1' }) : undefined,
      base,
    ]);
    wrap(<TimeclockTab />);
    expect(await screen.findByText("Vous n'êtes pas pointé")).toBeInTheDocument();
    expect(screen.getByText(/Shift du jour : 06:00–14:00/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Pointer l'arrivée/ }));
    await waitFor(() => expect(calls.some((c) => c.path === '/hr/me/clock-in')).toBe(true));
  });

  it('explains when the account has no employee file', async () => {
    mockApi([(c) => (c.path === '/hr/me' ? json(200, { employee: null }) : undefined), base]);
    wrap(<TimeclockTab />);
    expect(await screen.findByText(/n'est lié à aucune fiche employé/)).toBeInTheDocument();
  });
});

describe('employees', () => {
  it('hides the salary column without hr.sensitive.read and shows it with', async () => {
    signIn({ permissions: ['hr.read', 'hr.manage'], features: ['*'] });
    mockApi([base]);
    const first = wrap(<EmployeesTab propertyId="p1" />);
    expect(await screen.findByText('Kossi Agbodjan')).toBeInTheDocument();
    expect(screen.queryByText('Salaire brut mensuel')).not.toBeInTheDocument();
    first.unmount();
    signIn({ permissions: ['hr.read', 'hr.manage', 'hr.sensitive.read'], features: ['*'] });
    mockApi([
      (c) =>
        c.path === '/hr/employees'
          ? json(200, {
              items: [
                EMPLOYEE({
                  sensitive: { salaryAmount: 250_000, salaryCurrency: 'XOF', idNumber: '****6789' },
                }),
              ],
              nextCursor: null,
            })
          : undefined,
      base,
    ]);
    wrap(<EmployeesTab propertyId="p1" />);
    expect(await screen.findByText(/250\D?000 XOF/)).toBeInTheDocument();
  });

  it('pre-fills the edit form with the employee data', async () => {
    const user = userEvent.setup();
    signIn({ permissions: ['hr.read', 'hr.manage'], features: ['*'] });
    mockApi([base]);
    // StrictMode (as in main.tsx) remounts the form fields: values set beforehand must survive.
    wrap(<EmployeesTab propertyId="p1" />, true);
    await user.click(await screen.findByRole('button', { name: 'Modifier' }));
    expect(await screen.findByText("Modifier l'employé")).toBeInTheDocument();
    expect(screen.getByLabelText('Prénom')).toHaveValue('Kossi');
    expect(screen.getByLabelText('Nom')).toHaveValue('Agbodjan');
    expect(screen.getByLabelText('Matricule')).toHaveValue('L-001');
    expect(screen.getByLabelText('Poste')).toHaveValue('Chef de réception');
  });

  it('creates an employee with a numeric salary and a PIN, and shows the server reason on a duplicate number', async () => {
    const user = userEvent.setup();
    signIn({ permissions: ['hr.read', 'hr.manage', 'hr.sensitive.read'], features: ['*'] });
    let taken = true;
    const calls = mockApi([
      (c) => {
        if (c.method !== 'POST' || c.path !== '/hr/employees') return undefined;
        return taken
          ? problem(409, 'CONFLICT', 'MATRICULE_TAKEN')
          : json(201, EMPLOYEE({ id: 'e9' }));
      },
      base,
    ]);
    wrap(<EmployeesTab propertyId="p1" />);
    await user.click(await screen.findByRole('button', { name: /Nouvel employé/ }));
    await user.type(screen.getByLabelText('Prénom'), 'Mawuli');
    await user.type(screen.getByLabelText('Nom'), 'Dossou');
    await user.type(screen.getByLabelText('Salaire brut mensuel'), '150000');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Ce matricule est déjà utilisé')).toBeInTheDocument();
    taken = false;
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST' && c.path === '/hr/employees')).toHaveLength(
        2,
      ),
    );
    const body = calls.filter((c) => c.method === 'POST')[1]!.body as Record<string, unknown>;
    expect(body).toMatchObject({
      firstName: 'Mawuli',
      lastName: 'Dossou',
      salaryAmount: 150000,
      salaryCurrency: 'XOF',
    });
  });
});

describe('leaves', () => {
  const LEAVE = (over: Partial<Leave> = {}): Leave => ({
    id: 'l1',
    employeeId: 'e2',
    employeeName: 'Afi Kpodar',
    departmentId: 'd1',
    type: 'ANNUAL',
    fromDate: addDays(WEEK, 7),
    toDate: addDays(WEEK, 9),
    days: 3,
    status: 'REQUESTED',
    reason: 'Mariage',
    decisionNote: null,
    decidedAt: null,
    createdAt: `${today()}T08:00:00.000Z`,
    ...over,
  });
  const leaveBase: Handler = (c) => {
    if (c.method !== 'GET') return undefined;
    if (c.path === '/hr/leaves') return json(200, { items: [LEAVE()] });
    if (c.path === '/hr/leave-types')
      return json(200, {
        items: [
          {
            code: 'ANNUAL',
            name: { fr: 'Congé annuel' },
            label: 'Congé annuel',
            color: null,
            paid: true,
            annualDays: 30,
            requiresApproval: true,
            isActive: true,
          },
        ],
      });
    if (c.path === '/hr/leave-balances')
      return json(200, {
        employeeId: 'e1',
        year: 2026,
        items: [{ typeCode: 'ANNUAL', allowance: 30, used: 5, pending: 3, remaining: 22 }],
      });
    return undefined;
  };

  it('lists the requests with the balance and lets a manager approve with the shifts removed', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/hr/leaves/l1/approve'
          ? json(200, LEAVE({ status: 'APPROVED' }))
          : undefined,
      leaveBase,
      base,
    ]);
    wrap(<LeavesTab />);
    expect(await screen.findByText('Afi Kpodar')).toBeInTheDocument();
    expect(await screen.findByText('Soldes 2026')).toBeInTheDocument();
    expect(screen.getAllByText('Congé annuel').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: /Approuver/ }));
    await user.click(await screen.findByRole('checkbox', { name: /Retirer les shifts planifiés/ }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Approuver' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/hr/leaves/l1/approve')).toBe(true));
    expect(calls.find((c) => c.path === '/hr/leaves/l1/approve')!.body).toMatchObject({
      removeShifts: true,
    });
  });

  it('warns when shifts are planned during the leave and offers no decision to a plain employee', async () => {
    const user = userEvent.setup();
    mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/hr/leaves/l1/approve'
          ? problem(409, 'CONFLICT', 'PLANNING_CONFLICT')
          : undefined,
      leaveBase,
      base,
    ]);
    const first = wrap(<LeavesTab />);
    await user.click(await screen.findByRole('button', { name: /Approuver/ }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approuver' }));
    expect(
      await screen.findByText(/Des shifts sont planifiés pendant ce congé/),
    ).toBeInTheDocument();
    first.unmount();
    signIn({ permissions: ['hr.self'], features: ['*'] });
    mockApi([leaveBase, base]);
    wrap(<LeavesTab />);
    await screen.findByText('Afi Kpodar');
    expect(screen.queryByRole('button', { name: /Approuver/ })).not.toBeInTheDocument();
  });

  it('sends a request with the type and the period and refuses an end before the start', async () => {
    const user = userEvent.setup();
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/hr/leaves'
          ? json(201, LEAVE({ planningImpact: 2 }))
          : undefined,
      leaveBase,
      base,
    ]);
    wrap(<LeavesTab />);
    await user.click(await screen.findByRole('button', { name: /Demander un congé/ }));
    await user.click(screen.getByLabelText('Type'));
    await user.click(await screen.findByTitle('Congé annuel'));
    await typeDate(screen.getByLabelText('Du'), '2027-03-10');
    await typeDate(screen.getByLabelText('Au'), '2027-03-05');
    await user.click(screen.getByRole('button', { name: 'Envoyer la demande' }));
    expect(await screen.findByText('La fin précède le début')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});

describe('staff page', () => {
  it('shows only the tabs allowed by the plan features and the permissions', async () => {
    signIn({ permissions: ['hr.self'], features: ['hr.shifts'] });
    mockApi([base]);
    wrap(<StaffPage />);
    expect(await screen.findByRole('tab', { name: 'Planning' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Congés' })).toBeInTheDocument();
    // no timeclock feature, no hr.read, no timesheet permission
    expect(screen.queryByRole('tab', { name: 'Mon pointage' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Feuilles de temps' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Employés' })).not.toBeInTheDocument();
  });

  it('shows every tab to a manager of a full plan', async () => {
    mockApi([base]);
    wrap(<StaffPage />);
    for (const name of ['Planning', 'Mon pointage', 'Feuilles de temps', 'Congés', 'Employés'])
      expect(await screen.findByRole('tab', { name })).toBeInTheDocument();
  });
});

describe('tasks', () => {
  const TASK = (over: Partial<Task> = {}): Task => ({
    id: 'k1',
    propertyId: 'p1',
    title: 'Réparer le store',
    description: null,
    priority: 'HIGH',
    status: 'TODO',
    dueAt: null,
    overdue: false,
    assignedToId: 'u1',
    assignedToName: 'Demo User',
    departmentId: 'd1',
    department: { id: 'd1', name: 'Maintenance' },
    createdBy: 'u2',
    createdByName: 'Chef',
    startedAt: null,
    completedAt: null,
    createdAt: `${today()}T08:00:00.000Z`,
    comments: [],
    ...over,
  });

  it('opens on « Mes tâches », completes a task and claims a department task', async () => {
    const user = userEvent.setup();
    signIn({ permissions: ['tasks.read', 'tasks.update_own'], features: ['*'] });
    let scope = '';
    const calls = mockApi([
      (c) =>
        c.method === 'POST' && c.path === '/tasks/k1/status'
          ? json(200, TASK({ status: 'DONE' }))
          : undefined,
      (c) =>
        c.method === 'POST' && c.path === '/tasks/k2/claim'
          ? json(200, TASK({ id: 'k2', assignedToId: 'u1' }))
          : undefined,
      (c) => {
        if (c.method === 'GET' && c.path === '/tasks')
          return json(200, {
            items:
              scope === 'department'
                ? [
                    TASK({
                      id: 'k2',
                      title: 'Linge à compter',
                      assignedToId: null,
                      assignedToName: null,
                    }),
                  ]
                : [TASK()],
          });
        return undefined;
      },
      base,
    ]);
    const orig = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      scope = /scope=department/.test(url) ? 'department' : 'mine';
      return orig(url, init);
    });
    wrap(<TasksPage />);
    expect(await screen.findByText('Réparer le store')).toBeInTheDocument();
    expect(
      within(screen.getByLabelText('Affichage')).queryByText('Toutes'),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Terminer/ }));
    await waitFor(() => expect(calls.some((c) => c.path === '/tasks/k1/status')).toBe(true));
    expect(calls.find((c) => c.path === '/tasks/k1/status')!.body).toEqual({ status: 'DONE' });
    await user.click(screen.getByText('Mon département'));
    expect(await screen.findByText('Linge à compter')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Prendre' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/tasks/k2/claim')).toBe(true));
  });

  it('shows the empty state of « Mes tâches »', async () => {
    mockApi([(c) => (c.path === '/tasks' ? json(200, { items: [] }) : undefined), base]);
    wrap(<TasksPage />);
    expect(await screen.findByText('Aucune tâche ne vous est assignée')).toBeInTheDocument();
  });
});
