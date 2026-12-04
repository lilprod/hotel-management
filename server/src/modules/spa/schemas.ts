import { ACTIVITY_CATEGORIES, SPA_GENDERS, SPA_PRESSURES } from '@hm/shared';
import { z } from 'zod';
import { dayString, idParams, money, uuid } from '../property/common.js';

export { idParams };

const i18n = z
  .object({ fr: z.string().trim().min(1).max(160), en: z.string().trim().max(160).optional() })
  .strict();
const i18nText = z
  .object({
    fr: z.string().trim().max(2000).optional(),
    en: z.string().trim().max(2000).optional(),
  })
  .strict();
const code = z.string().trim().min(1).max(40);
const instant = z.string().datetime({ offset: true });
const gender = z.enum(SPA_GENDERS);
const reason = z.string().trim().min(3).max(300);
const hhmm = z.string().regex(/^([01]\d|2[0-4]):[0-5]\d$/, 'Expected HH:mm');

export const propertyQuery = z.object({ propertyId: uuid.optional() });
export const propertyRequired = z.object({ propertyId: uuid });

// ───────────────────────────── catalogue ─────────────────────────────

export const serviceBody = z.object({
  propertyId: uuid,
  name: i18n,
  description: i18nText.optional(),
  category: code.optional(),
  durationMin: z.number().int().min(5).max(480),
  prepMin: z.number().int().min(0).max(120).default(0),
  bufferMin: z.number().int().min(0).max(120).default(0),
  price: money,
  taxId: uuid.nullish(),
  requiredSkill: code.nullish(),
  roomTypeRequired: code.nullish(),
  preferredTherapistGender: gender.nullish(),
  allergens: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  contraindications: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  departmentCode: code.nullish(),
  recipeId: uuid.nullish(),
  sort: z.number().int().min(0).max(10_000).default(0),
  isActive: z.boolean().default(true),
});
export const serviceUpdate = serviceBody.omit({ propertyId: true }).partial().strict();
export const listServicesQuery = z.object({
  propertyId: uuid.optional(),
  active: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

export const therapistBody = z.object({
  propertyId: uuid,
  /** Existing employee, else one is created in the SPA department. */
  employeeId: uuid.optional(),
  firstName: z.string().trim().min(1).max(80).optional(),
  lastName: z.string().trim().min(1).max(80).optional(),
  gender: gender.nullish(),
  skills: z.array(code).max(20).default([]),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullish(),
  isActive: z.boolean().default(true),
  /** L10: `HR` derives the hours from the published shifts of the employee (leaves apply in both modes). */
  hoursSource: z.enum(['MANUAL', 'HR']).optional(),
});
export const therapistUpdate = therapistBody
  .omit({ propertyId: true, employeeId: true })
  .partial()
  .strict();

export const hoursBody = z.object({
  /** Weekly plan replacing the current one. */
  hours: z
    .array(
      z
        .object({ weekday: z.number().int().min(0).max(6), start: hhmm, end: hhmm })
        .refine((h) => h.end > h.start, { message: 'end must be after start', path: ['end'] }),
    )
    .max(42),
});

export const roomBody = z.object({
  propertyId: uuid,
  name: z.string().trim().min(1).max(80),
  capabilities: z.array(code).max(20).default([]),
  sort: z.number().int().min(0).max(10_000).default(0),
  isActive: z.boolean().default(true),
});
export const roomUpdate = roomBody.omit({ propertyId: true }).partial().strict();

export const unavailabilityBody = z
  .object({
    propertyId: uuid,
    kind: z.enum(['ABSENCE', 'MAINTENANCE', 'CLOSURE']),
    therapistId: uuid.nullish(),
    treatmentRoomId: uuid.nullish(),
    startAt: instant,
    endAt: instant,
    reason: z.string().trim().max(200).optional(),
  })
  .refine((v) => v.endAt > v.startAt, { message: 'endAt must be after startAt', path: ['endAt'] });
export const unavailabilityQuery = z.object({
  propertyId: uuid,
  from: dayString,
  to: dayString,
});

// ───────────────────────────── availability & appointments ─────────────────────────────

export const availabilityQuery = z.object({
  propertyId: uuid,
  serviceId: uuid,
  date: dayString,
  gender: gender.optional(),
  strictGender: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  therapistId: uuid.optional(),
  roomId: uuid.optional(),
  /** Appointment being moved (its own range is ignored). */
  excludeAppointmentId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const preferences = z
  .object({
    gender: gender.optional(),
    pressure: z.enum(SPA_PRESSURES).optional(),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

export const appointmentBody = z.object({
  propertyId: uuid,
  serviceId: uuid,
  guestId: uuid,
  startAt: instant,
  /** Picked from the proposals; otherwise the best free pair is chosen. */
  therapistId: uuid.optional(),
  treatmentRoomId: uuid.optional(),
  /** Resident: the in-house stay (charge to room); found automatically when omitted. */
  stayId: uuid.nullish(),
  preferences: preferences.optional(),
  notes: z.string().trim().max(1000).optional(),
  /** Package right used by the appointment (OP-63). */
  packageEntitlementId: uuid.optional(),
  /** EX-44: required to book despite an allergy / contra-indication alert. */
  acknowledgeAlerts: z.boolean().default(false),
});

export const moveBody = z.object({
  startAt: instant,
  therapistId: uuid.optional(),
  treatmentRoomId: uuid.nullish(),
});

export const listAppointmentsQuery = z.object({
  propertyId: uuid,
  from: dayString,
  to: dayString,
  therapistId: uuid.optional(),
  guestId: uuid.optional(),
  status: z
    .enum(['BOOKED', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW'])
    .optional(),
});

export const statusBody = z.object({ status: z.enum(['CONFIRMED', 'IN_PROGRESS', 'COMPLETED']) });
export const cancelBody = z.object({
  reason,
  /** Manager decision: no late-cancellation fee. */
  waiveFee: z.boolean().default(false),
});
export const noShowBody = z.object({ waiveFee: z.boolean().default(false) });
export const reverseBody = z.object({ reason });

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
  /** Issues an invoice (loyalty points are earned on invoices). */
  invoice: z.boolean().default(false),
});
export const roomChargeBody = z.object({ stayId: uuid.optional() });

export const recordBody = z.object({
  therapistNotes: z.string().trim().max(4000).nullish(),
  contraindications: z.string().trim().max(2000).nullish(),
});
export const recordsQuery = z.object({ guestId: uuid });

// ───────────────────────────── packages ─────────────────────────────

const component = z.object({
  type: z.enum(['ROOM_NIGHT', 'SPA', 'MEAL', 'ACTIVITY']),
  /** Spa service / activity referenced by the component (nights: the package room type). */
  refId: uuid.nullish(),
  qty: z.number().int().min(1).max(60),
  /** Share of the package price, as a fraction (0.6 = 60 %); the shares add up to 1. */
  revenueShare: z.number().min(0).max(1),
  label: z.string().trim().max(120).optional(),
});
export const packageBody = z.object({
  propertyId: uuid,
  code: code.optional(),
  name: i18n,
  description: i18nText.optional(),
  price: money,
  roomTypeId: uuid,
  ratePlanId: uuid,
  validFrom: dayString.nullish(),
  validTo: dayString.nullish(),
  isActive: z.boolean().default(true),
  components: z.array(component).min(1).max(12),
});
export const packageUpdate = packageBody.omit({ propertyId: true }).partial().strict();

export const packageBookBody = z.object({
  guestId: uuid,
  arrival: dayString,
  adults: z.number().int().min(1).max(10).default(2),
  children: z.number().int().min(0).max(10).default(0),
  notes: z.string().trim().max(1000).optional(),
  notifyGuest: z.boolean().default(false),
});
export const packageCancelBody = z.object({
  reason,
  /** Cancellation reason code of the reservation (lookup `cancel_reason`). */
  reasonCode: z.string().trim().min(1).max(60),
});
export const packageBookingsQuery = z.object({
  propertyId: uuid,
  guestId: uuid.optional(),
  status: z.enum(['BOOKED', 'CANCELLED']).optional(),
});

// ───────────────────────────── activities ─────────────────────────────

export const activityBody = z.object({
  propertyId: uuid,
  name: i18n,
  description: i18nText.optional(),
  category: z.enum(ACTIVITY_CATEGORIES).default('OTHER'),
  pricePerPerson: money,
  capacity: z.number().int().min(1).max(500),
  durationMin: z.number().int().min(5).max(1440).optional(),
  guideEmployeeId: uuid.nullish(),
  taxId: uuid.nullish(),
  meetingPoint: z.string().trim().max(200).nullish(),
  minAge: z.number().int().min(0).max(99).nullish(),
  isActive: z.boolean().default(true),
});
export const activityUpdate = activityBody.omit({ propertyId: true }).partial().strict();

export const slotBody = z
  .object({
    startAt: instant,
    endAt: instant.optional(),
    capacity: z.number().int().min(1).max(500).optional(),
    guideEmployeeId: uuid.nullish(),
    notes: z.string().trim().max(300).optional(),
  })
  .refine((v) => !v.endAt || v.endAt > v.startAt, { message: 'endAt must be after startAt' });
export const slotUpdate = z
  .object({
    capacity: z.number().int().min(1).max(500).optional(),
    guideEmployeeId: uuid.nullish(),
    notes: z.string().trim().max(300).nullish(),
    isCancelled: z.boolean().optional(),
  })
  .strict();
export const slotsQuery = z.object({
  propertyId: uuid,
  from: dayString,
  to: dayString,
  activityId: uuid.optional(),
});

export const bookingBody = z.object({
  slotId: uuid,
  guestId: uuid,
  participants: z.number().int().min(1).max(100),
  participantNames: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  stayId: uuid.nullish(),
  packageEntitlementId: uuid.optional(),
  notes: z.string().trim().max(500).optional(),
});
export const bookingsQuery = z.object({
  propertyId: uuid,
  slotId: uuid.optional(),
  guestId: uuid.optional(),
  from: dayString.optional(),
  to: dayString.optional(),
});
export const bookingCancelBody = z.object({ reason });

// ───────────────────────────── reports ─────────────────────────────

export const reportQuery = z
  .object({ propertyId: uuid, from: dayString, to: dayString })
  .refine((v) => v.to >= v.from, { message: 'to must not precede from', path: ['to'] });

export const planningQuery = z.object({
  propertyId: uuid,
  date: dayString,
});
