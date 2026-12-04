import { apiClient } from '../auth/session';
import { get, patch, post, qs } from '../reservations/api';

export { get, post, qs };

/** Staff & HR API (`/api/v1/t/hr`), mirroring the server schemas (L10). */
export const hget = <T>(path: string) => get<T>(`/hr${path}`);
export const hpost = <T>(path: string, body?: unknown) => post<T>(`/hr${path}`, body ?? {});
export const hpatch = <T>(path: string, body?: unknown) => patch<T>(`/hr${path}`, body);
export const hput = <T>(path: string, body?: unknown) => apiClient.put<T>(`/hr${path}`, body);
export const hdel = <T>(path: string) => apiClient.delete<T>(`/hr${path}`);

export const HR_EVENT_TYPES = [
  'hr.schedule_published',
  'hr.shift_changed',
  'hr.planning_changed',
  'hr.leave_decided',
  'hr.clock_changed',
] as const;

export const hKeys = {
  all: ['hr'] as const,
  me: ['hr', 'me'] as const,
  departments: ['hr', 'departments'] as const,
  employees: ['hr', 'employees'] as const,
  templates: ['hr', 'templates'] as const,
  schedule: ['hr', 'schedule'] as const,
  mySchedule: ['hr', 'my-schedule'] as const,
  clock: ['hr', 'clock'] as const,
  roster: ['hr', 'roster'] as const,
  timesheet: ['hr', 'timesheet'] as const,
  leaves: ['hr', 'leaves'] as const,
  leaveTypes: ['hr', 'leave-types'] as const,
  balances: ['hr', 'balances'] as const,
};

export interface Department {
  id: string;
  code: string;
  name: string;
  propertyId: string;
}

export interface Employee {
  id: string;
  matricule: string | null;
  firstName: string;
  lastName: string;
  name: string;
  userId: string | null;
  user: { id: string; name: string; email: string } | null;
  departmentId: string | null;
  department: { id: string; code: string; name: string } | null;
  position: string | null;
  hireDate: string | null;
  endDate: string | null;
  contractType: string | null;
  phone: string | null;
  email: string | null;
  emergencyContact: { name: string; phone: string; relation?: string } | null;
  skills: string[];
  isActive: boolean;
  hasPin: boolean;
  pinLockedUntil: string | null;
  /** Null without `hr.sensitive.read`. */
  sensitive: {
    salaryAmount: number | null;
    salaryCurrency: string | null;
    idNumber: string | null;
  } | null;
}

export interface ShiftTemplate {
  id: string;
  departmentId: string;
  name: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  color: string | null;
  isActive: boolean;
}

export type ShiftStatus = 'DRAFT' | 'PUBLISHED';
export interface Shift {
  id: string;
  employeeId: string;
  departmentId: string | null;
  date: string;
  startAt: string;
  endAt: string;
  localStart: string;
  localEnd: string;
  breakMinutes: number;
  plannedMinutes: number;
  status: ShiftStatus;
  note: string | null;
  shiftTemplateId: string | null;
  templateName: string | null;
  color: string | null;
  publishedAt: string | null;
}

export type LeaveStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export interface Leave {
  id: string;
  employeeId: string;
  employeeName: string;
  departmentId: string | null;
  type: string;
  fromDate: string;
  toDate: string;
  days: number;
  status: LeaveStatus;
  reason: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
  planningImpact?: number;
}

export interface Schedule {
  department: { id: string; code: string; name: string };
  propertyId: string;
  timezone: string;
  from: string;
  to: string;
  days: string[];
  minRestHours: number;
  maxWeeklyHours: number;
  employees: {
    id: string;
    name: string;
    matricule: string | null;
    position: string | null;
    userId: string | null;
    plannedMinutes: number;
    overLimit: boolean;
  }[];
  shifts: Shift[];
  leaves: {
    id: string;
    employeeId: string;
    type: string;
    from: string;
    to: string;
    status: LeaveStatus;
  }[];
  templates: ShiftTemplate[];
  counts: { draft: number; published: number };
}

export interface ScheduleWarning {
  kind: string;
  date: string;
  refId?: string;
  minutes?: number;
  limit?: number;
}

export interface TimeEntry {
  id: string;
  employeeId: string;
  employeeName: string;
  matricule: string | null;
  departmentId: string | null;
  departmentName: string | null;
  clockInAt: string;
  clockOutAt: string | null;
  localIn: string;
  localOut: string | null;
  workDate: string | null;
  source: 'WEB' | 'KIOSK' | 'MANUAL';
  scheduleId: string | null;
  plannedStart: string | null;
  plannedEnd: string | null;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  workedMinutes: number | null;
  overtimeMinutes: number;
  anomaly: string | null;
  open: boolean;
  corrected: boolean;
  note: string | null;
}

export interface MyClock {
  now: string;
  timezone: string;
  open: TimeEntry | null;
  todayShifts: { id: string; localStart: string; localEnd: string; breakMinutes: number }[];
  recent: TimeEntry[];
}

export interface RosterItem {
  id: string;
  name: string;
  department: string | null;
  clockedIn: boolean;
}

export interface TimesheetRow {
  employeeId: string;
  name: string;
  matricule: string | null;
  department: string | null;
  plannedMinutes: number;
  workedMinutes: number;
  lateMinutes: number;
  lateCount: number;
  earlyLeaveMinutes: number;
  overtimeMinutes: number;
  anomalies: number;
  correctedCount: number;
  entries: TimeEntry[];
}
export interface Timesheet {
  from: string;
  to: string;
  rows: TimesheetRow[];
  totals: {
    plannedMinutes: number;
    workedMinutes: number;
    lateMinutes: number;
    overtimeMinutes: number;
  };
}

export interface LeaveType {
  code: string;
  name: { fr: string; en?: string };
  label?: string;
  color: string | null;
  paid: boolean;
  annualDays: number | null;
  requiresApproval: boolean;
  isActive: boolean;
}
export interface LeaveBalanceLine {
  typeCode: string;
  allowance: number | null;
  used: number;
  pending: number;
  remaining: number | null;
}

export const minutesLabel = (m: number | null | undefined) => {
  if (m === null || m === undefined) return '—';
  const sign = m < 0 ? '-' : '';
  const a = Math.abs(m);
  return `${sign}${Math.floor(a / 60)} h ${String(a % 60).padStart(2, '0')}`;
};
