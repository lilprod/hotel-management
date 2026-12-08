import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HmThemeProvider } from '@hm/ui';

import i18n from '../i18n';
import { json, signIn, signOut } from '../test-utils';

import { ImportPage } from './ImportPage';

const FIELDS = [
  { key: 'lastName', label: 'Nom', kind: 'text', required: true, example: 'Agbodjan' },
  { key: 'firstName', label: 'Prénom', kind: 'text', required: true, example: 'Kofi' },
  { key: 'phone', label: 'Téléphone', kind: 'phone', required: false, example: '90 12 34 56' },
];
const CATALOGUE = {
  entities: [
    { key: 'guests', label: 'Clients', needsProperty: false, available: true, feature: 'lodging.core', fields: FIELDS },
    { key: 'items', label: 'Articles de stock', needsProperty: true, available: false, feature: 'inventory', fields: FIELDS },
    { key: 'rooms', label: 'Chambres', needsProperty: true, available: true, feature: 'lodging.core', fields: FIELDS },
  ],
  limits: { maxRows: 5000, maxFileBytes: 5 * 1024 * 1024, batchSize: 100 },
};
const JOB = {
  id: 'job-1',
  entity: 'guests',
  status: 'PENDING',
  propertyId: null,
  fileName: 'clients.csv',
  format: 'csv',
  delimiter: ';',
  encoding: 'windows-1252',
  rowCount: 3,
  cursorRow: 0,
  batchSize: 100,
  mapping: {},
  options: {},
  totals: null,
  error: null,
  createdAt: '2026-12-07T09:00:00Z',
  startedAt: null,
  completedAt: null,
};
const UPLOAD = {
  job: JOB,
  headers: ['Nom', 'Prenoms', 'Colonne libre'],
  sample: [['Agbodjan', 'Kofi', 'x']],
  suggestedMapping: { lastName: 'Nom', firstName: 'Prenoms' },
  suggestedFrom: { kind: 'auto', name: null },
  required: ['lastName', 'firstName'],
};

const calls: { method: string; url: string; body?: unknown }[] = [];
let runs: unknown[] = [];
let suggested: Record<string, string> = UPLOAD.suggestedMapping;
let ran = false;
let afterRun: 'COMPLETED' | 'RUNNING' | 'CANCELLED' = 'COMPLETED';

beforeEach(async () => {
  await i18n.changeLanguage('fr');
  calls.length = 0;
  runs = [];
  suggested = UPLOAD.suggestedMapping;
  ran = false;
  afterRun = 'COMPLETED';
  signIn({ permissions: ['imports.read', 'imports.run'] });
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const raw = init?.body;
      calls.push({
        method,
        url,
        ...(typeof raw === 'string' ? { body: JSON.parse(raw) } : raw ? { body: 'form' } : {}),
      });
      if (url.includes('/imports/catalogue')) return Promise.resolve(json(200, CATALOGUE));
      if (url.includes('/imports/models')) return Promise.resolve(json(200, { items: [] }));
      if (url.includes('/imports/runs')) return Promise.resolve(json(200, { items: runs, nextCursor: null }));
      if (url.match(/\/imports\/jobs\?/)) return Promise.resolve(json(200, { items: [], nextCursor: null }));
      if (url.endsWith('/imports/jobs') && method === 'POST') return Promise.resolve(json(201, { ...UPLOAD, suggestedMapping: suggested }));
      if (url.endsWith('/run') && method === 'POST') {
        ran = true;
        return Promise.resolve(json(200, { ...JOB, status: 'RUNNING' }));
      }
      if (url.endsWith('/cancel') && method === 'POST') {
        afterRun = 'CANCELLED';
        return Promise.resolve(json(200, { ...JOB, status: 'RUNNING', cancelRequested: true }));
      }
      if (url.includes('/preview'))
        return Promise.resolve(json(200, { ...JOB, status: 'VALIDATING' }));
      if (url.match(/\/imports\/jobs\/job-1\/rows/))
        return Promise.resolve(
          json(200, {
            headers: UPLOAD.headers,
            nextAfter: null,
            items: [
              {
                rowNumber: 3,
                status: 'INVALID',
                result: null,
                action: 'CREATE',
                cells: ['Mensah', 'Ama', ''],
                errors: [{ field: 'birthDate', fieldLabel: 'Date de naissance', code: 'DATE_INVALID', message: 'Date « 31/04/1990 » inexistante au calendrier' }],
                warnings: [],
                duplicates: [],
                entityId: null,
                externalRef: null,
              },
            ],
          }),
        );
      if (url.match(/\/imports\/jobs\/job-1$/))
        return Promise.resolve(
          json(200, {
            job: {
              ...JOB,
              status: ran ? afterRun : 'READY',
              totals: { phase: ran ? 'LIVE' : 'VALIDATE', total: 3, processed: 3, valid: 2, invalid: 1, created: 0, updated: 0, skipped: 0, failed: 0, warnings: 0, wouldCreate: 2, wouldUpdate: 0, wouldSkip: 0 },
            },
            headers: UPLOAD.headers,
            sample: UPLOAD.sample,
            required: UPLOAD.required,
          }),
        );
      if (url.includes('/templates/')) return Promise.resolve(new Response('a;b', { status: 200, headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="modele.csv"' } }));
      return Promise.resolve(json(404, {}));
    }),
  );
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  signOut();
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <HmThemeProvider>
        <ImportPage />
      </HmThemeProvider>
    </QueryClientProvider>,
  );
}

describe('ImportPage', () => {
  it('step 1 lists the importable types, locks those outside the plan and offers the templates', async () => {
    const user = userEvent.setup();
    renderPage();
    const guests = await screen.findByTestId('entity-guests');
    expect(within(guests).getByText('Clients')).toBeInTheDocument();
    const items = screen.getByTestId('entity-items');
    expect(within(items).getByText('Non inclus dans votre forfait')).toBeInTheDocument();
    expect(within(items).getByRole('button', { name: 'Choisir' })).toBeDisabled();
    await user.click(within(guests).getByRole('button', { name: /Modèle CSV/ }));
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes('/imports/templates/guests?format=csv&locale=fr'))).toBe(true),
    );
  });

  it('uploads a file, proposes the column mapping and starts the validation with it', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await screen.findByTestId('entity-guests')).getByRole('button', { name: 'Choisir' }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['Nom;Prenoms\nAgbodjan;Kofi'], 'clients.csv', { type: 'text/csv' }));
    expect(await screen.findByText('Associez les colonnes de votre fichier')).toBeInTheDocument();
    expect(screen.getByText(/Correspondance proposée automatiquement/)).toBeInTheDocument();
    expect(screen.getByText(/séparateur « ; », encodage windows-1252/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Contrôler le fichier' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/imports/jobs/job-1/preview'))).toBe(true));
    const pv = calls.find((c) => c.url.endsWith('/preview'))!;
    expect(pv.body).toMatchObject({ mapping: { lastName: 'Nom', firstName: 'Prenoms' } });
    // The check ends: counters and the located error row are displayed.
    expect(await screen.findByText(/Date « 31\/04\/1990 » inexistante au calendrier/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Importer 2 ligne\(s\) valide\(s\)/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Simuler (sans rien écrire)' })).toBeEnabled();
  });

  it('blocks the validation while a required field has no column', async () => {
    suggested = { lastName: 'Nom' };
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await screen.findByTestId('entity-guests')).getByRole('button', { name: 'Choisir' }));
    await user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['x'], 'c.csv', { type: 'text/csv' }),
    );
    expect(await screen.findByText('Champs obligatoires non associés : Prénom')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Contrôler le fichier' })).toBeDisabled();
  });

  it('history: empty state, then the immutable runs with their result', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('tab', { name: 'Historique' }));
    expect(await screen.findByText('Aucun import pour le moment')).toBeInTheDocument();
  });

  it('history lists the runs', async () => {
    runs = [
      {
        id: 'r1',
        jobId: 'job-1',
        entity: 'guests',
        mode: 'LIVE',
        status: 'COMPLETED',
        fileName: 'clients.csv',
        totals: { created: 42, updated: 1, skipped: 2, invalid: 3, failed: 0 },
        startedAt: '2026-12-07T09:00:00Z',
        finishedAt: '2026-12-07T09:01:00Z',
        by: 'Demo User',
      },
    ];
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('tab', { name: 'Historique' }));
    expect(await screen.findByText('clients.csv')).toBeInTheDocument();
    expect(screen.getByText('Créées : 42 · Mises à jour : 1 · Ignorées : 2 · En erreur : 3')).toBeInTheDocument();
    expect(screen.getByText('Demo User')).toBeInTheDocument();
  });

  it('read-only users only see the history (no wizard)', async () => {
    signIn({ permissions: ['imports.read'] });
    renderPage();
    expect(await screen.findByText(/permission « imports.run » requise/)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: "Assistant d'import" })).not.toBeInTheDocument();
    expect(await screen.findByText('Aucun import pour le moment')).toBeInTheDocument();
  });

  it('after the launch, polls the job until it is finished and shows the report', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await screen.findByTestId('entity-guests')).getByRole('button', { name: 'Choisir' }));
    await user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['x'], 'c.csv', { type: 'text/csv' }),
    );
    await user.click(await screen.findByRole('button', { name: 'Contrôler le fichier' }));
    await user.click(await screen.findByRole('button', { name: /Importer 2 ligne\(s\) valide\(s\)/ }));
    const confirm = await screen.findByRole('dialog');
    await user.click(within(confirm).getByRole('button', { name: /Importer 2 ligne/ }));
    expect(await screen.findByText(/Import terminé/, undefined, { timeout: 6000 })).toBeInTheDocument();
  }, 15000);

  it('a running import can be stopped: the report says it was stopped', async () => {
    afterRun = 'RUNNING';
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await screen.findByTestId('entity-guests')).getByRole('button', { name: 'Choisir' }));
    await user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['x'], 'c.csv', { type: 'text/csv' }),
    );
    await user.click(await screen.findByRole('button', { name: 'Contrôler le fichier' }));
    await user.click(await screen.findByRole('button', { name: /Importer 2 ligne\(s\) valide\(s\)/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Importer 2 ligne/ }));
    await user.click(await screen.findByRole('button', { name: "Arrêter l'import" }, { timeout: 6000 }));
    const pop = await screen.findByRole('tooltip');
    await user.click(within(pop).getByRole('button', { name: "Arrêter l'import" }));
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/jobs/job-1/cancel'))).toBe(true);
    expect(await screen.findByText('Import arrêté à votre demande', undefined, { timeout: 6000 })).toBeInTheDocument();
  }, 20000);

  it('is available in English', async () => {
    await i18n.changeLanguage('en');
    renderPage();
    expect(await screen.findByText('What do you want to import?')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'History' })).toBeInTheDocument();
  });
});
