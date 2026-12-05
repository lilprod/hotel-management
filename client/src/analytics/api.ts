import { useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../auth/session';
import { get, patch, post, qs } from '../reservations/api';
import { useRealtimeEvents } from '../reservations/realtime';

export { qs };

/** Analytics API (`/api/v1/t/analytics`, L16), mirroring the server responses. */
export const aget = <T>(path: string) => get<T>(`/analytics${path}`);
export const apost = <T>(path: string, body?: unknown) => post<T>(`/analytics${path}`, body);
export const apatch = <T>(path: string, body?: unknown) => patch<T>(`/analytics${path}`, body);
export const adel = <T>(path: string) => apiClient.delete<T>(`/analytics${path}`);

export const aKeys = {
  all: ['analytics'] as const,
  dashboard: ['analytics', 'dashboard'] as const,
  departments: ['analytics', 'departments'] as const,
  forecast: ['analytics', 'forecast'] as const,
  staff: ['analytics', 'staff'] as const,
  catalogue: ['analytics', 'catalogue'] as const,
  report: ['analytics', 'report'] as const,
  schedules: ['analytics', 'schedules'] as const,
  deliveries: ['analytics', 'deliveries'] as const,
  recipients: ['analytics', 'recipients'] as const,
};

/** Domain events that move the figures of the day: the dashboard refetches (TanStack Query). */
export const DASHBOARD_EVENTS = [
  'reservation.created',
  'reservation.confirmed',
  'reservation.cancelled',
  'reservation.no_show',
  'reservation.updated',
  'stay.checked_in',
  'stay.checked_out',
  'stay.room_changed',
  'folio.payment_recorded',
  'night_audit.completed',
] as const;

/** Refreshes the analytics queries when a relevant event arrives (debounced by the query client). */
export function useDashboardLive() {
  const client = useQueryClient();
  useRealtimeEvents(DASHBOARD_EVENTS, () => {
    void client.invalidateQueries({ queryKey: aKeys.dashboard });
  });
}

// ───────────────────────────── types ─────────────────────────────

export interface Kpi {
  sold: number;
  available: number;
  roomRevenue: number;
  totalRevenue: number;
  days: number;
  occupancyBp: number;
  adr: number;
  revpar: number;
}
export interface Period {
  from: string;
  to: string;
}
export interface Variations {
  occupancyPointsBp: number;
  adr: number | null;
  revpar: number | null;
  roomRevenue: number | null;
  totalRevenue: number | null;
}
export interface KpiBlock {
  period: Period;
  kpi: Kpi;
  estimated: boolean;
  n1: { period: Period; kpi: Kpi; estimated: boolean; variationBp: Variations };
  previous: { period: Period; kpi: Kpi; variationBp: Variations } | null;
}

export interface Dashboard {
  empty: boolean;
  generatedAt?: string;
  properties: { id: string; name: string }[];
  propertyId?: string | null;
  currency: string;
  timezone: string | null;
  businessDate?: string;
  lastClosedDate?: string | null;
  today?: {
    date: string;
    estimated: boolean;
    occupancy: { sold: number; available: number; bp: number };
    movements: {
      arrivals: { expected: number; done: number };
      departures: { expected: number; done: number };
      inHouse: number;
    };
    revenue: { total: number; byDepartment: Record<string, number> };
  };
  month?: {
    from: string;
    to: string;
    estimated: boolean;
    revenue: { total: number; byDepartment: Record<string, number> };
  };
  kpis?: { day: KpiBlock; mtd: KpiBlock; ytd: KpiBlock };
  series?: {
    daily: {
      date: string;
      estimated: boolean;
      hasData: boolean;
      occupancyBp: number;
      adr: number;
      revpar: number;
      roomRevenue: number;
      totalRevenue: number;
    }[];
    monthly: {
      month: string;
      estimated: boolean;
      occupancyBp: number;
      adr: number;
      revpar: number;
      roomRevenue: number;
      totalRevenue: number;
      n1: { occupancyBp: number; adr: number; revpar: number; totalRevenue: number; hasData: boolean };
    }[];
  };
}

export type DepartmentKey =
  | 'restaurant'
  | 'spa'
  | 'activities'
  | 'maintenance'
  | 'housekeeping'
  | 'inventory';

export interface DepartmentsResponse {
  propertyId: string;
  currency: string;
  from: string;
  to: string;
  available: DepartmentKey[];
  blocks: {
    restaurant?: {
      covers: number;
      orders: number;
      revenue: number;
      averageTicket: number;
      revenuePerCover: number;
      byOutlet: { id: string; name: string; orders: number; covers: number; revenue: number }[];
      byWaiter: { id: string; name: string; orders: number; covers: number; revenue: number }[];
    };
    spa?: {
      appointments: number;
      completed: number;
      cancelled: number;
      noShows: number;
      revenue: number;
      therapistOccupancyPct: number;
      roomOccupancyPct: number;
      byTherapist: { id: string; name: string; appointments: number; revenue: number; occupancyPct: number }[];
      rooms: { id: string; name: string; occupancyPct: number }[];
    };
    activities?: {
      bookings: number;
      participants: number;
      slots: number;
      capacity: number;
      fillRatePct: number;
      revenue: number;
      byActivity: { id: string; name: string; bookings: number; participants: number; revenue: number }[];
    };
    maintenance?: {
      open: number;
      created: number;
      resolved: number;
      avgResolutionMinutes: number | null;
      byPriority: {
        priority: string;
        open: number;
        created: number;
        resolved: number;
        avgResolutionMinutes: number | null;
      }[];
    };
    housekeeping?: {
      roomsCleaned: number;
      agents: number;
      cleanedPerAgent: number;
      avgMinutes: number | null;
      byAgent: { userId: string | null; name: string; cleaned: number; assigned: number; avgMinutes: number | null }[];
    };
    inventory?: {
      stockValue: number;
      stockOuts: number;
      belowMinimum: number;
      stores: { id: string; name: string; items: number; value: number }[];
      alerts: { id: string; sku: string; name: string; qty: number; minQty: number; stockOut: boolean }[];
    };
  };
}

export interface ForecastDay {
  date: string;
  available: number;
  otbRooms: number;
  otbRevenue: number;
  pendingRooms: number;
  pendingRevenue: number;
  projectedRooms: number;
  projectedRevenue: number;
  basis: 'bookings' | 'projection';
  method: 'pickup' | 'rhythm' | 'none';
}
export interface ForecastWindow {
  horizon: number;
  from: string;
  to: string;
  available: number;
  otbRooms: number;
  otbOccupancyBp: number;
  otbRevenue: number;
  pendingRooms: number;
  pendingRevenue: number;
  projectedRooms: number;
  projectedOccupancyBp: number;
  projectedRevenue: number;
  projectionShareBp: number;
}
export interface ForecastResponse {
  empty: boolean;
  currency?: string;
  businessDate?: string;
  horizon?: number;
  method?: Record<string, string>;
  windows: ForecastWindow[];
  days: ForecastDay[];
}

export interface StaffResponse {
  currency: string;
  from: string;
  to: string;
  totals: { employees: number; tasksDone: number; lateCount: number; missedShifts: number };
  rows: {
    employeeId: string;
    name: string;
    department: string | null;
    plannedMinutes: number;
    workedMinutes: number;
    shifts: number;
    missedShifts: number;
    lateCount: number;
    lateMinutes: number;
    overtimeMinutes: number;
    punctualityPct: number;
    tasksAssigned: number;
    tasksDone: number;
    tasksDoneOnTime: number;
    tasksOnTimePct: number;
    tasksOverdueOpen: number;
    avgTaskMinutes: number | null;
  }[];
  waiters: { id: string; name: string; orders: number; covers: number; revenue: number; averageTicket: number }[] | null;
  practitioners: { id: string; name: string; appointments: number; revenue: number }[] | null;
}

export type ReportFormat = 'csv' | 'xlsx' | 'pdf';
export type ReportFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface CatalogueEntry {
  key: string;
  group: string;
  period: boolean;
  allowed: boolean;
  reason: 'permission' | 'plan' | null;
}

export type Cell = string | number | null;
export type ColumnType = 'text' | 'date' | 'int' | 'money' | 'bp' | 'pct' | 'decimal';
export interface TabularReport {
  key: string;
  title: string;
  subtitle: string;
  currency: string;
  from: string | null;
  to: string | null;
  generatedAt: string;
  summary: { label: string; value: Cell; type: ColumnType }[];
  sections: {
    title?: string;
    columns: { label: string; type: ColumnType }[];
    rows: Cell[][];
    totals?: Cell[];
  }[];
  notes: string[];
}

export interface Schedule {
  id: string;
  name: string;
  reportKey: string;
  propertyId: string | null;
  frequency: ReportFrequency;
  weekday: number | null;
  monthDay: number | null;
  sendTime: string;
  timezone: string;
  formats: ReportFormat[];
  locale: string;
  recipientUserIds: string[];
  isActive: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
}
export interface Delivery {
  id: string;
  scheduleId: string;
  scheduleName: string;
  reportKey: string;
  periodFrom: string | null;
  periodTo: string | null;
  status: 'SENT' | 'FAILED' | 'SKIPPED';
  formats: ReportFormat[];
  recipients: { userId: string; email: string }[];
  fileIds: string[];
  error: string | null;
  sentAt: string | null;
  createdAt: string;
}
export interface Recipient {
  id: string;
  name: string;
  email: string;
}

// ───────────────────────────── queries ─────────────────────────────

export function useDashboard(propertyId: string | null | undefined) {
  return useQuery({
    queryKey: [...aKeys.dashboard, propertyId ?? 'all'],
    queryFn: () => aget<Dashboard>(`/dashboard${qs({ propertyId })}`),
    refetchInterval: 120_000,
  });
}

export function useCatalogue() {
  return useQuery({
    queryKey: aKeys.catalogue,
    queryFn: () => aget<CatalogueEntry[]>('/reports'),
  });
}

/** Authenticated download of an export (the API needs the bearer token: no plain link). */
export async function downloadExport(path: string, fileName: string): Promise<void> {
  const res = await fetch(`/api/v1/t/analytics${path}`, {
    headers: { Authorization: `Bearer ${apiClient.getAccessToken() ?? ''}` },
    credentials: 'include',
  });
  if (!res.ok) throw new Error(String(res.status));
  const blob = await res.blob();
  if (typeof URL.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
