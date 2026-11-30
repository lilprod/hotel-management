import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '@hm/ui';

import { useApiError } from '../auth/useApiError';
import { get, patch, post, qs } from '../reservations/api';

export { ApiError, get, patch, post, qs };

/** Housekeeping, maintenance and lost & found API (`/api/v1/t`), mirroring the server schemas (L14). */

export type Priority = 'URGENT' | 'HIGH' | 'NORMAL' | 'LOW';
export const PRIORITIES: readonly Priority[] = ['URGENT', 'HIGH', 'NORMAL', 'LOW'];
export type HkStatus =
  'DIRTY' | 'IN_PROGRESS' | 'CLEAN' | 'INSPECTED' | 'OUT_OF_ORDER' | 'OUT_OF_SERVICE';

export interface StayRef {
  reservationRoomId: string;
  reservationNumber: string;
  status: string;
}

export interface BoardTask {
  id: string;
  type: string;
  status: string;
  assignedToId: string | null;
  assignedToName: string | null;
  sortOrder: number;
}

export interface BoardRoom {
  roomId: string;
  number: string;
  floor: string | null;
  building: string | null;
  roomTypeId: string;
  roomTypeName: string;
  hkStatus: HkStatus;
  status: HkStatus;
  occupancy: 'OCCUPIED' | 'VACANT';
  arrival: StayRef | null;
  departure: StayRef | null;
  priority: Priority;
  readyForArrival: boolean;
  blockedUntil: string | null;
  openMaintenance: number;
  task: BoardTask | null;
}

export interface Board {
  propertyId: string;
  date: string;
  requireInspection: boolean;
  summary: Record<string, number>;
  rooms: BoardRoom[];
}

export interface PlanTask {
  id: string;
  roomId: string;
  roomNumber: string;
  floor: string | null;
  roomStatus: string;
  type: string;
  status: string;
  assignedToId: string | null;
  assignedToName: string | null;
  sortOrder: number;
  estimatedMinutes: number | null;
  notes: string | null;
}

export interface Plan {
  propertyId: string;
  date: string;
  tasks: PlanTask[];
  loads: Record<string, number>;
}

export interface GenerateResult {
  date: string;
  created: number;
  kept: number;
  loads: Record<string, number>;
  overloaded: string[];
}

export interface Agent {
  id: string;
  name: string;
}

export interface MyRoom extends PlanTask {
  priority: Priority;
  occupancy: 'OCCUPIED' | 'VACANT';
  arrivalToday: boolean;
  departureToday: boolean;
  outOfService: boolean;
  openMaintenance: number;
}

export interface MyRooms {
  date: string;
  requireInspection: boolean;
  items: MyRoom[];
}

export interface HkHistoryEntry {
  id: string;
  from: string | null;
  to: string;
  at: string;
  userId: string | null;
  userName: string | null;
  reason: string | null;
}

export type RequestStatus =
  'OPEN' | 'ASSIGNED' | 'IN_PROGRESS' | 'ON_HOLD' | 'RESOLVED' | 'CLOSED' | 'CANCELLED';
export const REQUEST_STATUSES: readonly RequestStatus[] = [
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'ON_HOLD',
  'RESOLVED',
  'CLOSED',
  'CANCELLED',
];

export interface MaintenanceRequest {
  id: string;
  propertyId: string;
  roomId: string | null;
  roomNumber: string | null;
  assetId: string | null;
  assetName: string | null;
  location: string | null;
  assignedToId: string | null;
  assignedToName: string | null;
  source: 'STAFF' | 'GUEST' | 'AUTO' | 'PREVENTIVE';
  title: string;
  description: string | null;
  priority: Priority;
  status: RequestStatus;
  blocksRoom: boolean;
  photoCount: number;
  dueAt: string | null;
  overdue: boolean;
  resolvedAt: string | null;
  createdAt: string;
  guestRequestIds: string[];
}

export interface Part {
  label: string;
  quantity: number;
  unitCost: number;
  stockItemId?: string;
}

export interface WorkOrder {
  id: string;
  requestId: string;
  requestTitle: string;
  roomNumber: string | null;
  priority: Priority;
  status: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
  assignedToId: string | null;
  assignedToName: string | null;
  startedAt: string | null;
  completedAt: string | null;
  laborMinutes: number | null;
  dueAt: string | null;
  overdue: boolean;
  parts: Part[];
  partsCost: number;
  resolution: string | null;
  createdAt: string;
}

export interface RequestDetail extends MaintenanceRequest {
  workOrders: WorkOrder[];
  photos: { fileId: string; url: string }[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Outage {
  id: string;
  roomId: string;
  roomNumber: string;
  fromDate: string;
  toDate: string;
  reason: 'MAINTENANCE' | 'OUT_OF_SERVICE';
  note: string | null;
  requestId: string | null;
  active: boolean;
}

export interface ReservationToMove {
  reservationRoomId: string;
  reservationId: string;
  number: string;
  arrival: string;
  departure: string;
  status: string;
  guestName: string | null;
}

export interface PreventivePlan {
  id: string;
  propertyId: string;
  assetId: string | null;
  assetName: string | null;
  roomId: string | null;
  roomNumber: string | null;
  title: string;
  description: string | null;
  frequencyType: 'DAYS' | 'WEEKS' | 'MONTHS' | 'OCCUPIED_NIGHTS';
  frequencyValue: number;
  priority: Priority;
  nextDueDate: string | null;
  lastGeneratedAt: string | null;
  isActive: boolean;
}

export interface Asset {
  id: string;
  propertyId: string;
  roomId: string | null;
  roomNumber: string | null;
  name: string;
  category: string | null;
  serial: string | null;
  installDate: string | null;
}

export interface FoundItem {
  id: string;
  propertyId: string;
  roomId: string | null;
  roomNumber: string | null;
  guestId: string | null;
  guestName: string | null;
  description: string;
  foundAt: string;
  location: string | null;
  storageLocation: string | null;
  status: 'FOUND' | 'CLAIMED' | 'RETURNED' | 'DISPOSED';
  returnedAt: string | null;
  returnedTo: string | null;
  disposalDueAt: string | null;
  dueForDisposal: boolean;
  disposalKind: 'DESTROYED' | 'DONATED' | null;
  disposedAt: string | null;
  notes: string | null;
  photoCount: number;
  createdAt: string;
}

export interface FoundItemDetail extends FoundItem {
  journal: {
    id: string;
    action: string;
    note: string | null;
    userName: string | null;
    at: string;
  }[];
  photos: { fileId: string; url: string }[];
}

export interface RoomLite {
  id: string;
  number: string;
  floor: string | null;
}

export const opsKeys = {
  board: ['hk-board'] as const,
  plan: ['hk-plan'] as const,
  mine: ['hk-mine'] as const,
  agents: ['hk-agents'] as const,
  requests: ['mt-requests'] as const,
  request: (id: string) => ['mt-request', id] as const,
  workOrders: ['mt-work-orders'] as const,
  outages: ['mt-outages'] as const,
  plans: ['mt-plans'] as const,
  assets: ['mt-assets'] as const,
  technicians: ['mt-technicians'] as const,
  found: ['lost-found'] as const,
  foundItem: (id: string) => ['lost-found-item', id] as const,
  rooms: ['ops-rooms'] as const,
};

/** Current calendar day in the browser (`YYYY-MM-DD`). */
export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Whole XOF amount (integers only), grouped by thousands. */
export const formatXof = (n: number, locale = 'fr') =>
  `${new Intl.NumberFormat(locale).format(n)} XOF`;

/**
 * Message of an API failure: operational conflicts (`meta.reason`) have their own wording,
 * everything else falls back to the shared error messages.
 */
export function useOpsError() {
  const { t, i18n } = useTranslation('operations');
  const generic = useApiError();
  return useCallback(
    (err: unknown): string => {
      const reason =
        err instanceof ApiError ? (err.meta?.['reason'] as string | undefined) : undefined;
      if (reason && i18n.exists(`operations:reasons.${reason}`))
        return t(`reasons.${reason}`, { defaultValue: '' });
      return generic(err);
    },
    [t, i18n, generic],
  );
}

/** Reservations listed by a ROOM_HAS_RESERVATIONS conflict (empty for any other error). */
export function reservationsToMove(err: unknown): ReservationToMove[] {
  if (!(err instanceof ApiError) || err.status !== 409) return [];
  const list = err.meta?.['reservations'];
  return Array.isArray(list) ? (list as ReservationToMove[]) : [];
}
