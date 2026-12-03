import { ALLERGENS, DIETARY_TAGS, OUTLET_TYPES, RESIDENT_PRIORITY_MODES } from '@hm/shared';
import { z } from 'zod';
import { dayString, idParams, money, uuid } from '../property/common.js';

export { idParams };

const name = z.string().trim().min(1).max(120);
const reason = z.string().trim().min(3).max(200);
const i18n = z
  .object({ fr: z.string().trim().min(1).max(200), en: z.string().trim().max(200).optional() })
  .strict();
const timeRange = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM-HH:MM');

// ───────────────────────────── outlets ─────────────────────────────

export const kitchenConfigSchema = z
  .object({
    stations: z
      .array(
        z.object({
          code: z.string().regex(/^[A-Z][A-Z0-9_]{0,19}$/),
          name,
          printer: z.string().trim().max(120).optional(),
        }),
      )
      .max(10)
      .default([]),
    /** The outlet uses the kitchen screen (otherwise tickets only). */
    screen: z.boolean().default(true),
    printer: z.string().trim().max(120).optional(),
  })
  .refine((c) => new Set(c.stations.map((s) => s.code)).size === c.stations.length, {
    message: 'Duplicate station code',
  });
export type KitchenConfig = z.infer<typeof kitchenConfigSchema>;

export const residentPrioritySchema = z.object({
  mode: z.enum(RESIDENT_PRIORITY_MODES).default('NONE'),
  /** ADVANCE_WINDOW: how far ahead residents may book, and the public. */
  residentAdvanceDays: z.number().int().min(0).max(365).default(30),
  publicAdvanceDays: z.number().int().min(0).max(365).default(7),
  /** QUOTA: share of the covers of a slot kept for residents until `quotaReleaseMinutes` before it. */
  quotaPercent: z.number().int().min(0).max(100).default(30),
  quotaReleaseMinutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60)
    .default(120),
});

export const reservationConfigSchema = z.object({
  slotMinutes: z.number().int().min(15).max(480).default(90),
  maxCoversPerSlot: z.number().int().min(1).max(10_000).nullable().default(null),
  residentPriority: residentPrioritySchema.default({
    mode: 'NONE',
    residentAdvanceDays: 30,
    publicAdvanceDays: 7,
    quotaPercent: 30,
    quotaReleaseMinutes: 120,
  }),
});
export type ReservationConfig = z.infer<typeof reservationConfigSchema>;

const openingHours = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,29}$/i), timeRange);

export const createOutletBody = z.object({
  propertyId: uuid,
  type: z.enum(OUTLET_TYPES),
  name,
  departmentId: uuid.nullish(),
  openingHours: openingHours.nullish(),
  kitchenConfig: kitchenConfigSchema.nullish(),
  reservationConfig: reservationConfigSchema.nullish(),
});
export const updateOutletBody = z
  .object({
    name: name.optional(),
    departmentId: uuid.nullable().optional(),
    openingHours: openingHours.nullable().optional(),
    kitchenConfig: kitchenConfigSchema.nullable().optional(),
    reservationConfig: reservationConfigSchema.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Nothing to update');
export const listOutletsQuery = z.object({
  propertyId: uuid.optional(),
  includeInactive: z.enum(['true', 'false']).default('false'),
});

// ───────────────────────────── tables ─────────────────────────────

const shape = z.enum(['SQUARE', 'ROUND', 'RECT']);
export const createTableBody = z.object({
  number: z.string().trim().min(1).max(20),
  zone: z.string().trim().min(1).max(60).nullish(),
  capacity: z.number().int().min(1).max(60),
  posX: z.number().int().min(0).max(5000).nullish(),
  posY: z.number().int().min(0).max(5000).nullish(),
  shape: shape.nullish(),
});
export const updateTableBody = z
  .object({
    number: z.string().trim().min(1).max(20).optional(),
    zone: z.string().trim().min(1).max(60).nullable().optional(),
    capacity: z.number().int().min(1).max(60).optional(),
    posX: z.number().int().min(0).max(5000).nullable().optional(),
    posY: z.number().int().min(0).max(5000).nullable().optional(),
    shape: shape.nullable().optional(),
    isActive: z.boolean().optional(),
    outOfService: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Nothing to update');
export const layoutBody = z.object({
  tables: z
    .array(
      z.object({
        id: uuid,
        posX: z.number().int().min(0).max(5000),
        posY: z.number().int().min(0).max(5000),
        zone: z.string().trim().min(1).max(60).nullish(),
      }),
    )
    .min(1)
    .max(300),
});
export const tableParams = z.object({ id: uuid, tableId: uuid });

// ───────────────────────────── menu ─────────────────────────────

export const modifierGroupSchema = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/),
  name,
  required: z.boolean().default(false),
  multiple: z.boolean().default(false),
  options: z
    .array(
      z.object({
        code: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/),
        name,
        priceDelta: z.number().int().min(-1_000_000).max(1_000_000).default(0),
      }),
    )
    .min(1)
    .max(30),
});
export type ModifierGroup = z.infer<typeof modifierGroupSchema>;

export const categoryBody = z.object({
  name: i18n,
  sort: z.number().int().min(0).max(10_000).default(0),
  isActive: z.boolean().default(true),
});
export const categoryPatch = categoryBody.partial();
export const categoryParams = z.object({ id: uuid, categoryId: uuid });

const menuItemFields = {
  categoryId: uuid.nullish(),
  name: i18n,
  description: i18n.nullish(),
  price: money,
  taxId: uuid.nullish(),
  departmentCode: z.string().trim().max(40).nullish(),
  station: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{0,19}$/)
    .nullish(),
  dietaryTags: z.array(z.enum(DIETARY_TAGS)).max(DIETARY_TAGS.length).default([]),
  allergens: z.array(z.enum(ALLERGENS)).max(ALLERGENS.length).default([]),
  modifierGroups: z.array(modifierGroupSchema).max(10).default([]),
  sort: z.number().int().min(0).max(10_000).default(0),
  isAvailable: z.boolean().default(true),
};
export const createItemBody = z.object(menuItemFields);
export const updateItemBody = z
  .object({
    categoryId: uuid.nullable().optional(),
    name: i18n.optional(),
    description: i18n.nullable().optional(),
    price: money.optional(),
    taxId: uuid.nullable().optional(),
    departmentCode: z.string().trim().max(40).nullable().optional(),
    station: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]{0,19}$/)
      .nullable()
      .optional(),
    dietaryTags: menuItemFields.dietaryTags.optional(),
    allergens: menuItemFields.allergens.optional(),
    modifierGroups: menuItemFields.modifierGroups.optional(),
    sort: menuItemFields.sort.optional(),
    isAvailable: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Nothing to update');
export const itemParams = z.object({ id: uuid, itemId: uuid });
export const availabilityBody = z.object({ isAvailable: z.boolean() });
export const menuQuery = z.object({
  date: dayString.optional(),
  includeInactive: z.enum(['true', 'false']).default('false'),
});

export const specialBody = z
  .object({
    menuItemId: uuid,
    fromDate: dayString,
    toDate: dayString,
    specialPrice: money,
  })
  .refine((b) => b.toDate >= b.fromDate, { message: 'toDate before fromDate', path: ['toDate'] });
export const specialParams = z.object({ id: uuid, specialId: uuid });

// ───────────────────────────── orders ─────────────────────────────

export const createOrderBody = z.object({
  outletId: uuid,
  type: z.enum(['DINE_IN', 'ROOM', 'TAKEAWAY']),
  tableId: uuid.nullish(),
  roomId: uuid.nullish(),
  guestId: uuid.nullish(),
  covers: z.number().int().min(1).max(60).nullish(),
  notes: z.string().trim().max(300).nullish(),
});
export const updateOrderBody = z
  .object({
    covers: z.number().int().min(1).max(60).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
    guestId: uuid.nullable().optional(),
    waiterId: uuid.nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Nothing to update');

export const listOrdersQuery = z.object({
  outletId: uuid.optional(),
  propertyId: uuid.optional(),
  status: z.enum(['OPEN', 'SENT', 'SERVED', 'PAID', 'CHARGED_TO_ROOM', 'VOID']).optional(),
  active: z.enum(['true', 'false']).optional(),
  tableId: uuid.optional(),
  roomId: uuid.optional(),
  businessDate: dayString.optional(),
  mine: z.enum(['true', 'false']).default('false'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: uuid.optional(),
});

export const orderLineInput = z.object({
  menuItemId: uuid,
  qty: z.number().int().min(1).max(99),
  modifiers: z
    .array(z.object({ group: z.string().max(30), code: z.string().max(30) }))
    .max(20)
    .default([]),
  note: z.string().trim().max(200).nullish(),
});
export const addItemsBody = z.object({
  items: z.array(orderLineInput).min(1).max(50),
  /** The waiter saw the allergy alert and still orders the item (EX-44). */
  acknowledgeAllergies: z.boolean().default(false),
});
export const updateItemLineBody = z
  .object({
    qty: z.number().int().min(1).max(99).optional(),
    note: z.string().trim().max(200).nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Nothing to update');
export const orderItemParams = z.object({ id: uuid, itemId: uuid });
export const sendBody = z.object({ itemIds: z.array(uuid).min(1).max(100).optional() });
export const itemStatusBody = z.object({ status: z.enum(['PREPARING', 'READY', 'SERVED']) });
export const transferBody = z.object({ tableId: uuid });
export const splitBody = z.object({
  lines: z
    .array(z.object({ itemId: uuid, qty: z.number().int().min(1).max(99) }))
    .min(1)
    .max(100),
});
export const discountBody = z
  .object({
    itemId: uuid.optional(),
    percent: z.number().int().min(1).max(100).optional(),
    amount: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
    reason,
  })
  .refine((b) => (b.percent === undefined) !== (b.amount === undefined), {
    message: 'Give either percent or amount',
    path: ['percent'],
  });
export const compBody = z.object({ reason });
export const voidBody = z.object({ reason });

export const roomChargeBody = z.object({
  /** Stay to charge when the order is not tied to a room (table order of a resident). */
  stayId: uuid.optional(),
});

const paymentLine = z.object({
  method: z.enum(['CASH', 'CARD', 'MIXX', 'MOOV_MONEY', 'BANK_TRANSFER', 'LOYALTY_POINTS']),
  amount: money.optional(),
  tenderedAmount: money.optional(),
  tenderedCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
  reference: z.string().trim().max(120).optional(),
  points: z.number().int().min(1).optional(),
  guestId: uuid.optional(),
});
export const payBody = z.object({
  payments: z.array(paymentLine).min(1).max(6),
  /** Issues an invoice for the order (loyalty points are earned on invoices). */
  invoice: z.boolean().default(false),
});
export const ticketQuery = z.object({ station: z.string().max(20).optional() });

// ───────────────────────────── kitchen ─────────────────────────────

export const kitchenQuery = z.object({
  outletId: uuid,
  station: z.string().max(20).optional(),
});

// ───────────────────────────── table reservations ─────────────────────────────

export const tableReservationBody = z.object({
  outletId: uuid,
  partySize: z.number().int().min(1).max(60),
  startAt: z.string().datetime({ offset: true }),
  guestId: uuid.nullish(),
  stayId: uuid.nullish(),
  guestName: z.string().trim().min(1).max(120).nullish(),
  phone: z.string().trim().max(40).nullish(),
  tableId: uuid.nullish(),
  notes: z.string().trim().max(300).nullish(),
});
export const updateTableReservationBody = z
  .object({
    partySize: z.number().int().min(1).max(60).optional(),
    startAt: z.string().datetime({ offset: true }).optional(),
    tableId: uuid.nullable().optional(),
    guestName: z.string().trim().min(1).max(120).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Nothing to update');
export const reservationStatusBody = z.object({
  status: z.enum(['SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW']),
  /** SEATED: opens the order on this table. */
  tableId: uuid.optional(),
});
export const listTableReservationsQuery = z.object({
  outletId: uuid,
  date: dayString,
  status: z.enum(['BOOKED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW']).optional(),
});
export const availabilityQuery = z.object({
  outletId: uuid,
  date: dayString,
  partySize: z.coerce.number().int().min(1).max(60).default(2),
  resident: z.enum(['true', 'false']).default('false'),
});

// ───────────────────────────── reports ─────────────────────────────

export const salesQuery = z.object({
  propertyId: uuid,
  outletId: uuid.optional(),
  from: dayString,
  to: dayString,
});
