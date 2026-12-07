import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';

const scopes = ['PLATFORM', 'TENANT', 'PROPERTY'] as const;
const tenantOnly = ['PLATFORM', 'TENANT'] as const;

export const DEPOSIT_METHODS = ['MIXX', 'MOOV_MONEY', 'BANK_TRANSFER'] as const;
export type DepositMethodCode = (typeof DEPOSIT_METHODS)[number];

const i18nText = z.partialRecord(z.enum(['fr', 'en']), z.string().max(2000));

/**
 * Customer portal settings (L15). Nothing is hard-coded: deposit policy, hold duration, erasure
 * workflow and storefront texts are tenant (or property) settings, editable in the settings API.
 */
export const portalSettings = {
  depositRequired: defineSetting({
    key: 'portal.deposit_required',
    schema: z.boolean(),
    default: false,
    scopes,
    description: 'A portal booking must come with a declared deposit (otherwise payment at the hotel)',
  }),
  depositPercent: defineSetting({
    key: 'portal.deposit_percent',
    schema: z.number().int().min(0).max(100),
    default: 30,
    scopes,
    description: 'Deposit asked on a portal booking, in % of the stay total',
  }),
  depositMethods: defineSetting({
    key: 'portal.deposit_methods',
    schema: z.array(z.enum(DEPOSIT_METHODS)).max(3),
    default: [...DEPOSIT_METHODS] as DepositMethodCode[],
    scopes,
    description: 'Payment methods accepted for a declared deposit',
  }),
  depositInstructions: defineSetting({
    key: 'portal.deposit_instructions',
    schema: z.partialRecord(z.enum(DEPOSIT_METHODS), z.string().max(500)),
    default: {} as Partial<Record<DepositMethodCode, string>>,
    scopes,
    description: 'Where to send the deposit, per method (merchant number, IBAN...)',
  }),
  holdHours: defineSetting({
    key: 'portal.hold_hours',
    schema: z
      .number()
      .int()
      .min(1)
      .max(24 * 30),
    default: 24,
    scopes,
    description: 'Hours a PENDING portal booking holds its units before it expires',
  }),
  deletionMode: defineSetting({
    key: 'portal.deletion_mode',
    schema: z.enum(['manual', 'auto']),
    default: 'manual' as 'manual' | 'auto',
    scopes: tenantOnly,
    description:
      'Erasure requests: `manual` = validated by the staff, `auto` = anonymized at once when no reservation is active',
  }),
  cancelReason: defineSetting({
    key: 'portal.cancel_reason_code',
    schema: z.string().min(1).max(60),
    default: 'CHANGE_OF_PLANS',
    scopes: tenantOnly,
    description: 'Lookup code (`cancel_reason`) recorded when a guest cancels from the portal',
  }),
  declineReason: defineSetting({
    key: 'portal.decline_reason_code',
    schema: z.string().min(1).max(60),
    default: 'OTHER',
    scopes: tenantOnly,
    description: 'Lookup code (`cancel_reason`) recorded when the reception declines a portal booking',
  }),
  bookingExtras: defineSetting({
    key: 'portal.booking_extras',
    schema: z
      .array(
        z.object({
          code: z.string().regex(/^[A-Z0-9_]{2,30}$/),
          label: i18nText,
          /** Catalogue price, TTC, integer (property currency). A service without a price is not offered. */
          price: z.number().int().min(1).max(100_000_000).optional(),
          unit: z.enum(['STAY', 'PERSON', 'NIGHT', 'PERSON_NIGHT']).default('STAY'),
          /** Department of the folio line (SPA, ACT, RES, EXTRA…). */
          departmentCode: z.string().regex(/^[A-Z0-9_]{2,20}$/).default('EXTRA'),
        }),
      )
      .max(20),
    default: [] as {
      code: string;
      label: Partial<Record<'fr' | 'en', string>>;
      price?: number | undefined;
      unit?: 'STAY' | 'PERSON' | 'NIGHT' | 'PERSON_NIGHT' | undefined;
      departmentCode?: string | undefined;
    }[],
    scopes,
    description:
      'Optional services of the booking path: only the ones with a catalogue price are offered; priced by the server in the quote and posted on the folio when the booking is confirmed',
  }),
  siteIntro: defineSetting({
    key: 'portal.site_intro',
    schema: i18nText,
    default: {} as Partial<Record<'fr' | 'en', string>>,
    scopes,
    description: 'Presentation text of the storefront, per language',
  }),
  siteSpa: defineSetting({
    key: 'portal.site_spa',
    schema: i18nText,
    default: {} as Partial<Record<'fr' | 'en', string>>,
    scopes,
    description: 'Spa presentation text of the storefront (shown only with the spa feature)',
  }),
  siteRestaurant: defineSetting({
    key: 'portal.site_restaurant',
    schema: i18nText,
    default: {} as Partial<Record<'fr' | 'en', string>>,
    scopes,
    description: 'Restaurant presentation text (shown only with the restaurant feature)',
  }),
  siteActivities: defineSetting({
    key: 'portal.site_activities',
    schema: i18nText,
    default: {} as Partial<Record<'fr' | 'en', string>>,
    scopes,
    description: 'Activities presentation text (shown only with the activities feature)',
  }),
};
