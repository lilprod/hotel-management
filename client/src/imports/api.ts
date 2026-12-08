import { saveBlob } from '@hm/ui';

import { apiClient } from '../auth/session';

/** Import assistant API (`/api/v1/t/imports`): see server/src/modules/imports/routes.ts. */

export type EntityKey =
  'guests' | 'companies' | 'room_types' | 'rooms' | 'rates' | 'reservations' | 'items';

export interface CatalogueField {
  key: string;
  label: string;
  kind: string;
  required: boolean;
  example: string;
}
export interface CatalogueEntity {
  key: EntityKey;
  label: string;
  needsProperty: boolean;
  available: boolean;
  feature: string | null;
  fields: CatalogueField[];
}
export interface Catalogue {
  entities: CatalogueEntity[];
  limits: { maxRows: number; maxFileBytes: number; batchSize: number };
}

export interface Totals {
  phase: 'VALIDATE' | 'DRY_RUN' | 'LIVE';
  total: number;
  processed: number;
  valid: number;
  invalid: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  warnings: number;
  wouldCreate: number;
  wouldUpdate: number;
  wouldSkip: number;
}

export type JobStatus =
  'PENDING' | 'VALIDATING' | 'READY' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export interface RunOptions {
  duplicates: 'SKIP' | 'CREATE';
  existing: 'UPDATE' | 'SKIP';
  batchSize: number;
}

export interface Job {
  id: string;
  entity: EntityKey;
  status: JobStatus;
  propertyId: string | null;
  fileName: string | null;
  format: 'csv' | 'xlsx' | null;
  delimiter: string | null;
  encoding: string | null;
  rowCount: number;
  cursorRow: number;
  batchSize: number;
  mapping: Record<string, string>;
  options: Partial<RunOptions>;
  totals: Totals | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

export interface UploadResult {
  job: Job;
  headers: string[];
  sample: string[][];
  suggestedMapping: Record<string, string>;
  suggestedFrom: { kind: 'model' | 'auto'; name: string | null };
  required: string[];
}

export interface JobDetail {
  job: Job;
  headers: string[];
  sample: string[][];
  required: string[];
}

export interface IssueView {
  field: string | null;
  fieldLabel: string;
  code: string;
  message: string;
}

export interface RowView {
  rowNumber: number;
  status: string;
  result: string | null;
  action: string | null;
  cells: string[];
  errors: IssueView[];
  warnings: IssueView[];
  duplicates: { id: string; label: string; reasons: string[] }[];
  entityId: string | null;
  externalRef: string | null;
}

export interface RowsPage {
  items: RowView[];
  headers: string[];
  nextAfter: number | null;
}

export interface MappingModel {
  id: string;
  entity: EntityKey;
  name: string;
  mapping: Record<string, string>;
}

export interface RunLine {
  id: string;
  jobId: string;
  entity: EntityKey;
  mode: 'LIVE' | 'DRY_RUN';
  status: 'COMPLETED' | 'FAILED';
  fileName: string | null;
  totals: Totals;
  startedAt: string;
  finishedAt: string;
  by: string | null;
}

export interface RunReport {
  run: RunLine & {
    report: {
      phase: string | null;
      error: string | null;
      truncated: boolean;
      errors: { row: number; status: string; ref: string | null; issues: IssueView[] }[];
    };
  };
}

const base = '/imports';
const locale = (l: string) => (l.startsWith('en') ? 'en' : 'fr');

export const importsApi = {
  catalogue: (lang: string) =>
    apiClient.request<Catalogue>('GET', `${base}/catalogue?locale=${locale(lang)}`),
  upload(entity: EntityKey, file: File, propertyId: string | null) {
    const fd = new FormData();
    fd.append('entity', entity);
    if (propertyId) fd.append('propertyId', propertyId);
    fd.append('file', file);
    return apiClient.post<UploadResult>(`${base}/jobs`, fd);
  },
  job: (id: string) => apiClient.request<JobDetail>('GET', `${base}/jobs/${id}`),
  jobs: (limit = 10) =>
    apiClient.request<{ items: Job[]; nextCursor: string | null }>(
      'GET',
      `${base}/jobs?limit=${limit}`,
    ),
  rows: (id: string, status: string, after: number, lang: string, limit = 50) =>
    apiClient.request<RowsPage>(
      'GET',
      `${base}/jobs/${id}/rows?status=${status}&after=${after}&limit=${limit}&locale=${locale(lang)}`,
    ),
  preview: (
    id: string,
    body: { mapping: Record<string, string>; options?: Partial<RunOptions>; saveTemplate?: string },
  ) => apiClient.post<Job>(`${base}/jobs/${id}/preview`, body),
  run: (id: string, dryRun: boolean) => apiClient.post<Job>(`${base}/jobs/${id}/run`, { dryRun }),
  resume: (id: string) => apiClient.post<Job>(`${base}/jobs/${id}/resume`, {}),
  cancel: (id: string) =>
    apiClient.post<Job & { cancelRequested?: boolean }>(`${base}/jobs/${id}/cancel`, {}),
  models: (entity: EntityKey) =>
    apiClient.request<{ items: MappingModel[] }>('GET', `${base}/models?entity=${entity}`),
  runs: (limit = 50, entity?: EntityKey) =>
    apiClient.request<{ items: RunLine[]; nextCursor: string | null }>(
      'GET',
      `${base}/runs?limit=${limit}${entity ? `&entity=${entity}` : ''}`,
    ),
  runReport: (id: string, lang: string) =>
    apiClient.request<RunReport>('GET', `${base}/runs/${id}?locale=${locale(lang)}`),
  async download(path: string) {
    const { blob, filename } = await apiClient.download(`${base}${path}`);
    saveBlob(blob, filename);
  },
  errorsCsv: (id: string, lang: string) =>
    importsApi.download(`/jobs/${id}/errors.csv?locale=${locale(lang)}`),
  template: (entity: EntityKey, format: 'csv' | 'xlsx', lang: string) =>
    importsApi.download(`/templates/${entity}?format=${format}&locale=${locale(lang)}`),
};

export const formatBytes = (n: number) =>
  n >= 1024 * 1024 ? `${Math.round((n / 1024 / 1024) * 10) / 10} Mo` : `${Math.round(n / 1024)} Ko`;
