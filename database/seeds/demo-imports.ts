import type { AdminClient, Prisma } from '../src/index.js';
import { seedId, seedToday, silentLog, type Logger } from './common.js';
import { LOME_SLUG } from './demo-lome.js';

/**
 * Import demo (L21) for Hôtel 2 Février: the history of the import assistant with
 * - a completed guests import (every row handled), and
 * - a partially failed guests import (some rows refused, with the located-errors report).
 * Fictitious Togolese guests, no real data. The rows are written while the job is still RUNNING and
 * the job is then closed (a finished import is frozen by the database guards). The run report keeps
 * the located errors without any cell value, like the real engine. Deterministic (ids from keys,
 * dates relative to the seed date) and idempotent: an existing job is never touched again.
 */

const HEADERS = ['Nom', 'Prénom', 'Téléphone', 'E-mail', 'Ville', 'Date de naissance'];
const MAPPING = {
  lastName: 'Nom',
  firstName: 'Prénom',
  phone: 'Téléphone',
  email: 'E-mail',
  city: 'Ville',
  birthDate: 'Date de naissance',
};
const OPTIONS = { duplicates: 'SKIP', existing: 'UPDATE', batchSize: 100 };

type Outcome = 'CREATED' | 'UPDATED' | 'SKIPPED' | 'INVALID' | 'FAILED';
interface RowSpec {
  cells: string[];
  outcome: Outcome;
  issue?: { field: string | null; code: string; params?: Record<string, string | number> };
}

const ok = (cells: string[], outcome: Outcome = 'CREATED'): RowSpec => ({ cells, outcome });

const COMPLETED_ROWS: RowSpec[] = [
  ok(['Agbodjan', 'Kofi', '90 12 34 01', 'kofi.agbodjan@exemple.invalid', 'Lomé', '14/03/1985']),
  ok(['Mensah', 'Ama', '91 23 45 02', 'ama.mensah@exemple.invalid', 'Kpalimé', '02/11/1990']),
  ok(['Tchalla', 'Essi', '92 34 56 03', '', 'Atakpamé', '']),
  ok(['Kpodar', 'Yao', '93 45 67 04', 'yao.kpodar@exemple.invalid', 'Lomé', '21/07/1978']),
  ok(['Amégah', 'Afi', '90 56 78 05', '', 'Aného', '30/01/1992']),
  ok(['Dossou', 'Komla', '91 67 89 06', 'komla.dossou@exemple.invalid', 'Tsévié', '']),
  ok(['Lawson', 'Edem', '92 78 90 07', 'edem.lawson@exemple.invalid', 'Lomé', '09/09/1983']),
  ok(['Atsou', 'Délali', '93 89 01 08', '', 'Sokodé', '17/05/1996']),
  ok(['Gnassingbé', 'Mawuli', '90 90 12 09', 'mawuli.g@exemple.invalid', 'Kara', '']),
  ok(['Sossou', 'Akossiwa', '91 01 23 10', '', 'Lomé', '25/12/1988']),
  ok(['Agbodjan', 'Kofi', '90 12 34 01', 'kofi.agbodjan@exemple.invalid', 'Lomé', '14/03/1985'], 'SKIPPED'),
  ok(['Mensah', 'Ama', '91 23 45 02', 'ama.mensah@exemple.invalid', 'Lomé', '02/11/1990'], 'UPDATED'),
];

const PARTIAL_ROWS: RowSpec[] = [
  ok(['Houngbo', 'Séna', '90 11 22 31', 'sena.houngbo@exemple.invalid', 'Lomé', '12/04/1991']),
  ok(['Akakpo', 'Mawuena', '91 22 33 32', '', 'Kpalimé', '03/08/1987']),
  {
    cells: ['Mensah', 'Koffi', '92 33 44 33', 'koffi.mensah', 'Lomé', '10/10/1980'],
    outcome: 'INVALID',
    issue: { field: 'email', code: 'EMAIL_INVALID' },
  },
  ok(['Anani', 'Efua', '93 44 55 34', 'efua.anani@exemple.invalid', 'Aného', '28/02/1994']),
  {
    cells: ['Eklou', 'Dzifa', '90 55 66 35', '', 'Lomé', '31/04/1990'],
    outcome: 'INVALID',
    issue: { field: 'birthDate', code: 'DATE_INVALID' },
  },
  ok(['Zinsou', 'Yawo', '91 66 77 36', 'yawo.zinsou@exemple.invalid', 'Tsévié', '']),
  ok(['Agbodjan', 'Kofi', '90 12 34 01', 'kofi.agbodjan@exemple.invalid', 'Lomé', '14/03/1985'], 'SKIPPED'),
  {
    cells: ['Quashie', 'Kwami', '', '', 'Atakpamé', '05/06/1975'],
    outcome: 'FAILED',
    issue: { field: null, code: 'INVALID_VALUE', params: { message: 'service indisponible' } },
  },
];

interface JobSpec {
  key: string;
  fileName: string;
  daysAgo: number;
  rows: RowSpec[];
}

const JOBS: JobSpec[] = [
  { key: 'completed', fileName: 'clients-historique.csv', daysAgo: 9, rows: COMPLETED_ROWS },
  { key: 'partial', fileName: 'clients-salon-lome.csv', daysAgo: 3, rows: PARTIAL_ROWS },
];

const STATUS: Record<Outcome, 'IMPORTED' | 'SKIPPED' | 'INVALID' | 'FAILED'> = {
  CREATED: 'IMPORTED',
  UPDATED: 'IMPORTED',
  SKIPPED: 'SKIPPED',
  INVALID: 'INVALID',
  FAILED: 'FAILED',
};

function totalsOf(rows: RowSpec[]) {
  const n = (o: Outcome) => rows.filter((r) => r.outcome === o).length;
  return {
    phase: 'LIVE',
    total: rows.length,
    processed: rows.length,
    valid: 0,
    invalid: n('INVALID'),
    created: n('CREATED'),
    updated: n('UPDATED'),
    skipped: n('SKIPPED'),
    failed: n('FAILED'),
    warnings: 0,
    wouldCreate: 0,
    wouldUpdate: 0,
    wouldSkip: 0,
  };
}

export async function seedDemoImports(
  admin: AdminClient,
  options: { log?: Logger } = {},
): Promise<{ jobs: number; rows: number }> {
  const log = options.log ?? silentLog;
  const out = { jobs: 0, rows: 0 };
  const tenantId = seedId(`tenant:${LOME_SLUG}`);
  const propertyId = seedId(`property:${LOME_SLUG}`);
  if (!(await admin.tenant.findUnique({ where: { id: tenantId } }))) return out;
  const owner = await admin.user.findFirst({
    where: { tenantId, email: `owner@${LOME_SLUG}.example.invalid` },
    select: { id: true },
  });
  const base = seedToday();

  for (const spec of JOBS) {
    const jobId = seedId(`import-job:${LOME_SLUG}:${spec.key}`);
    if (await admin.importJob.findUnique({ where: { id: jobId } })) continue;
    const started = new Date(base.getTime() - spec.daysAgo * 86_400_000 + 9 * 3_600_000);
    const finished = new Date(started.getTime() + 42_000);
    const totals = totalsOf(spec.rows);
    const fileHash = seedId(`import-file:${LOME_SLUG}:${spec.key}`).replace(/-/g, '').padEnd(64, '0');

    await admin.importJob.create({
      data: {
        id: jobId,
        tenantId,
        entity: 'guests',
        status: 'RUNNING',
        createdBy: owner?.id ?? null,
        propertyId: null,
        fileName: spec.fileName,
        fileHash,
        source: {
          format: 'csv',
          delimiter: ';',
          encoding: 'utf-8',
          headers: HEADERS,
          sample: spec.rows.slice(0, 5).map((r) => r.cells),
        } as unknown as Prisma.InputJsonValue,
        mapping: MAPPING,
        options: OPTIONS,
        batchSize: 100,
        rowCount: spec.rows.length,
        cursorRow: spec.rows.length,
        startedAt: started,
        createdAt: started,
      },
    });
    await admin.importRow.createMany({
      data: spec.rows.map((r, i) => ({
        id: seedId(`import-row:${jobId}:${i + 2}`),
        tenantId,
        jobId,
        rowNumber: i + 2,
        payload: { c: r.cells } as unknown as Prisma.InputJsonValue,
        status: STATUS[r.outcome],
        result: r.outcome === 'CREATED' || r.outcome === 'UPDATED' || r.outcome === 'SKIPPED' ? r.outcome : null,
        errors: r.issue ? ([r.issue] as unknown as Prisma.InputJsonValue) : undefined,
        mapped: { action: r.outcome === 'UPDATED' ? 'UPDATE' : r.outcome === 'SKIPPED' ? 'SKIP' : 'CREATE', entityId: null, key: null, duplicates: [], values: {} } as unknown as Prisma.InputJsonValue,
      })),
    });
    const report = {
      phase: 'LIVE',
      truncated: false,
      errors: spec.rows
        .map((r, i) => ({ r, row: i + 2 }))
        .filter(({ r }) => r.outcome === 'INVALID' || r.outcome === 'FAILED')
        .map(({ r, row }) => ({
          row,
          status: r.outcome,
          ref: null,
          issues: r.issue ? [{ field: r.issue.field, code: r.issue.code, ...(r.issue.params && r.outcome !== 'FAILED' ? { params: r.issue.params } : {}) }] : [],
        })),
    };
    await admin.importRun.create({
      data: {
        id: seedId(`import-run:${jobId}`),
        tenantId,
        jobId,
        entity: 'guests',
        mode: 'LIVE',
        status: 'COMPLETED',
        propertyId,
        fileName: spec.fileName,
        fileHash,
        mapping: MAPPING,
        options: OPTIONS,
        totals: totals as unknown as Prisma.InputJsonValue,
        report: report as unknown as Prisma.InputJsonValue,
        startedAt: started,
        finishedAt: finished,
        createdAt: finished,
        createdBy: owner?.id ?? null,
      },
    });
    // Closing last: from now on the job and its rows are frozen by the guards.
    await admin.importJob.update({
      where: { id: jobId },
      data: { status: 'COMPLETED', totals: totals as unknown as Prisma.InputJsonValue, completedAt: finished },
    });
    out.jobs += 1;
    out.rows += spec.rows.length;
  }
  log(`imports: ${out.jobs} jobs, ${out.rows} rows`);
  return out;
}
