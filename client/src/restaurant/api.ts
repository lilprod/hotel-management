import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '@hm/ui';

import { useApiError } from '../auth/useApiError';
import { apiClient } from '../auth/session';
import { get, patch, post, qs } from '../reservations/api';

export { ApiError, get, patch, post, qs };

/** Restaurant API (`/api/v1/t/restaurant`), mirroring the server schemas (L11). */

export const put = <T>(path: string, body?: unknown) =>
  apiClient.put<T>(`/restaurant${path}`, body);
export const del = <T>(path: string) => apiClient.delete<T>(`/restaurant${path}`);
export const rget = <T>(path: string) => get<T>(`/restaurant${path}`);
export const rpost = <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
  post<T>(`/restaurant${path}`, body, headers);
export const rpatch = <T>(path: string, body?: unknown) => patch<T>(`/restaurant${path}`, body);

/** Realtime events relayed to the restaurant rooms. */
export const RESTAURANT_EVENT_TYPES = [
  'restaurant.order_updated',
  'restaurant.kitchen_ticket',
  'restaurant.item_status',
  'restaurant.floor_changed',
  'restaurant.table_reservation_changed',
] as const;

export const rKeys = {
  outlets: ['restaurant', 'outlets'] as const,
  floor: ['restaurant', 'floor'] as const,
  tables: ['restaurant', 'tables'] as const,
  menu: ['restaurant', 'menu'] as const,
  order: ['restaurant', 'order'] as const,
  kitchen: ['restaurant', 'kitchen'] as const,
  reservations: ['restaurant', 'reservations'] as const,
  availability: ['restaurant', 'availability'] as const,
  sales: ['restaurant', 'sales'] as const,
};

export type OutletType = 'RESTAURANT' | 'BAR' | 'ROOM_SERVICE' | 'SHOP';
export type FloorStatus = 'FREE' | 'OCCUPIED' | 'RESERVED' | 'BILL_REQUESTED' | 'OUT_OF_SERVICE';
export type OrderStatus = 'OPEN' | 'SENT' | 'SERVED' | 'PAID' | 'CHARGED_TO_ROOM' | 'VOID';
export type ItemStatus = 'PENDING' | 'SENT' | 'PREPARING' | 'READY' | 'SERVED' | 'VOID';
export type OrderType = 'DINE_IN' | 'ROOM' | 'TAKEAWAY';

export interface Station {
  code: string;
  name: string;
  printer?: string;
}

export interface Outlet {
  id: string;
  propertyId: string;
  type: OutletType;
  name: string;
  departmentId: string | null;
  departmentCode: string | null;
  openingHours: Record<string, string> | null;
  kitchenConfig: { stations: Station[]; screen: boolean; printer?: string };
  reservationConfig: {
    slotMinutes: number;
    maxCoversPerSlot: number | null;
    residentPriority: { mode: 'NONE' | 'ADVANCE_WINDOW' | 'QUOTA' };
  };
  isActive: boolean;
}

export interface TableRow {
  id: string;
  number: string;
  zone: string | null;
  capacity: number;
  posX: number | null;
  posY: number | null;
  shape: 'SQUARE' | 'ROUND' | 'RECT' | null;
  isActive: boolean;
}

export interface FloorTable extends TableRow {
  status: FloorStatus;
  orders: {
    id: string;
    number: string;
    status: OrderStatus;
    covers: number | null;
    total: number;
    openedAt: string;
    billRequestedAt: string | null;
    pendingItems: number;
    readyItems: number;
  }[];
  reservation: {
    id: string;
    guestName: string | null;
    partySize: number;
    startAt: string;
    isResident: boolean;
  } | null;
}

export interface Floor {
  outletId: string;
  summary: Record<FloorStatus, number>;
  tables: FloorTable[];
  looseOrders: {
    id: string;
    number: string;
    type: OrderType;
    status: OrderStatus;
    total: number;
  }[];
}

export interface ModifierGroup {
  code: string;
  name: string;
  required: boolean;
  multiple: boolean;
  options: { code: string; name: string; priceDelta: number }[];
}

export interface MenuItem {
  id: string;
  categoryId: string | null;
  name: { fr: string; en: string | null };
  description: { fr: string; en: string | null } | null;
  price: number;
  effectivePrice: number;
  special: { id: string; price: number; toDate: string } | null;
  taxId: string | null;
  station: string | null;
  dietaryTags: string[];
  allergens: string[];
  modifierGroups: ModifierGroup[];
  isAvailable: boolean;
  available: boolean;
}

export interface Menu {
  outletId: string;
  date: string;
  categories: {
    id: string;
    name: { fr: string; en: string | null };
    sort: number;
    items: MenuItem[];
  }[];
  uncategorized: MenuItem[];
  specials: {
    id: string;
    menuItemId: string;
    fromDate: string;
    toDate: string;
    specialPrice: number;
  }[];
}

export interface AllergyAlert {
  allergen: string;
  allergy: string;
}

export interface OrderItem {
  id: string;
  menuItemId: string | null;
  label: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  discountAmount: number;
  discountReason: string | null;
  isComplimentary: boolean;
  charged: number;
  status: ItemStatus;
  station: string | null;
  modifiers: { name: string }[];
  note: string | null;
  allergyAlerts: AllergyAlert[];
}

export interface Order {
  id: string;
  number: string;
  outletId: string;
  outletName: string;
  type: OrderType;
  status: OrderStatus;
  tableId: string | null;
  tableNumber: string | null;
  roomId: string | null;
  roomNumber: string | null;
  stayId: string | null;
  guestId: string | null;
  guestName: string | null;
  guestAlerts: { allergies?: string[] } | null;
  covers: number | null;
  currency: string;
  total: number;
  discountTotal: number;
  billRequestedAt: string | null;
  items: OrderItem[];
}

export interface KitchenTicket {
  orderId: string;
  number: string;
  type: OrderType;
  tableNumber: string | null;
  roomNumber: string | null;
  waiterName: string | null;
  ageMinutes: number;
  hasAllergyAlert: boolean;
  items: {
    id: string;
    label: string;
    qty: number;
    status: ItemStatus;
    station: string | null;
    modifiers: string[];
    note: string | null;
    allergyAlerts: { allergen: string; allergy: string; label: string }[];
  }[];
}

export interface TableReservation {
  id: string;
  outletId: string;
  guestName: string | null;
  phone: string | null;
  partySize: number;
  startAt: string;
  endAt: string;
  tableId: string | null;
  tableNumber: string | null;
  stayId: string | null;
  isResident: boolean;
  status: 'BOOKED' | 'SEATED' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  notes: string | null;
}

export interface Bucket {
  key: string;
  label: string;
  orders: number;
  quantity: number;
  total: number;
}

export interface SalesReport {
  from: string;
  to: string;
  totals: Bucket & { averageTicket: number };
  byDay: Bucket[];
  byOutlet: Bucket[];
  byCategory: Bucket[];
  byWaiter: Bucket[];
  byPaymentMode: { method: string; count: number; amount: number }[];
  adjustments: Record<string, { count: number; amount: number }>;
}

export interface AdjustmentsReport {
  summary: Record<string, { count: number; amount: number }>;
  items: {
    id: string;
    kind: string;
    amount: number;
    percent: number | null;
    reason: string;
    businessDate: string;
    orderNumber: string;
    outletName: string;
    itemLabel: string | null;
    createdByName: string | null;
  }[];
}

/** Whole XOF amount (integers only), grouped by thousands. */
export const formatXof = (n: number, locale = 'fr') =>
  `${new Intl.NumberFormat(locale).format(n)} XOF`;

export const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Conflict reason of an API failure (`meta.reason`), if any. */
export const reasonOf = (err: unknown): string | undefined =>
  err instanceof ApiError ? (err.meta?.['reason'] as string | undefined) : undefined;

/** Allergy conflicts carried by an ALLERGY_CONFLICT failure. */
export interface AllergyConflict {
  menuItemId: string;
  name: string;
  allergen: string;
  allergenLabel: string;
  allergy: string;
}
export function allergyConflictsOf(err: unknown): AllergyConflict[] {
  if (!(err instanceof ApiError) || reasonOf(err) !== 'ALLERGY_CONFLICT') return [];
  const list = err.meta?.['conflicts'];
  return Array.isArray(list) ? (list as AllergyConflict[]) : [];
}

/** Message of an API failure: restaurant conflicts have their own wording. */
export function useRestaurantError() {
  const { t, i18n } = useTranslation('restaurant');
  const generic = useApiError();
  return useCallback(
    (err: unknown): string => {
      const reason = reasonOf(err);
      if (reason && i18n.exists(`restaurant:reasons.${reason}`))
        return t(`reasons.${reason}`, { defaultValue: '' });
      return generic(err);
    },
    [t, i18n, generic],
  );
}
