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
  autoAnonymize: defineSetting({
    key: 'crm.retention_auto_anonymize',
    schema: z.boolean(),
    default: true,
    scopes: ['PLATFORM', 'TENANT'] as const,
    description:
      'Daily job anonymizing the guests past crm.retention_months (never with a current / future stay or a balance due); false disables it',
  }),
};
