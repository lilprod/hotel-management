import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';

const tenantOrProperty = ['PLATFORM', 'TENANT', 'PROPERTY'] as const;

/** Housekeeping settings (hierarchy PROPERTY > TENANT > PLATFORM > default). */
export const housekeepingSettings = {
  requireInspection: defineSetting({
    key: 'housekeeping.require_inspection',
    schema: z.boolean(),
    default: false,
    scopes: tenantOrProperty,
    description: 'A room is ready for an arrival only once INSPECTED (otherwise CLEAN is enough)',
  }),
  checkoutMinutes: defineSetting({
    key: 'housekeeping.checkout_minutes',
    schema: z.number().int().min(1).max(600),
    default: 35,
    scopes: tenantOrProperty,
    description: 'Estimated cleaning time of a departure room, in minutes (plan generation)',
  }),
  stayoverMinutes: defineSetting({
    key: 'housekeeping.stayover_minutes',
    schema: z.number().int().min(1).max(600),
    default: 15,
    scopes: tenantOrProperty,
    description: 'Estimated service time of an occupied (stay-over) room, in minutes',
  }),
  stayoverService: defineSetting({
    key: 'housekeeping.stayover_service',
    schema: z.boolean(),
    default: true,
    scopes: tenantOrProperty,
    description: 'Include occupied rooms (daily service) in the generated plan',
  }),
  maxMinutesPerAgent: defineSetting({
    key: 'housekeeping.max_minutes_per_agent',
    schema: z.number().int().min(0).max(1440),
    default: 480,
    scopes: tenantOrProperty,
    description: 'Workload ceiling per agent and day in minutes (0 = no ceiling)',
  }),
};
