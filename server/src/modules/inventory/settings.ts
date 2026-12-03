import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';

const scopes = ['PLATFORM', 'TENANT', 'PROPERTY'] as const;

/** Inventory settings (hierarchy PROPERTY > TENANT > PLATFORM > default). */
export const inventorySettings = {
  allowNegative: defineSetting({
    key: 'inventory.allow_negative_stock',
    schema: z.boolean(),
    default: false,
    scopes,
    description: 'Let an outgoing movement take a store below zero (default: refused)',
  }),
  autoUnavailable: defineSetting({
    key: 'inventory.menu_auto_unavailable',
    schema: z.boolean(),
    default: true,
    scopes,
    description: 'A menu item whose recipe is no longer covered by the stock becomes unavailable',
  }),
  reorderWindowDays: defineSetting({
    key: 'inventory.reorder_window_days',
    schema: z.number().int().min(1).max(365),
    default: 30,
    scopes,
    description: 'Days of consumption used for the average daily consumption (suggestions)',
  }),
  defaultLeadTimeDays: defineSetting({
    key: 'inventory.default_lead_time_days',
    schema: z.number().int().min(0).max(120),
    default: 3,
    scopes,
    description: 'Delivery delay assumed when neither the item nor its supplier gives one',
  }),
  lowStockEmail: defineSetting({
    key: 'inventory.low_stock_email',
    schema: z.boolean(),
    default: true,
    scopes,
    description: 'Also e-mail the stock managers when an item falls to its minimum',
  }),
};
