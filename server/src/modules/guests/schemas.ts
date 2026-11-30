import {
  COMMUNICATION_KINDS,
  CONSENT_PURPOSES,
  MANUAL_COMMUNICATION_KINDS,
  guestAlertsSchema,
  preferenceKeySchema,
  preferenceValueSchema,
} from '@hm/shared';
import { z } from 'zod';
import { dayString, idParams, pageOf, uuid } from '../property/common.js';

export { idParams };

const name = z.string().trim().min(1).max(100);
const opt = (max: number) => z.string().trim().max(max).nullish();

export const guestInput = z.object({
  firstName: name,
  lastName: name,
  gender: z.enum(['M', 'F', 'X']).nullish(),
  birthDate: dayString.nullish(),
  birthPlace: opt(120),
  nationality: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullish(),
  profession: opt(120),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9][0-9 ()-]{5,19}$/, 'Invalid phone number')
    .nullish(),
  email: z.string().trim().toLowerCase().email().max(254).nullish(),
  address: opt(300),
  idDocType: opt(40),
  /** Stored encrypted; responses only show the last 4 characters. */
  idDocNumber: z.string().trim().min(2).max(60).nullish(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  vip: z.boolean().optional(),
  notes: opt(2000),
  customFields: z.record(z.string(), z.unknown()).optional(),
});
export type GuestInput = z.infer<typeof guestInput>;

export const createGuestBody = guestInput;
export const updateGuestBody = guestInput
  .partial()
  .extend({
    isBlacklisted: z.boolean().optional(),
    /** Mandatory (OP-33) when the guest is blacklisted; cleared when the blacklist is lifted. */
    blacklistReason: z.string().trim().min(3).max(500).optional(),
  })
  .strict();

export const listGuestsQuery = z.object({
  search: z.string().trim().min(2).max(100).optional(),
  blacklisted: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  vip: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  tag: z.string().trim().min(1).max(40).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: uuid.optional(),
});

export const guestSchema = z.object({
  id: uuid,
  firstName: z.string(),
  lastName: z.string(),
  gender: z.string().nullable(),
  birthDate: z.string().nullable(),
  birthPlace: z.string().nullable(),
  nationality: z.string().nullable(),
  profession: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  address: z.string().nullable(),
  idDocType: z.string().nullable(),
  idDocNumberMasked: z.string().nullable(),
  tags: z.array(z.string()),
  isBlacklisted: z.boolean(),
  blacklistReason: z.string().nullable(),
  blacklistedAt: z.string().nullable(),
  vip: z.boolean(),
  notes: z.string().nullable(),
  customFields: z.record(z.string(), z.unknown()),
  /** EX-44 / EX-45: allergies, blacklist and VIP indicator. */
  alerts: guestAlertsSchema,
  anonymizedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type GuestDto = z.infer<typeof guestSchema>;
export const guestPage = pageOf(guestSchema);

// ───────────────────────────── CRM (L9) ─────────────────────────────

export const preferenceParams = z.object({ id: uuid, key: preferenceKeySchema });
/** `null` deletes the key. */
export const savePreferencesBody = z
  .object({
    preferences: z
      .record(preferenceKeySchema, preferenceValueSchema.nullable())
      .refine(
        (o) => Object.keys(o).length > 0 && Object.keys(o).length <= 50,
        'Between 1 and 50 keys',
      ),
  })
  .strict();
export const preferenceSchema = z.object({
  key: z.string(),
  value: z.unknown(),
  updatedAt: z.string(),
});
export const preferencesSchema = z.object({ items: z.array(preferenceSchema) });

export const communicationSchema = z.object({
  id: uuid,
  kind: z.enum(COMMUNICATION_KINDS),
  channel: z.string(),
  direction: z.enum(['INBOUND', 'OUTBOUND']),
  subject: z.string().nullable(),
  body: z.string(),
  templateCode: z.string().nullable(),
  occurredAt: z.string(),
  user: z.object({ id: uuid, name: z.string() }).nullable(),
});
export type CommunicationDto = z.infer<typeof communicationSchema>;
export const communicationPage = pageOf(communicationSchema);
export const listCommunicationsQuery = z.object({
  kind: z.enum(COMMUNICATION_KINDS).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: uuid.optional(),
});
export const addCommunicationBody = z
  .object({
    kind: z.enum(MANUAL_COMMUNICATION_KINDS),
    subject: z.string().trim().max(200).optional(),
    body: z.string().trim().min(1).max(5000),
    /** Calls only (default OUTBOUND); a special request is always INBOUND. */
    direction: z.enum(['INBOUND', 'OUTBOUND']).optional(),
    /** When it happened (default now). */
    occurredAt: z.string().datetime().optional(),
  })
  .strict();

export const consentSchema = z.object({
  id: uuid,
  purpose: z.enum(CONSENT_PURPOSES),
  granted: z.boolean(),
  at: z.string(),
  source: z.string(),
});
export const consentStateSchema = z.object({
  /** Current state per purpose (never recorded = not granted, `at` null). */
  current: z.array(
    z.object({
      purpose: z.enum(CONSENT_PURPOSES),
      granted: z.boolean(),
      at: z.string().nullable(),
      source: z.string().nullable(),
    }),
  ),
  history: z.array(consentSchema),
});
export const addConsentBody = z
  .object({
    purpose: z.enum(CONSENT_PURPOSES),
    granted: z.boolean(),
    /** Where the choice comes from: `front_desk`, `portal`, `paper_form`, `import`… */
    source: z.string().trim().min(2).max(60),
  })
  .strict();

export const staySchema = z.object({
  reservationId: uuid,
  number: z.string(),
  status: z.string(),
  role: z.enum(['BOOKER', 'GUEST']),
  arrival: z.string(),
  departure: z.string(),
  nights: z.number().int(),
  rooms: z.array(z.object({ roomType: z.string(), roomNumber: z.string().nullable() })),
  companyName: z.string().nullable(),
  currency: z.string(),
  /** Net invoiced (invoices − credit notes) on the stay's folios; 0 until the first invoice. */
  invoiced: z.number().int(),
  folios: z.array(
    z.object({
      id: uuid,
      number: z.string(),
      status: z.string(),
      balance: z.number().int(),
    }),
  ),
});
export type StayDto = z.infer<typeof staySchema>;
export const stayPage = pageOf(staySchema);
export const listStaysQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
  cursor: uuid.optional(),
});

const money = z.object({ currency: z.string(), amount: z.number().int() });
export const profileSchema = z.object({
  guest: guestSchema,
  preferences: z.array(preferenceSchema),
  stats: z.object({
    stays: z.number().int(),
    nights: z.number().int(),
    lastDeparture: z.string().nullable(),
    /** Cumulative revenue: invoices − credit notes of the stays booked by the guest, per currency. */
    revenue: z.array(money),
  }),
  stays: z.array(staySchema),
  hasMoreStays: z.boolean(),
  communications: z.array(communicationSchema),
  consents: consentStateSchema.shape.current,
  loyalty: z.array(
    z.object({
      programId: uuid,
      programName: z.string(),
      balance: z.number().int(),
      lifetimePoints: z.number().int(),
      tier: z.string().nullable(),
    }),
  ),
  hasPortalAccount: z.boolean(),
});

// ─────────────── duplicates, merge, privacy ───────────────

export const duplicatesQuery = z.object({
  guestId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export const duplicateGuest = z.object({
  id: uuid,
  firstName: z.string(),
  lastName: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  birthDate: z.string().nullable(),
  isBlacklisted: z.boolean(),
  vip: z.boolean(),
  reservations: z.number().int(),
  createdAt: z.string(),
});
export const duplicatesSchema = z.object({
  items: z.array(
    z.object({
      reasons: z.array(z.enum(['EMAIL', 'PHONE', 'NAME'])),
      score: z.number(),
      a: duplicateGuest,
      b: duplicateGuest,
    }),
  ),
});

export const MERGEABLE_FIELDS = [
  'gender',
  'birthDate',
  'birthPlace',
  'nationality',
  'profession',
  'phone',
  'email',
  'address',
  'idDocType',
  'idDocNumber',
] as const;
export const mergeBody = z
  .object({
    sourceId: uuid,
    targetId: uuid,
    /** Identity fields where the source value wins over a different target value (default: target). */
    useSource: z.array(z.enum(MERGEABLE_FIELDS)).max(MERGEABLE_FIELDS.length).optional(),
    /** Preference conflicts resolved in favour of the source (default: target; allergies are united). */
    useSourcePreferences: z.array(preferenceKeySchema).max(50).optional(),
  })
  .strict()
  .refine((b) => b.sourceId !== b.targetId, {
    message: 'Source and target must differ',
    path: ['sourceId'],
  });
export const mergeReportSchema = z.object({
  sourceId: uuid,
  targetId: uuid,
  /** Rows re-pointed per table. */
  moved: z.record(z.string(), z.number().int()),
  filledFields: z.array(z.string()),
  /** Identity fields with different values (target kept unless chosen). */
  fieldConflicts: z.array(z.object({ field: z.string(), kept: z.enum(['target', 'source']) })),
  preferences: z.object({
    moved: z.array(z.string()),
    united: z.array(z.string()),
    conflicts: z.array(z.object({ key: z.string(), kept: z.enum(['target', 'source']) })),
  }),
  loyalty: z.object({
    transferred: z.number().int(),
    summed: z.array(z.object({ programId: uuid, points: z.number().int() })),
  }),
  portalAccount: z.enum(['none', 'moved', 'kept_target', 'source_disabled']),
  blacklist: z.enum(['none', 'inherited', 'kept']),
});
export const mergeResultSchema = z.object({ guest: guestSchema, report: mergeReportSchema });
export const mergePreviewSchema = z.object({
  source: duplicateGuest,
  target: duplicateGuest,
  report: mergeReportSchema,
});

export const anonymizeBody = z
  .object({
    /** Must repeat `ANONYMIZE`: the operation is irreversible. */
    confirm: z.literal('ANONYMIZE'),
  })
  .strict();

export const retentionQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const retentionSchema = z.object({
  retentionMonths: z.number().int(),
  cutoff: z.string(),
  items: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      lastActivityAt: z.string(),
    }),
  ),
});
