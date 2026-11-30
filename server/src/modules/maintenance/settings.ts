import { DEFAULT_MAINTENANCE_SLA_HOURS } from '@hm/shared';
import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';

const tenantOrProperty = ['PLATFORM', 'TENANT', 'PROPERTY'] as const;
const hours = z
  .number()
  .int()
  .min(1)
  .max(24 * 365);

/** Maintenance and lost & found settings (hierarchy PROPERTY > TENANT > PLATFORM > default). */
export const maintenanceSettings = {
  slaHours: defineSetting({
    key: 'maintenance.sla_hours',
    schema: z.object({ URGENT: hours, HIGH: hours, NORMAL: hours, LOW: hours }),
    default: { ...DEFAULT_MAINTENANCE_SLA_HOURS },
    scopes: tenantOrProperty,
    description: 'Processing delay of a maintenance request per priority, in hours',
  }),
  lostFoundDisposalDays: defineSetting({
    key: 'lost_found.disposal_days',
    schema: z.number().int().min(1).max(3650),
    default: 90,
    scopes: tenantOrProperty,
    description: 'Days an unclaimed found item is kept before it can be destroyed or donated',
  }),
};
