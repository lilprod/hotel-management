import type { FeatureKey } from './features.js';

/**
 * Dashboards and reports (L16, OP-100 to OP-104). Shared between the server (gating, exports,
 * schedules) and the staff client (report catalogue, filters).
 *
 * Definitions (doc 04, "Analytique"):
 * - TO (occupancy)  = rooms sold / rooms available (out-of-service rooms are not available);
 * - ADR             = room revenue excluding tax / rooms sold;
 * - RevPAR          = room revenue excluding tax / rooms available.
 * Periods add up numerators and denominators; they never average daily ratios.
 */

export const REPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const REPORT_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type ReportFrequency = (typeof REPORT_FREQUENCIES)[number];

/** Departments a report belongs to (filter of the reports page). */
export const REPORT_GROUPS = [
  'lodging',
  'finance',
  'restaurant',
  'spa',
  'activities',
  'maintenance',
  'housekeeping',
  'inventory',
  'planning',
  'staff',
] as const;
export type ReportGroup = (typeof REPORT_GROUPS)[number];

export interface ReportDefinition {
  key: string;
  group: ReportGroup;
  /** Permission needed to read it (`analytics.read` for the base reports). */
  permission: 'analytics.read' | 'analytics.advanced' | 'analytics.staff';
  /** Plan features required (all of them). */
  features: readonly FeatureKey[];
  /** Takes a period (`from` / `to`). Forecasts and snapshots do not. */
  period: boolean;
}

/** Report catalogue: one entry per exportable report. */
export const REPORTS: readonly ReportDefinition[] = [
  { key: 'kpi', group: 'lodging', permission: 'analytics.read', features: [], period: true },
  { key: 'revenue', group: 'finance', permission: 'analytics.read', features: [], period: true },
  { key: 'payments', group: 'finance', permission: 'analytics.read', features: [], period: true },
  { key: 'taxes', group: 'finance', permission: 'analytics.read', features: [], period: true },
  {
    key: 'restaurant',
    group: 'restaurant',
    permission: 'analytics.advanced',
    features: ['analytics.advanced', 'restaurant'],
    period: true,
  },
  {
    key: 'spa',
    group: 'spa',
    permission: 'analytics.advanced',
    features: ['analytics.advanced', 'spa'],
    period: true,
  },
  {
    key: 'activities',
    group: 'activities',
    permission: 'analytics.advanced',
    features: ['analytics.advanced', 'activities'],
    period: true,
  },
  {
    key: 'maintenance',
    group: 'maintenance',
    permission: 'analytics.advanced',
    features: ['analytics.advanced', 'maintenance.preventive'],
    period: true,
  },
  {
    key: 'housekeeping',
    group: 'housekeeping',
    permission: 'analytics.advanced',
    features: ['analytics.advanced', 'housekeeping'],
    period: true,
  },
  {
    key: 'inventory',
    group: 'inventory',
    permission: 'analytics.advanced',
    features: ['analytics.advanced', 'inventory'],
    period: false,
  },
  {
    key: 'forecast',
    group: 'planning',
    permission: 'analytics.advanced',
    features: ['analytics.advanced'],
    period: false,
  },
  {
    key: 'staff',
    group: 'staff',
    permission: 'analytics.staff',
    features: ['analytics.advanced'],
    period: true,
  },
];

export const REPORT_KEYS: readonly string[] = REPORTS.map((r) => r.key);

export function reportDefinition(key: string): ReportDefinition | undefined {
  return REPORTS.find((r) => r.key === key);
}

export const FORECAST_HORIZONS = [30, 60, 90] as const;
