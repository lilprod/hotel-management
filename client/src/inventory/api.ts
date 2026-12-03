import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '@hm/ui';

import { useApiError } from '../auth/useApiError';
import { apiClient } from '../auth/session';
import { get, patch, post, qs } from '../reservations/api';

export { ApiError, get, patch, post, qs };

/** Stock API (`/api/v1/t/inventory`), mirroring the server schemas (L12). */
export const iget = <T>(path: string) => get<T>(`/inventory${path}`);
export const ipost = <T>(path: string, body?: unknown) => post<T>(`/inventory${path}`, body);
export const ipatch = <T>(path: string, body?: unknown) => patch<T>(`/inventory${path}`, body);
export const iput = <T>(path: string, body?: unknown) =>
  apiClient.put<T>(`/inventory${path}`, body);
export const idel = <T>(path: string) => apiClient.delete<T>(`/inventory${path}`);

/** Realtime events relayed to the stock rooms. */
export const INVENTORY_EVENT_TYPES = [
  'inventory.low_stock',
  'inventory.purchase_order_updated',
] as const;

export const iKeys = {
  all: ['inventory'] as const,
  items: ['inventory', 'items'] as const,
  warehouses: ['inventory', 'warehouses'] as const,
  levels: ['inventory', 'levels'] as const,
  alerts: ['inventory', 'alerts'] as const,
  movements: ['inventory', 'movements'] as const,
  suppliers: ['inventory', 'suppliers'] as const,
  pos: ['inventory', 'pos'] as const,
  suggestions: ['inventory', 'suggestions'] as const,
  counts: ['inventory', 'counts'] as const,
  recipes: ['inventory', 'recipes'] as const,
  minibar: ['inventory', 'minibar'] as const,
  reports: ['inventory', 'reports'] as const,
};

export type WarehouseKind =
  'STORE' | 'KITCHEN' | 'BAR' | 'HOUSEKEEPING' | 'MAINTENANCE' | 'MINIBAR' | 'OTHER';
export const WAREHOUSE_KINDS: readonly WarehouseKind[] = [
  'STORE',
  'KITCHEN',
  'BAR',
  'HOUSEKEEPING',
  'MAINTENANCE',
  'MINIBAR',
  'OTHER',
];
export type PoStatus = 'DRAFT' | 'SENT' | 'PARTIAL' | 'RECEIVED' | 'CANCELLED' | 'CLOSED';
export type MovementType = 'IN' | 'OUT' | 'TRANSFER' | 'LOSS' | 'CONSUMPTION' | 'ADJUST';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Item {
  id: string;
  sku: string;
  name: string;
  unit: string;
  purchaseUnit: string | null;
  purchaseFactor: number;
  consumptionUnit: string | null;
  consumptionFactor: number;
  category: string | null;
  minQty: number;
  reorderQty: number;
  safetyQty: number;
  avgCost: number;
  salePrice: number | null;
  supplierId: string | null;
  supplierName: string | null;
  leadTimeDays: number | null;
  isActive: boolean;
  onHand?: number;
  value?: number;
}

export interface Warehouse {
  id: string;
  propertyId: string;
  name: string;
  kind: WarehouseKind;
  isActive: boolean;
  departmentId?: string | null;
  outletId?: string | null;
}

export interface Level {
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  category: string | null;
  warehouseId: string;
  warehouseName: string;
  kind: WarehouseKind;
  qty: number;
  minQty: number;
  reorderQty: number;
  avgCost: number;
  value: number;
  supplierName: string | null;
  status: 'OK' | 'LOW' | 'OUT';
}

export interface Movement {
  id: string;
  type: MovementType;
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  warehouseId: string;
  warehouseName: string;
  qty: number;
  unitCost: number | null;
  totalCost: number | null;
  balanceAfter: number | null;
  sourceType: string | null;
  reversalOfId: string | null;
  reversedById: string | null;
  reason: string | null;
  createdAt: string;
}

export interface Supplier {
  id: string;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  paymentTerms: string | null;
  leadTimeDays: number | null;
  isActive: boolean;
}

export interface PoLine {
  id: string;
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  purchaseFactor: number;
  qty: number;
  receivedQty: number;
  unitCost: number;
  amount: number;
}

export interface PurchaseOrder {
  id: string;
  propertyId: string;
  number: string;
  status: PoStatus;
  supplierId: string;
  supplierName: string;
  warehouseId: string | null;
  warehouseName: string | null;
  expectedAt: string | null;
  total: number;
  currency: string;
  notes: string | null;
  cancelReason: string | null;
  lines: PoLine[];
}

export interface Suggestion {
  id: string;
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  purchaseUnit: string | null;
  purchaseFactor: number;
  warehouseName: string;
  supplierId: string | null;
  supplierName: string | null;
  suggestedQty: number;
  currentQty: number;
  avgDaily: number;
  leadDays: number;
  safetyQty: number;
  onOrderQty: number;
  reason: string;
  status: 'OPEN' | 'ORDERED' | 'DISMISSED';
  estimatedCost: number;
}

export interface CountLine {
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  expectedQty: number;
  countedQty: number | null;
  variance: number | null;
  unitCost: number;
  varianceValue: number | null;
}

export interface StockCount {
  id: string;
  warehouseId: string;
  warehouseName: string;
  status: 'DRAFT' | 'IN_PROGRESS' | 'VALIDATED' | 'CANCELLED';
  createdAt: string;
  lines: CountLine[];
  summary: { lines: number; counted: number; withVariance: number; varianceValue: number };
}

export interface Recipe {
  id: string;
  name: string;
  kind: 'MENU_ITEM' | 'SPA_SERVICE';
  yieldQty: number;
  portionCost: number;
  lines: {
    id: string;
    itemId: string;
    itemName: string;
    qty: number;
    consumptionUnit: string;
    avgCost: number;
  }[];
  menuItems: { id: string; name: string; price: number; outletName?: string }[];
}

export interface TemplateItem {
  itemId: string;
  sku: string;
  name: string;
  unit: string;
  qty: number;
  price: number;
  taxId: string | null;
}
export interface MinibarTemplate {
  id: string;
  roomTypeId: string | null;
  roomTypeName: string | null;
  name: string;
  items: TemplateItem[];
}
export interface MinibarRoom {
  roomId: string;
  number: string;
  floor: number | null;
  roomTypeName: string;
  inHouse: boolean;
  stayId: string | null;
  lastCountAt: string | null;
  template: { id: string; name: string; items: TemplateItem[] } | null;
}
export interface MinibarCount {
  id: string;
  roomNumber: string;
  countedAt: string;
  totalAmount: number;
  folioId: string | null;
  postedAt: string | null;
  refill: { itemId: string; name: string; qty: number }[];
}

export interface Consumables {
  items: {
    warehouseId: string;
    name: string;
    kind: WarehouseKind;
    items: { id: string; sku: string; name: string; unit: string; qty: number }[];
  }[];
}

export interface Valuation {
  items: { warehouseId: string; name: string; kind: string; items: number; value: number }[];
  total: number;
}
export interface MovementsReport {
  movements: number;
  byType: { type: string; count: number; qty: number; value: number }[];
  byItem: {
    itemId: string;
    name: string;
    unit: string;
    inQty: number;
    outQty: number;
    value: number;
  }[];
}
export interface ConsumptionReport {
  total: number;
  items: {
    code: string;
    name: string;
    value: number;
    items: { itemId: string; name: string; unit: string; qty: number; value: number }[];
  }[];
}
export interface LossesReport {
  total: number;
  items: {
    id: string;
    createdAt: string;
    itemName: string;
    unit: string;
    warehouseName: string;
    qty: number;
    value: number;
    reason: string | null;
  }[];
}
export interface FoodCostReport {
  items: {
    menuItemId: string;
    name: string;
    outlet: string;
    portions: number;
    portionCost: number;
    sales: number;
    cost: number;
    foodCostPct: number | null;
  }[];
  totals: { sales: number; cost: number; foodCostPct: number | null };
}

/** Whole XOF amount (integers only), grouped by thousands. */
export const formatXof = (n: number, locale = 'fr') =>
  `${new Intl.NumberFormat(locale).format(n)} XOF`;
/** Quantity with up to three decimals. */
export const formatQty = (n: number, locale = 'fr') =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(n);

export const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Conflict reason of an API failure (`meta.reason`), if any. */
export const reasonOf = (err: unknown): string | undefined =>
  err instanceof ApiError ? (err.meta?.['reason'] as string | undefined) : undefined;

/** Message of an API failure: stock conflicts have their own wording. */
export function useInventoryError() {
  const { t, i18n } = useTranslation('inventory');
  const generic = useApiError();
  return useCallback(
    (err: unknown): string => {
      const reason = reasonOf(err);
      if (reason && i18n.exists(`inventory:reasons.${reason}`))
        return t(`reasons.${reason}`, { defaultValue: '' });
      return generic(err);
    },
    [t, i18n, generic],
  );
}
