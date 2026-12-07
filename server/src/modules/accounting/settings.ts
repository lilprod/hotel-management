import { accounting } from '@hm/database';
import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';

const scopes = ['PLATFORM', 'TENANT', 'PROPERTY'] as const;
const journal = z.string().regex(/^[A-Z0-9]{1,8}$/);

/** Accounting parameters (L22a, EX-50); frozen in each closing. */
export const accountingSettings = {
  recognition: defineSetting({
    key: 'accounting.revenue_recognition',
    schema: z.enum(['AUDIT', 'INVOICE']),
    default: 'AUDIT' as 'AUDIT' | 'INVOICE',
    scopes,
    description:
      'Revenue in the sales journal: AUDIT = nightly « main courante » (4111 in house, default), INVOICE = at invoicing',
  }),
  journals: defineSetting({
    key: 'accounting.journals',
    schema: z.object({ sales: journal, purchases: journal, misc: journal }),
    default: { ...accounting.DEFAULT_JOURNALS } as {
      sales: string;
      purchases: string;
      misc: string;
    },
    scopes,
    description:
      'Journal codes of sales, purchases and miscellaneous operations (treasury journals are on the accounts)',
  }),
  propertyCode: defineSetting({
    key: 'accounting.property_code',
    schema: z
      .string()
      .regex(/^[A-Z0-9]{1,10}$/)
      .nullable(),
    default: null as string | null,
    scopes: ['PROPERTY'] as const,
    description: 'Analytic code of the property (default: initials of its name)',
  }),
};
