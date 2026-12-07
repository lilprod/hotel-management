import { apiClient } from '../auth/session';
import { get, patch, post, qs } from '../reservations/api';

export { qs };

/** Accounting API (`/api/v1/t/accounting`, L22a), mirroring the server responses. */
export const cget = <T>(path: string) => get<T>(`/accounting${path}`);
export const cpost = <T>(path: string, body?: unknown) => post<T>(`/accounting${path}`, body);
export const cpatch = <T>(path: string, body?: unknown) => patch<T>(`/accounting${path}`, body);
export const cput = <T>(path: string, body?: unknown) => apiClient.put<T>(`/accounting${path}`, body);
export const cdel = <T>(path: string, body?: unknown) => apiClient.request<T>('DELETE', `/accounting${path}`, body);

export const cKeys = {
  all: ['accounting'] as const,
  accounts: ['accounting', 'accounts'] as const,
  mappings: ['accounting', 'mappings'] as const,
  entries: ['accounting', 'entries'] as const,
  exports: ['accounting', 'exports'] as const,
  closings: ['accounting', 'closings'] as const,
  taxes: ['accounting', 'taxes'] as const,
};

export const EXPORT_FEATURE = 'accounting_export';
export const PROFILES = ['GENERIC', 'SAGE100', 'ODOO'] as const;
export type Profile = (typeof PROFILES)[number];
export type MappingKind = 'DEPARTMENT' | 'PAYMENT_METHOD' | 'TAX' | 'COMPANY' | 'SUPPLIER' | 'OTHER';

export interface Account {
  id: string;
  code: string;
  name: string;
  accountClass: string | null;
  journalCode: string | null;
  toConfirm: boolean;
  description: string | null;
  isActive: boolean;
  mappings: number;
}

export interface MappingRow {
  kind: MappingKind;
  key: string;
  label: string;
  mapping: {
    id: string;
    level: 'TENANT' | 'PROPERTY';
    accountId: string;
    code: string;
    name: string;
    auxiliary: string | null;
  } | null;
  blocking: boolean;
}

export interface Missing {
  kind: MappingKind;
  key: string;
  label: string;
}

export interface EntryLine {
  account: string;
  aux: string;
  label: string;
  debit: number;
  credit: number;
  analytic: string;
}
export interface Entry {
  journal: string;
  date: string;
  piece: string;
  label: string;
  reference: string;
  sourceType: string;
  lines: EntryLine[];
}
export interface BalanceRow {
  account: string;
  name: string | null;
  toConfirm: boolean;
  aux: string;
  debit: number;
  credit: number;
  balance: number;
}
export interface EntriesResponse {
  propertyId: string;
  month: string;
  from: string;
  to: string;
  currency: string;
  status: 'OPEN' | 'CLOSED';
  source: 'LIVE' | 'FROZEN';
  intact: boolean | null;
  recognition: 'AUDIT' | 'INVOICE';
  journalCodes: { sales: string; purchases: string; misc: string };
  propertyCode: string;
  journals: { code: string; entries: number; debit: number; credit: number }[];
  entryCount: number;
  totals: { debit: number; credit: number };
  balanced: boolean;
  unbalanced: string[];
  missing: Missing[];
  balance: BalanceRow[];
  entries: Entry[];
  filteredCount: number;
}

export interface ExportRow {
  id: string;
  propertyId: string;
  from: string;
  to: string;
  month: string;
  format: 'CSV' | 'XLSX';
  profile: Profile;
  journals: string[];
  currency: string;
  entryCount: number;
  lineCount: number;
  totalDebit: number;
  totalCredit: number;
  fileHash: string | null;
  fileName: string | null;
  stored: boolean;
  frozen: boolean;
  status: string;
  createdAt: string;
  createdBy: string | null;
  author: string | null;
  url?: string;
}
export interface ExportPreview {
  export: ExportRow;
  columns: string[];
  header: boolean;
  separator: string;
  encoding: string;
  rows: string[][];
  rowCount: number;
  hash: string;
  matches: boolean;
}

export interface Closing {
  id: string;
  month: string;
  action: 'CLOSE' | 'REOPEN';
  revision: number;
  reason: string | null;
  entryCount: number;
  totalDebit: number;
  totalCredit: number;
  entriesHash: string | null;
  at: string;
  by: string | null;
  author: string | null;
}
export interface ClosingMonth {
  month: string;
  from: string;
  to: string;
  status: 'OPEN' | 'CLOSED' | 'REOPENED';
  ended: boolean;
  latest: Closing | null;
  history: Closing[];
}
export interface ClosingsResponse {
  propertyId: string;
  businessDate: string;
  items: ClosingMonth[];
}
export interface Check {
  key: 'PERIOD_ENDED' | 'DAYS_AUDITED' | 'CASH_SESSIONS' | 'MAPPINGS' | 'BALANCED' | 'PREVIOUS_CLOSED' | 'NOT_CLOSED';
  ok: boolean;
  items: unknown[];
}
export interface CheckResponse {
  month: string;
  ok: boolean;
  checks: Check[];
  entryCount: number;
  totals: { debit: number; credit: number };
}

export interface TaxStatement {
  month: string;
  report: {
    summary: { label: string; value: number }[];
    sections: { columns: { label: string; type: string }[]; rows: (string | number)[][] }[];
    notes: string[];
  };
  ledger: { account: string; amount: number }[];
}

/** Month before the one of `day` (YYYY-MM). */
export function previousMonth(day: string): string {
  const [y, m] = day.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** « novembre 2026 ». */
export function monthText(month: string, lang: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const s = new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, 1)),
  );
  return s.charAt(0).toUpperCase() + s.slice(1);
}
