import { accounting } from '@hm/database';
import { z } from 'zod';
import { uuid } from '../property/common.js';

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM');
const journalCode = z.string().regex(/^[A-Z0-9]{1,8}$/);
const mappingKind = z.enum(['DEPARTMENT', 'PAYMENT_METHOD', 'TAX', 'COMPANY', 'SUPPLIER', 'OTHER']);

export const propertyQuery = z.object({ propertyId: uuid });
export const monthQuery = z.object({ propertyId: uuid, month });
export const idParams = z.object({ id: uuid });

export const accountBody = z.object({
  code: z
    .string()
    .regex(/^[0-9][0-9A-Za-z]{1,19}$/, 'SYSCOHADA account number (class digit first)'),
  name: z.string().trim().min(2).max(120),
  journalCode: journalCode.nullish(),
  toConfirm: z.boolean().optional(),
  description: z.string().trim().max(300).nullish(),
});

export const accountPatch = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  journalCode: journalCode.nullable().optional(),
  toConfirm: z.boolean().optional(),
  description: z.string().trim().max(300).nullable().optional(),
  isActive: z.boolean().optional(),
});

export const mappingsQuery = z.object({ propertyId: uuid, month: month.optional() });

export const mappingBody = z.object({
  /** null / absent: tenant level (every property); a property id: override for that property. */
  propertyId: uuid.nullish(),
  kind: mappingKind,
  key: z.string().trim().min(1).max(64),
  accountId: uuid,
  auxiliary: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z]{1,20}$/)
    .nullish(),
});

export const mappingDelete = z.object({
  propertyId: uuid.nullish(),
  kind: mappingKind,
  key: z.string().trim().min(1).max(64),
});

export const entriesQuery = z.object({
  propertyId: uuid,
  month,
  journal: journalCode.optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

export const exportBody = z.object({
  propertyId: uuid,
  month,
  journals: z.array(journalCode).max(20).optional(),
  profile: z.enum(accounting.EXPORT_PROFILES).default('GENERIC'),
  format: z.enum(['CSV', 'XLSX']).default('CSV'),
});

export const exportsQuery = z.object({
  propertyId: uuid,
  month: month.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const previewQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const closeBody = z.object({ propertyId: uuid, month });
export const reopenBody = z.object({
  propertyId: uuid,
  month,
  reason: z.string().trim().min(10).max(500),
});
