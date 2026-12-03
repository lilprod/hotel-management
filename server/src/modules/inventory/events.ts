import type { Prisma, TransactionClient } from '@hm/database';
import { publishEvent } from '../../core/events.js';

export const INVENTORY_EVENTS = {
  /** An item fell to (or below) its minimum in a store (realtime + e-mail to the managers). */
  lowStock: 'inventory.low_stock',
  /** A purchase order changed status. */
  purchaseOrderUpdated: 'inventory.purchase_order_updated',
} as const;

/** Realtime room of the stock managers (`t:{tid}:dept:INVENTORY`). */
export const INVENTORY_DEPARTMENT = 'INVENTORY';

type Tx = Pick<TransactionClient, 'outboxEvent'>;

export interface LowStockPayload {
  propertyId: string;
  warehouseId: string;
  warehouseName: string;
  itemId: string;
  itemName: string;
  sku: string;
  unit: string;
  qty: number;
  minQty: number;
  movementId: string;
}

/** Departments reached by an alert: the stock managers and the department of the store. */
export function publishLowStock(tx: Tx, p: LowStockPayload, departmentCode: string | null) {
  const departments = [INVENTORY_DEPARTMENT];
  if (departmentCode) departments.push(departmentCode.toUpperCase());
  return publishEvent(tx, INVENTORY_EVENTS.lowStock, {
    ...p,
    departments,
  } as unknown as Prisma.InputJsonValue);
}

export function publishPurchaseOrder(
  tx: Tx,
  p: { propertyId: string; purchaseOrderId: string; number: string; status: string },
) {
  return publishEvent(tx, INVENTORY_EVENTS.purchaseOrderUpdated, {
    ...p,
    departments: [INVENTORY_DEPARTMENT],
  } as unknown as Prisma.InputJsonValue);
}
