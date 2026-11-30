import { z } from 'zod';
import { currencyCode, idParams, money, pageOf, uuid } from '../property/common.js';

export { idParams };

const opt = (max: number) => z.string().trim().max(max).nullish();

export const companyContact = z.object({
  name: opt(120),
  position: opt(120),
  email: z.string().trim().toLowerCase().email().max(254).nullish(),
  phone: opt(30),
});

export const companyInput = z.object({
  name: z.string().trim().min(2).max(160),
  /** NIF (tax identification number); unique among active companies. */
  taxId: z.string().trim().min(3).max(40).nullish(),
  address: opt(300),
  contact: companyContact.nullish(),
  /** Credit ceiling of the city-ledger account, in minor units (XOF has none); null = no ceiling. */
  creditLimit: money.nullish(),
  currency: currencyCode.optional(),
  /** Negotiated rate plan (must be unrestricted or dedicated to this company). */
  ratePlanId: uuid.nullish(),
  conditions: opt(2000),
  paymentTermsDays: z.number().int().min(0).max(365).nullish(),
});
export const createCompanyBody = companyInput;
export const updateCompanyBody = companyInput.partial().strict();

export const listCompaniesQuery = z.object({
  search: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: uuid.optional(),
});

export const accountSchema = z.object({
  folioId: uuid,
  propertyId: uuid,
  number: z.string(),
  status: z.string(),
  currency: z.string(),
  balance: z.number().int(),
});

export const companySchema = z.object({
  id: uuid,
  name: z.string(),
  taxId: z.string().nullable(),
  address: z.string().nullable(),
  contact: companyContact.nullable(),
  creditLimit: z.number().int().nullable(),
  currency: z.string(),
  ratePlanId: uuid.nullable(),
  ratePlanName: z.string().nullable(),
  conditions: z.string().nullable(),
  paymentTermsDays: z.number().int().nullable(),
  /** Open balance of the city-ledger accounts (null without `city_ledger.read`). */
  balance: z.number().int().nullable(),
  createdAt: z.string(),
});
export type CompanyDto = z.infer<typeof companySchema>;
export const companyPage = pageOf(companySchema);

export const companyDetailSchema = companySchema.extend({
  reservations: z.object({ total: z.number().int(), active: z.number().int() }),
  /** City-ledger accounts (OP-96): one per property, created at the first need. */
  accounts: z.array(accountSchema).nullable(),
});

export const companyReservationSchema = z.object({
  id: uuid,
  number: z.string(),
  status: z.string(),
  propertyId: uuid,
  arrival: z.string(),
  departure: z.string(),
  rooms: z.number().int(),
  booker: z.string().nullable(),
});
export const companyReservationPage = pageOf(companyReservationSchema);
export const listCompanyReservationsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: uuid.optional(),
});
