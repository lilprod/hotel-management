import { LOST_FOUND_STATUSES } from '@hm/shared';
import { z } from 'zod';
import { dayString, idParams, pageQuery, uuid } from '../property/common.js';

export { idParams };

export const statusSchema = z.enum(LOST_FOUND_STATUSES);
export const disposalKindSchema = z.enum(['DESTROYED', 'DONATED']);
const isoDateTime = z.string().datetime({ offset: true });

export const declareBody = z.object({
  propertyId: uuid,
  roomId: uuid.optional(),
  /** Guest the item is believed to belong to (the stay's guest, when known). */
  guestId: uuid.optional(),
  description: z.string().trim().min(2).max(500),
  foundAt: isoDateTime.optional(),
  location: z.string().trim().max(200).optional(),
  storageLocation: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const updateBody = z
  .object({
    description: z.string().trim().min(2).max(500),
    location: z.string().trim().max(200).nullable(),
    storageLocation: z.string().trim().max(200).nullable(),
    notes: z.string().trim().max(2000).nullable(),
    guestId: uuid.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const claimBody = z.object({
  guestId: uuid.optional(),
  note: z.string().trim().max(1000).optional(),
});

export const returnBody = z.object({
  guestId: uuid.optional(),
  /** Who collected the item (name, ID document reference). */
  returnedTo: z.string().trim().min(2).max(200),
  note: z.string().trim().max(1000).optional(),
});

export const disposeBody = z.object({
  kind: disposalKindSchema,
  note: z.string().trim().max(1000).optional(),
  /** Dispose before the retention delay (requires `lost_found.manage`, always journaled). */
  early: z.boolean().default(false),
});

export const listQuery = pageQuery.extend({
  propertyId: uuid,
  status: statusSchema.optional(),
  guestId: uuid.optional(),
  roomId: uuid.optional(),
  q: z.string().trim().max(100).optional(),
  due: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

export const itemSchema = z.object({
  id: z.string().uuid(),
  propertyId: z.string().uuid(),
  roomId: z.string().uuid().nullable(),
  roomNumber: z.string().nullable(),
  guestId: z.string().uuid().nullable(),
  guestName: z.string().nullable(),
  description: z.string(),
  foundAt: z.string(),
  location: z.string().nullable(),
  storageLocation: z.string().nullable(),
  status: statusSchema,
  returnedAt: z.string().nullable(),
  returnedTo: z.string().nullable(),
  disposalDueAt: z.string().nullable(),
  dueForDisposal: z.boolean(),
  disposalKind: disposalKindSchema.nullable(),
  disposedAt: z.string().nullable(),
  notes: z.string().nullable(),
  photoCount: z.number().int(),
  createdAt: z.string(),
});

export const eventSchema = z.object({
  id: z.string().uuid(),
  action: z.string(),
  note: z.string().nullable(),
  userId: z.string().uuid().nullable(),
  userName: z.string().nullable(),
  at: z.string(),
});

export const itemDetailSchema = itemSchema.extend({
  journal: z.array(eventSchema),
  photos: z.array(z.object({ fileId: z.string().uuid(), url: z.string() })),
});

export const itemPage = z.object({
  items: z.array(itemSchema),
  nextCursor: z.string().uuid().nullable(),
  dueCount: z.number().int(),
});

export const photoParams = z.object({ id: uuid, fileId: uuid });
export { dayString };
