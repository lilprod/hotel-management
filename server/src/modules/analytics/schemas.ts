import { z } from 'zod';
import { FORECAST_HORIZONS, REPORT_FORMATS, REPORT_FREQUENCIES, REPORT_KEYS } from '@hm/shared';
import { dayString, idParams, uuid } from '../property/common.js';

export { idParams };

const locale = z.enum(['fr', 'en']).optional();

export const dashboardQuery = z.object({ propertyId: uuid.optional() });

export const periodQuery = z.object({ propertyId: uuid, from: dayString, to: dayString });

export const forecastQuery = z.object({
  propertyId: uuid.optional(),
  horizon: z.coerce
    .number()
    .int()
    .refine((h) => (FORECAST_HORIZONS as readonly number[]).includes(h), 'Expected 30, 60 or 90')
    .default(90),
});

export const reportKeyParams = z.object({
  key: z.string().refine((k) => REPORT_KEYS.includes(k), 'Unknown report'),
});

export const reportQuery = z.object({
  propertyId: uuid.optional(),
  from: dayString.optional(),
  to: dayString.optional(),
  locale,
});

export const exportQuery = reportQuery.extend({
  format: z.enum(REPORT_FORMATS),
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM');

const scheduleShape = {
  name: z.string().trim().min(1).max(120),
  reportKey: z.string().refine((k) => REPORT_KEYS.includes(k), 'Unknown report'),
  propertyId: uuid,
  frequency: z.enum(REPORT_FREQUENCIES),
  /** ISO weekday, 1 = Monday. */
  weekday: z.number().int().min(1).max(7).optional(),
  /** Day of the month, 1 to 28. */
  monthDay: z.number().int().min(1).max(28).optional(),
  sendTime: hhmm.default('07:00'),
  formats: z.array(z.enum(REPORT_FORMATS)).min(1).max(3),
  locale: z.enum(['fr', 'en']).default('fr'),
  recipientUserIds: z.array(uuid).min(1).max(20),
  isActive: z.boolean().default(true),
};

function frequencyRules(
  v: {
    frequency?: string | undefined;
    weekday?: number | undefined;
    monthDay?: number | undefined;
  },
  ctx: z.RefinementCtx,
) {
  if (v.frequency === 'WEEKLY' && v.weekday === undefined)
    ctx.addIssue({ code: 'custom', path: ['weekday'], message: 'weekday is required' });
  if (v.frequency === 'MONTHLY' && v.monthDay === undefined)
    ctx.addIssue({ code: 'custom', path: ['monthDay'], message: 'monthDay is required' });
}

export const scheduleBody = z.object(scheduleShape).superRefine(frequencyRules);

export const scheduleUpdate = z.object(scheduleShape).partial().superRefine(frequencyRules);

export const deliveriesQuery = z.object({
  scheduleId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const fileParams = z.object({ id: uuid, fileId: uuid });
