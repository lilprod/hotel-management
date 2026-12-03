import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';

const scopes = ['PLATFORM', 'TENANT', 'PROPERTY'] as const;

/** Spa & activities settings (hierarchy PROPERTY > TENANT > PLATFORM > default). */
export const spaSettings = {
  slotStepMin: defineSetting({
    key: 'spa.slot_step_min',
    schema: z.number().int().min(5).max(120),
    default: 15,
    scopes,
    description: 'Grid of the proposed start times, in minutes',
  }),
  freeCancellationHours: defineSetting({
    key: 'spa.free_cancellation_hours',
    schema: z.number().int().min(0).max(720),
    default: 24,
    scopes,
    description: 'An appointment cancelled at least this many hours ahead costs nothing',
  }),
  lateCancellationFeePercent: defineSetting({
    key: 'spa.late_cancellation_fee_percent',
    schema: z.number().int().min(0).max(100),
    default: 50,
    scopes,
    description: 'Fee of a late cancellation, in percent of the treatment price',
  }),
  noShowFeePercent: defineSetting({
    key: 'spa.no_show_fee_percent',
    schema: z.number().int().min(0).max(100),
    default: 100,
    scopes,
    description: 'Fee of a no-show, in percent of the treatment price',
  }),
  reminderHours: defineSetting({
    key: 'spa.reminder_hours',
    schema: z.number().int().min(1).max(72),
    default: 24,
    scopes,
    description: 'Hours before the appointment when the client reminder is sent',
  }),
  reminderChannels: defineSetting({
    key: 'spa.reminder_channels',
    schema: z.array(z.enum(['email', 'sms', 'whatsapp'])).max(3),
    default: ['email', 'sms'] as ('email' | 'sms' | 'whatsapp')[],
    scopes,
    description: 'Channels of the spa appointment reminder',
  }),
  activityFreeCancellationHours: defineSetting({
    key: 'activities.free_cancellation_hours',
    schema: z.number().int().min(0).max(720),
    default: 24,
    scopes,
    description: 'An activity booking cancelled at least this many hours ahead costs nothing',
  }),
  activityLateCancellationFeePercent: defineSetting({
    key: 'activities.late_cancellation_fee_percent',
    schema: z.number().int().min(0).max(100),
    default: 100,
    scopes,
    description: 'Fee of a late activity cancellation, in percent of the booking amount',
  }),
};
