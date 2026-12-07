import { z } from 'zod';
import { idParams, uuid } from '../property/common.js';
import { IMPORT_ENTITIES } from './fields.js';
import { runOptionsSchema } from './types.js';

export { idParams };

const entity = z.enum(IMPORT_ENTITIES);
const locale = z.enum(['fr', 'en']).default('fr');

/** Multipart text fields next to the file. */
export const createJobBody = z.object({
  entity,
  propertyId: uuid.optional(),
});

export const mappingSchema = z.record(z.string().min(1).max(60), z.string().min(1).max(200));

export const previewBody = z
  .object({
    mapping: mappingSchema,
    options: runOptionsSchema.partial().optional(),
    /** Saves the mapping as a reusable model of the tenant. */
    saveTemplate: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export const runBody = z.object({ dryRun: z.boolean().default(false) }).strict();

export const rowsQuery = z.object({
  status: z.enum(['ALL', 'VALID', 'INVALID', 'IMPORTED', 'FAILED', 'SKIPPED', 'WARNING']).default('ALL'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Row number after which the page starts. */
  after: z.coerce.number().int().min(0).default(0),
  locale,
});

export const localeQuery = z.object({ locale });

export const jobsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: uuid.optional(),
});

export const runsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: uuid.optional(),
  entity: entity.optional(),
});

export const templateParams = z.object({ entity });
export const templateQuery = z.object({ format: z.enum(['csv', 'xlsx']).default('csv'), locale });

export const mappingModelBody = z
  .object({ entity, name: z.string().trim().min(1).max(80), mapping: mappingSchema })
  .strict();
export const mappingModelQuery = z.object({ entity: entity.optional() });
export const mappingModelParams = z.object({ id: uuid });
