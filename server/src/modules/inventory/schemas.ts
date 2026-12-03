import { z } from 'zod';
import { dayString, idParams, money, pageOf, pageQuery, uuid } from '../property/common.js';

export { idParams };

// ───────────────────────────── building blocks ─────────────────────────────

/** Positive quantity with at most 3 decimals. */
export const qty = z
  .number()
  .positive()
  .max(1_000_000_000)
  .refine((n) => Math.abs(Math.round(n * 1000) - n * 1000) < 1e-6, 'At most 3 decimals');
/** Quantity that may be zero (counts, thresholds). */
export const qtyOrZero = z
  .number()
  .min(0)
  .max(1_000_000_000)
  .refine((n) => Math.abs(Math.round(n * 1000) - n * 1000) < 1e-6, 'At most 3 decimals');
const reason = z.string().trim().min(3).max(300);
const text = (max: number) => z.string().trim().min(1).max(max);
const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const factor = z.number().int().min(1).max(1_000_000);

/** Loose object used for response bodies built from the services (documented, not re-validated). */
export const loose = z.record(z.string(), z.unknown());
export const list = z.object({ items: z.array(loose) });
export const page = pageOf(loose);

export const WAREHOUSE_KINDS = [
  'STORE',
  'KITCHEN',
  'BAR',
  'HOUSEKEEPING',
  'MAINTENANCE',
  'MINIBAR',
  'SPA',
  'OTHER',
] as const;
export const MOVEMENT_TYPES = ['IN', 'OUT', 'TRANSFER', 'LOSS', 'CONSUMPTION', 'ADJUST'] as const;
export const PO_STATUSES = ['DRAFT', 'SENT', 'PARTIAL', 'RECEIVED', 'CANCELLED', 'CLOSED'] as const;

// ───────────────────────────── items ─────────────────────────────

const itemFields = {
  sku: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[A-Za-z0-9._-]+$/, 'Letters, digits, . _ -'),
  name: text(150),
  /** Stock unit (kg, L, piece...). */
  unit: text(20),
  purchaseUnit: z.string().trim().max(20).nullable(),
  /** Stock units in one purchase unit (a 50 kg bag: 50). */
  purchaseFactor: factor,
  consumptionUnit: z.string().trim().max(20).nullable(),
  /** Consumption units in one stock unit (1 kg = 1000 g: 1000). */
  consumptionFactor: factor,
  category: z.string().trim().max(60).nullable(),
  minQty: qtyOrZero,
  reorderQty: qtyOrZero,
  safetyQty: qtyOrZero,
  salePrice: money.nullable(),
  supplierId: uuid.nullable(),
  leadTimeDays: z.number().int().min(0).max(365).nullable(),
  isActive: z.boolean(),
};

export const createItemBody = z.object({
  sku: itemFields.sku,
  name: itemFields.name,
  unit: itemFields.unit,
  purchaseUnit: itemFields.purchaseUnit.optional(),
  purchaseFactor: itemFields.purchaseFactor.default(1),
  consumptionUnit: itemFields.consumptionUnit.optional(),
  consumptionFactor: itemFields.consumptionFactor.default(1),
  category: itemFields.category.optional(),
  minQty: itemFields.minQty.default(0),
  reorderQty: itemFields.reorderQty.default(0),
  safetyQty: itemFields.safetyQty.default(0),
  salePrice: itemFields.salePrice.optional(),
  supplierId: itemFields.supplierId.optional(),
  leadTimeDays: itemFields.leadTimeDays.optional(),
  /** Opening cost per stock unit (minor units); the weighted average then follows the receipts. */
  avgCost: money.default(0),
});

export const updateItemBody = z
  .object({
    name: itemFields.name,
    unit: itemFields.unit,
    purchaseUnit: itemFields.purchaseUnit,
    purchaseFactor: itemFields.purchaseFactor,
    consumptionUnit: itemFields.consumptionUnit,
    consumptionFactor: itemFields.consumptionFactor,
    category: itemFields.category,
    minQty: itemFields.minQty,
    reorderQty: itemFields.reorderQty,
    safetyQty: itemFields.safetyQty,
    salePrice: itemFields.salePrice,
    supplierId: itemFields.supplierId,
    leadTimeDays: itemFields.leadTimeDays,
    isActive: itemFields.isActive,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const listItemsQuery = pageQuery.extend({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(60).optional(),
  supplierId: uuid.optional(),
  active: flag.optional(),
});

// ───────────────────────────── warehouses and levels ─────────────────────────────

export const createWarehouseBody = z.object({
  propertyId: uuid,
  name: text(100),
  kind: z.enum(WAREHOUSE_KINDS).default('STORE'),
  departmentId: uuid.nullable().optional(),
  outletId: uuid.nullable().optional(),
});
export const updateWarehouseBody = z
  .object({
    name: text(100),
    kind: z.enum(WAREHOUSE_KINDS),
    departmentId: uuid.nullable(),
    outletId: uuid.nullable(),
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const listWarehousesQuery = z.object({ propertyId: uuid });

export const listLevelsQuery = pageQuery.extend({
  propertyId: uuid,
  warehouseId: uuid.optional(),
  itemId: uuid.optional(),
  status: z.enum(['LOW', 'OUT', 'OK']).optional(),
  q: z.string().trim().max(100).optional(),
});
export const levelParams = z.object({ itemId: uuid, warehouseId: uuid });
export const updateLevelBody = z
  .object({ minQty: qtyOrZero.nullable(), reorderQty: qtyOrZero.nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const alertsQuery = z.object({ propertyId: uuid });

// ───────────────────────────── movements ─────────────────────────────

export const listMovementsQuery = pageQuery.extend({
  propertyId: uuid,
  warehouseId: uuid.optional(),
  itemId: uuid.optional(),
  type: z.enum(MOVEMENT_TYPES).optional(),
  sourceType: z.string().trim().max(40).optional(),
  from: dayString.optional(),
  to: dayString.optional(),
});

export const entryBody = z.object({
  warehouseId: uuid,
  itemId: uuid,
  /** In stock units. */
  qty,
  /** Cost per stock unit, minor units (feeds the weighted average). */
  unitCost: money,
  reason: reason.optional(),
});
export const exitBody = z.object({
  warehouseId: uuid,
  itemId: uuid,
  qty,
  reason,
});
export const lossBody = z.object({
  warehouseId: uuid,
  itemId: uuid,
  qty,
  reason,
});
export const consumeBody = z.object({
  warehouseId: uuid,
  items: z
    .array(z.object({ itemId: uuid, qty }))
    .min(1)
    .max(50),
  reason: z.string().trim().max(300).optional(),
  roomId: uuid.optional(),
});
export const transferBody = z
  .object({
    fromWarehouseId: uuid,
    toWarehouseId: uuid,
    items: z
      .array(z.object({ itemId: uuid, qty }))
      .min(1)
      .max(100),
    reason: z.string().trim().max(300).optional(),
  })
  .refine((v) => v.fromWarehouseId !== v.toWarehouseId, {
    message: 'Source and destination must differ',
    path: ['toWarehouseId'],
  });
export const adjustBody = z.object({
  warehouseId: uuid,
  itemId: uuid,
  /** Quantity actually on the shelf: the level is brought to it. */
  countedQty: qtyOrZero,
  reason,
});
export const reverseBody = z.object({ reason });
export const consumablesQuery = z.object({ propertyId: uuid });

// ───────────────────────────── recipes ─────────────────────────────

export const recipeLine = z.object({ itemId: uuid, qty });
export const recipeBody = z.object({
  name: text(150),
  kind: z.enum(['MENU_ITEM', 'SPA_SERVICE']).default('MENU_ITEM'),
  /** Portions made by the quantities of the lines (1 = per portion). */
  yieldQty: qty.default(1),
  lines: z.array(recipeLine).min(1).max(60),
  /** Menu items that use this recipe (set, replaces the previous links). */
  menuItemIds: z.array(uuid).max(50).optional(),
});
export const updateRecipeBody = recipeBody.partial().refine((v) => Object.keys(v).length > 0, {
  message: 'Nothing to update',
});
export const listRecipesQuery = z.object({
  q: z.string().trim().max(100).optional(),
  kind: z.enum(['MENU_ITEM', 'SPA_SERVICE']).optional(),
});

// ───────────────────────────── suppliers and purchase orders ─────────────────────────────

export const supplierBody = z.object({
  name: text(150),
  contactName: z.string().trim().max(100).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().email().max(254).nullable().optional(),
  address: z.string().trim().max(300).nullable().optional(),
  taxId: z.string().trim().max(60).nullable().optional(),
  paymentTerms: z.string().trim().max(120).nullable().optional(),
  leadTimeDays: z.number().int().min(0).max(365).nullable().optional(),
});
export const updateSupplierBody = supplierBody
  .extend({ isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const listSuppliersQuery = z.object({
  active: flag.optional(),
  q: z.string().max(100).optional(),
});

export const poLineBody = z.object({
  itemId: uuid,
  /** In purchase units of the item. */
  qty,
  /** Cost per purchase unit, minor units. */
  unitCost: money,
});
export const createPoBody = z.object({
  propertyId: uuid,
  supplierId: uuid,
  warehouseId: uuid.nullable().optional(),
  expectedAt: dayString.nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  lines: z.array(poLineBody).min(1).max(200),
});
export const updatePoBody = z
  .object({
    supplierId: uuid,
    warehouseId: uuid.nullable(),
    expectedAt: dayString.nullable(),
    notes: z.string().trim().max(1000).nullable(),
    lines: z.array(poLineBody).min(1).max(200),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const listPoQuery = pageQuery.extend({
  propertyId: uuid,
  status: z.enum(PO_STATUSES).optional(),
  supplierId: uuid.optional(),
});
export const receiveBody = z.object({
  warehouseId: uuid,
  reference: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(500).optional(),
  lines: z
    .array(
      z.object({
        lineId: uuid,
        /** Purchase units received now. */
        qty,
        /** Actual cost per purchase unit when it differs from the order. */
        unitCost: money.optional(),
      }),
    )
    .min(1)
    .max(200),
});
export const cancelPoBody = z.object({ reason });

// ───────────────────────────── suggestions ─────────────────────────────

export const listSuggestionsQuery = z.object({
  propertyId: uuid,
  status: z.enum(['OPEN', 'ORDERED', 'DISMISSED']).default('OPEN'),
});
export const runSuggestionsBody = z.object({ propertyId: uuid.optional() });
export const suggestionsToPoBody = z.object({
  suggestionIds: z.array(uuid).min(1).max(200),
  /** Forces the supplier of every line (otherwise each item goes to its own supplier). */
  supplierId: uuid.optional(),
});

// ───────────────────────────── physical counts ─────────────────────────────

export const createCountBody = z.object({
  warehouseId: uuid,
  notes: z.string().trim().max(500).optional(),
});
export const listCountsQuery = pageQuery.extend({
  propertyId: uuid,
  warehouseId: uuid.optional(),
  status: z.enum(['DRAFT', 'IN_PROGRESS', 'VALIDATED', 'CANCELLED']).optional(),
});
export const countLinesBody = z.object({
  lines: z
    .array(z.object({ itemId: uuid, countedQty: qtyOrZero }))
    .min(1)
    .max(1000),
});

// ───────────────────────────── minibar ─────────────────────────────

const templateItem = z.object({
  itemId: uuid,
  /** Standard quantity stocked in the fridge. */
  qty: z.number().int().min(1).max(100),
  /** Price per unit billed to the guest (minor units); defaults to the item sale price. */
  price: money.optional(),
  taxId: uuid.nullable().optional(),
});
export const templateBody = z.object({
  propertyId: uuid,
  roomTypeId: uuid.nullable().optional(),
  name: text(100),
  items: z.array(templateItem).min(1).max(40),
});
export const updateTemplateBody = z
  .object({
    roomTypeId: uuid.nullable(),
    name: text(100),
    items: z.array(templateItem).min(1).max(40),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export const templatesQuery = z.object({ propertyId: uuid });
export const minibarRoomsQuery = z.object({ propertyId: uuid });
export const minibarCountBody = z.object({
  roomId: uuid,
  /** Quantity still in the fridge, per item of the standard composition. */
  lines: z.array(z.object({ itemId: uuid, remaining: z.number().int().min(0).max(100) })).min(1),
});
export const minibarCountsQuery = pageQuery.extend({
  propertyId: uuid,
  roomId: uuid.optional(),
  from: dayString.optional(),
  to: dayString.optional(),
});

// ───────────────────────────── reports ─────────────────────────────

export const periodQuery = z.object({
  propertyId: uuid,
  from: dayString,
  to: dayString,
  warehouseId: uuid.optional(),
});
export const valuationQuery = z.object({ propertyId: uuid });
export const foodCostQuery = z.object({
  propertyId: uuid,
  outletId: uuid.optional(),
  from: dayString.optional(),
  to: dayString.optional(),
});
