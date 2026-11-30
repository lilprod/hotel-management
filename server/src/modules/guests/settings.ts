import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';

/** CRM settings (hierarchy TENANT > PLATFORM > default). */
export const crmSettings = {
  retentionMonths: defineSetting({
    key: 'crm.retention_months',
    schema: z.number().int().min(6).max(240),
    default: 36,
    scopes: ['PLATFORM', 'TENANT'] as const,
    description:
      'Personal-data retention: months after the last activity of a guest before the profile is proposed for anonymization (loi 2019-014)',
  }),
};
