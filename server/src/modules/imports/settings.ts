import { z } from 'zod';
import { defineSetting } from '../../core/settings.js';

/** Limits of the import assistant (EX-20). */
export const importSettings = {
  maxRows: defineSetting({
    key: 'imports.max_rows',
    schema: z.number().int().min(10).max(20_000),
    default: 5000,
    scopes: ['PLATFORM', 'TENANT'] as const,
    description: 'Maximum number of data rows of an import file',
  }),
  maxFileBytes: defineSetting({
    key: 'imports.max_file_bytes',
    schema: z.number().int().min(10_000).max(10 * 1024 * 1024),
    default: 5 * 1024 * 1024,
    scopes: ['PLATFORM', 'TENANT'] as const,
    description: 'Maximum size of an import file, in bytes',
  }),
  batchSize: defineSetting({
    key: 'imports.batch_size',
    schema: z.number().int().min(1).max(500),
    default: 100,
    scopes: ['PLATFORM', 'TENANT'] as const,
    description: 'Rows per batch (checkpoint and progress unit) when the run does not choose',
  }),
  retentionDays: defineSetting({
    key: 'imports.retention_days',
    schema: z.number().int().min(1).max(365),
    default: 30,
    scopes: ['PLATFORM', 'TENANT'] as const,
    description:
      'Days after which the cell values of a finished import are erased (personal data); the report counters stay in the history',
  }),
};
