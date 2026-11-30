import { MAINTENANCE_PRIORITIES, PREVENTIVE_FREQUENCY_TYPES } from '@hm/shared';
import { z } from 'zod';
import { dayString, idParams, money, pageQuery, uuid } from '../property/common.js';

export { idParams };

/** Query-string boolean (`true` / `false` / `1` / `0`). */
export const boolQuery = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

export const prioritySchema = z.enum(MAINTENANCE_PRIORITIES);
export const REQUEST_STATUSES = [
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'ON_HOLD',
  'RESOLVED',
  'CLOSED',
  'CANCELLED',
] as const;
export const requestStatusSchema = z.enum(REQUEST_STATUSES);
export const sourceSchema = z.enum(['STAFF', 'GUEST', 'AUTO', 'PREVENTIVE']);
export const workOrderStatusSchema = z.enum(['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED']);

// ───────────────────────────── requests ─────────────────────────────

export const createRequestBody = z
  .object({
    propertyId: uuid,
    roomId: uuid.optional(),
    assetId: uuid.optional(),
    /** Free zone (lobby, pool, corridor 2nd floor…) when neither room nor equipment fits. */
    location: z.string().trim().min(1).max(200).optional(),
    title: z.string().trim().min(2).max(200),
    description: z.string().trim().max(4000).optional(),
    priority: prioritySchema.default('NORMAL'),
  })
  .refine((v) => v.roomId || v.assetId || v.location, {
    path: ['roomId'],
    message: 'A room, an equipment or a location is required',
  });

export const updateRequestBody = z
  .object({
    title: z.string().trim().min(2).max(200),
    description: z.string().trim().max(4000).nullable(),
    location: z.string().trim().min(1).max(200).nullable(),
    priority: prioritySchema,
    status: requestStatusSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const assignBody = z.object({ assignedToId: uuid.nullable() });

export const listRequestsQuery = pageQuery.extend({
  propertyId: uuid,
  status: requestStatusSchema.optional(),
  /** `open` = every status that still needs work. */
  scope: z.enum(['open', 'closed', 'all']).default('all'),
  priority: prioritySchema.optional(),
  roomId: uuid.optional(),
  assetId: uuid.optional(),
  assignedToId: uuid.optional(),
  mine: boolQuery.optional(),
});

export const partSchema = z.object({
  label: z.string().trim().min(1).max(200),
  quantity: z.number().int().min(1).max(100_000),
  /** Unit cost in whole currency units (XOF has no decimals). */
  unitCost: money,
  /** Stock item to consume (the stock lot hooks onto it). */
  stockItemId: uuid.optional(),
});

export const photoUrlSchema = z.object({ fileId: z.string().uuid(), url: z.string() });

export const workOrderSchema = z.object({
  id: z.string().uuid(),
  requestId: z.string().uuid(),
  requestTitle: z.string(),
  roomNumber: z.string().nullable(),
  priority: prioritySchema,
  status: workOrderStatusSchema,
  assignedToId: z.string().uuid().nullable(),
  assignedToName: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  laborMinutes: z.number().int().nullable(),
  dueAt: z.string().nullable(),
  overdue: z.boolean(),
  parts: z.array(partSchema),
  partsCost: z.number().int(),
  resolution: z.string().nullable(),
  createdAt: z.string(),
});

export const requestSchema = z.object({
  id: z.string().uuid(),
  propertyId: z.string().uuid(),
  roomId: z.string().uuid().nullable(),
  roomNumber: z.string().nullable(),
  assetId: z.string().uuid().nullable(),
  assetName: z.string().nullable(),
  location: z.string().nullable(),
  assignedToId: z.string().uuid().nullable(),
  assignedToName: z.string().nullable(),
  source: sourceSchema,
  title: z.string(),
  description: z.string().nullable(),
  priority: prioritySchema,
  status: requestStatusSchema,
  blocksRoom: z.boolean(),
  photoCount: z.number().int(),
  dueAt: z.string().nullable(),
  overdue: z.boolean(),
  resolvedAt: z.string().nullable(),
  createdAt: z.string(),
  guestRequestIds: z.array(z.string().uuid()),
});

export const requestDetailSchema = requestSchema.extend({
  workOrders: z.array(workOrderSchema),
  photos: z.array(photoUrlSchema),
});

export const requestPage = z.object({
  items: z.array(requestSchema),
  nextCursor: z.string().uuid().nullable(),
});

// ───────────────────────────── work orders ─────────────────────────────

export const createWorkOrderBody = z.object({ assignedToId: uuid.nullable().optional() });

export const completeWorkOrderBody = z.object({
  laborMinutes: z.number().int().min(0).max(100_000),
  parts: z.array(partSchema).max(100).default([]),
  resolution: z.string().trim().max(4000).optional(),
});

export const updateWorkOrderBody = z
  .object({
    assignedToId: uuid.nullable(),
    laborMinutes: z.number().int().min(0).max(100_000),
    parts: z.array(partSchema).max(100),
    resolution: z.string().trim().max(4000).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const listWorkOrdersQuery = pageQuery.extend({
  propertyId: uuid,
  status: workOrderStatusSchema.optional(),
  assignedToId: uuid.optional(),
  mine: boolQuery.optional(),
});

export const workOrderPage = z.object({
  items: z.array(workOrderSchema),
  nextCursor: z.string().uuid().nullable(),
});

// ───────────────────────────── history, assets ─────────────────────────────

export const historyQuery = z
  .object({ propertyId: uuid, roomId: uuid.optional(), assetId: uuid.optional() })
  .refine((v) => v.roomId || v.assetId, {
    path: ['roomId'],
    message: 'roomId or assetId required',
  });

export const assetSchema = z.object({
  id: z.string().uuid(),
  propertyId: z.string().uuid(),
  roomId: z.string().uuid().nullable(),
  roomNumber: z.string().nullable(),
  name: z.string(),
  category: z.string().nullable(),
  serial: z.string().nullable(),
  installDate: z.string().nullable(),
});

export const createAssetBody = z.object({
  propertyId: uuid,
  roomId: uuid.optional(),
  name: z.string().trim().min(1).max(200),
  category: z.string().trim().max(100).optional(),
  serial: z.string().trim().max(100).optional(),
  installDate: dayString.optional(),
});

export const updateAssetBody = createAssetBody
  .omit({ propertyId: true })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const listAssetsQuery = z.object({
  propertyId: uuid,
  roomId: uuid.optional(),
  q: z.string().trim().max(100).optional(),
});

// ───────────────────────────── out of service ─────────────────────────────

export const outOfServiceBody = z
  .object({
    fromDate: dayString,
    /** First night the room is sellable again (exclusive). */
    toDate: dayString,
    reason: z.enum(['MAINTENANCE', 'OUT_OF_SERVICE']).default('OUT_OF_SERVICE'),
    /** Existing request this outage belongs to; otherwise one is created from `title`. */
    requestId: uuid.optional(),
    title: z.string().trim().min(2).max(200).optional(),
    description: z.string().trim().max(4000).optional(),
    priority: prioritySchema.default('HIGH'),
    note: z.string().trim().max(1000).optional(),
  })
  .refine((v) => v.toDate > v.fromDate, {
    path: ['toDate'],
    message: 'toDate must be after fromDate',
  });

export const returnToServiceBody = z.object({
  note: z.string().trim().max(1000).optional(),
  /** Also resolve the maintenance request that caused the outage. */
  resolveRequest: z.boolean().default(false),
});

export const blockSchema = z.object({
  id: z.string().uuid(),
  roomId: z.string().uuid(),
  roomNumber: z.string(),
  fromDate: z.string(),
  toDate: z.string(),
  reason: z.enum(['MAINTENANCE', 'OUT_OF_SERVICE']),
  note: z.string().nullable(),
  requestId: z.string().uuid().nullable(),
  active: z.boolean(),
});

export const listBlocksQuery = z.object({ propertyId: uuid, roomId: uuid.optional() });
export const blockParams = z.object({ id: uuid });

// ───────────────────────────── preventive ─────────────────────────────

export const frequencySchema = z.enum(PREVENTIVE_FREQUENCY_TYPES);

export const createPlanBody = z
  .object({
    propertyId: uuid,
    assetId: uuid.optional(),
    roomId: uuid.optional(),
    title: z.string().trim().min(2).max(200),
    description: z.string().trim().max(4000).optional(),
    frequencyType: frequencySchema,
    frequencyValue: z.number().int().min(1).max(3650),
    priority: prioritySchema.default('NORMAL'),
    /** First due day; defaults to today. Ignored for OCCUPIED_NIGHTS. */
    firstDueDate: dayString.optional(),
  })
  .refine((v) => !(v.assetId && v.roomId), {
    path: ['roomId'],
    message: 'Choose a room or an equipment, not both',
  })
  .refine((v) => v.frequencyType !== 'OCCUPIED_NIGHTS' || !!v.roomId, {
    path: ['roomId'],
    message: 'An occupied-nights plan needs a room',
  });

export const updatePlanBody = z
  .object({
    title: z.string().trim().min(2).max(200),
    description: z.string().trim().max(4000).nullable(),
    frequencyType: frequencySchema,
    frequencyValue: z.number().int().min(1).max(3650),
    priority: prioritySchema,
    nextDueDate: dayString,
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const planSchema = z.object({
  id: z.string().uuid(),
  propertyId: z.string().uuid(),
  assetId: z.string().uuid().nullable(),
  assetName: z.string().nullable(),
  roomId: z.string().uuid().nullable(),
  roomNumber: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  frequencyType: frequencySchema,
  frequencyValue: z.number().int(),
  priority: prioritySchema,
  nextDueDate: z.string().nullable(),
  lastGeneratedAt: z.string().nullable(),
  isActive: z.boolean(),
});

export const listPlansQuery = z.object({ propertyId: uuid, active: boolQuery.optional() });

export const generationResultSchema = z.object({
  created: z.number().int(),
  skipped: z.number().int(),
  requestIds: z.array(z.string().uuid()),
});

export const guestRequestParams = z.object({ id: uuid });

export const technicianQuery = z.object({ propertyId: uuid });
