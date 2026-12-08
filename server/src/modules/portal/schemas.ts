import { z } from 'zod';
import { dayString, uuid } from '../property/common.js';
import { DEPOSIT_METHODS } from './settings.js';

const locale = z.enum(['fr', 'en']);
const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 ()-]{5,19}$/, 'Invalid phone number');
const email = z.string().trim().toLowerCase().email().max(254);
const name = z.string().trim().min(1).max(80);

const datesRefine = <T extends { arrival: string; departure: string }>(
  v: T,
  c: z.core.$RefinementCtx,
) => {
  if (v.departure <= v.arrival)
    c.addIssue({ code: 'custom', path: ['departure'], message: 'Departure must be after arrival' });
  else if ((Date.parse(v.departure) - Date.parse(v.arrival)) / 86_400_000 > 60)
    c.addIssue({ code: 'custom', path: ['departure'], message: 'At most 60 nights online' });
};

export const siteQuery = z.object({
  propertyId: uuid.optional(),
  locale: locale.default('fr'),
});

export const siteAvailabilityQuery = z
  .object({
    propertyId: uuid.optional(),
    arrival: dayString,
    departure: dayString,
    adults: z.coerce.number().int().min(1).max(20).default(2),
    children: z.coerce.number().int().min(0).max(20).default(0),
    locale: locale.default('fr'),
  })
  .superRefine(datesRefine);

export const bookingQuoteQuery = z
  .object({
    propertyId: uuid.optional(),
    arrival: dayString,
    departure: dayString,
    adults: z.coerce.number().int().min(1).max(20).default(2),
    children: z.coerce.number().int().min(0).max(20).default(0),
    roomTypeId: uuid,
    ratePlanId: uuid.optional(),
    /** Comma-separated service codes. */
    extras: z
      .string()
      .max(700)
      .default('')
      .transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean))
      .pipe(z.array(z.string().regex(/^[A-Z0-9_]{2,30}$/)).max(20)),
    locale: locale.default('fr'),
  })
  .superRefine(datesRefine);

export const photoParams = z.object({ id: uuid });

export const depositInput = z.object({
  method: z.enum(DEPOSIT_METHODS),
  /** Mobile-money transaction id or bank transfer reference. */
  reference: z.string().trim().min(3).max(100),
  attachmentFileId: uuid.optional(),
  /** Only when the tenant policy has no deposit percentage; the server computes it otherwise. */
  amount: z.number().int().positive().optional(),
});

const paymentChoice = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('AT_HOTEL') }),
  z.object({ mode: z.literal('DEPOSIT'), deposit: depositInput }),
]);

export const bookingBody = z
  .object({
    propertyId: uuid.optional(),
    arrival: dayString,
    departure: dayString,
    rooms: z
      .array(
        z.object({
          roomTypeId: uuid,
          /** Optional: must be a public rate plan; the cheapest one is taken otherwise. */
          ratePlanId: uuid.optional(),
          adults: z.number().int().min(1).max(20),
          children: z.number().int().min(0).max(20).default(0),
        }),
      )
      .min(1)
      .max(5),
    /** Guest checkout: mandatory without a signed-in account. */
    guest: z.object({ firstName: name, lastName: name, email, phone: phone.optional() }).optional(),
    extras: z.array(z.string().regex(/^[A-Z0-9_]{2,30}$/)).max(20).default([]),
    notes: z.string().trim().max(1000).optional(),
    payment: paymentChoice,
    locale: locale.default('fr'),
    captchaToken: z.string().max(2000).optional(),
    /** Honeypot: must stay empty. */
    website: z.string().max(200).optional(),
  })
  .superRefine(datesRefine);

export const requestBody = z
  .object({
    propertyId: uuid.optional(),
    arrival: dayString,
    departure: dayString,
    adults: z.number().int().min(1).max(20).default(2),
    children: z.number().int().min(0).max(20).default(0),
    firstName: name,
    lastName: name,
    email,
    phone: phone.optional(),
    message: z.string().trim().max(1500).optional(),
    locale: locale.default('fr'),
    captchaToken: z.string().max(2000).optional(),
    website: z.string().max(200).optional(),
  })
  .superRefine(datesRefine);

export const idParams = z.object({ id: uuid });

export const declareDepositBody = depositInput;

export const modifyBody = z
  .object({
    arrival: dayString.optional(),
    departure: dayString.optional(),
    adults: z.number().int().min(1).max(20).optional(),
    children: z.number().int().min(0).max(20).optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Nothing to change');

export const quoteModifyQuery = z.object({
  arrival: dayString.optional(),
  departure: dayString.optional(),
  adults: z.coerce.number().int().min(1).max(20).optional(),
  children: z.coerce.number().int().min(0).max(20).optional(),
});

export const cancelPortalBody = z.object({
  note: z.string().trim().max(500).optional(),
  /** The guest accepted the penalty shown by the preview (must equal the server computation). */
  acceptPenalty: z.number().int().min(0).optional(),
});

export const guestRequestBody = z.object({
  type: z.enum(['ROOM_SERVICE', 'AMENITY', 'MAINTENANCE', 'OTHER']),
  details: z.string().trim().min(2).max(1000),
  /** ROOM_SERVICE: menu items of the room-service outlet (the order is created for the room). */
  items: z
    .array(z.object({ menuItemId: uuid, qty: z.number().int().min(1).max(20) }))
    .max(30)
    .optional(),
  outletId: uuid.optional(),
  /** The guest saw the allergy alert and still orders (EX-44). */
  acknowledgeAllergies: z.boolean().default(false),
});

export const tableBookingBody = z.object({
  outletId: uuid,
  partySize: z.number().int().min(1).max(20),
  startAt: z.string().datetime({ offset: true }),
  notes: z.string().trim().max(300).optional(),
});
export const tableAvailabilityQuery = z.object({
  outletId: uuid,
  date: dayString,
  partySize: z.coerce.number().int().min(1).max(20).default(2),
});

export const spaAvailabilityQuery = z.object({
  serviceId: uuid,
  date: dayString,
});
export const spaBookingBody = z.object({
  serviceId: uuid,
  startAt: z.string().datetime({ offset: true }),
  notes: z.string().trim().max(500).optional(),
  acknowledgeAlerts: z.boolean().default(false),
});

export const activitySlotsQuery = z.object({
  from: dayString,
  to: dayString,
  activityId: uuid.optional(),
});
export const activityBookingBody = z.object({
  slotId: uuid,
  participants: z.number().int().min(1).max(20),
  notes: z.string().trim().max(500).optional(),
});

export const consentBody = z.object({
  purpose: z.enum(['MARKETING', 'PROFILING']),
  granted: z.boolean(),
});

export const deletionBody = z.object({ note: z.string().trim().max(500).optional() });

export const magicRequestBody = z.object({ email });
export const magicConsumeBody = z.object({ token: z.string().min(20).max(200) });

export const listQuery = z.object({
  scope: z.enum(['upcoming', 'past', 'all']).default('all'),
});

export const deskListQuery = z.object({
  status: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const rejectBody = z.object({ reason: z.string().trim().min(3).max(500) });
export const confirmBookingBody = z.object({ notifyGuest: z.boolean().default(true) });
export const declineBody = z.object({
  reason: z.string().trim().min(3).max(500),
  notifyGuest: z.boolean().default(true),
});
export const requestHandleBody = z.object({
  action: z.enum(['CONVERT', 'DECLINE']),
  reason: z.string().trim().max(500).optional(),
  /** CONVERT: the reservation created by the reception (phone follow-up). */
  reservationId: uuid.optional(),
});
export const guestRequestStatusBody = z.object({
  status: z.enum(['IN_PROGRESS', 'DONE', 'CANCELLED']),
});
export const dataRequestDecision = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  note: z.string().trim().max(500).optional(),
});

// ───────────────────────────── contact form (FIX-9) ─────────────────────────────

/** `POST /portal/contact`: public form of the storefront (honeypot `website`, captcha). */
export const contactBody = z.object({
  propertyId: uuid.optional(),
  name: z.string().trim().min(1).max(120),
  email,
  phone: phone.optional(),
  subject: z.string().trim().min(1).max(150),
  message: z.string().trim().min(1).max(2000),
  locale: locale.default('fr'),
  captchaToken: z.string().max(2000).optional(),
  website: z.string().max(200).optional(),
});

export const contactListQuery = z.object({
  status: z.enum(['NEW', 'HANDLED', 'ALL']).default('NEW'),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: uuid.optional(),
});
