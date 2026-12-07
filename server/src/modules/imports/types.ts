import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import type { RCtx } from '../reservations/context.js';
import type { ImportEntity } from './fields.js';
import type { Fail } from './normalize.js';

/** A problem found on a row: a code and its parameters, translated for display (messages.ts). */
export interface Issue {
  field: string | null;
  code: string;
  params?: Record<string, string | number> | undefined;
}

export type RowAction = 'CREATE' | 'UPDATE' | 'SKIP';
export type RowResult = 'CREATED' | 'UPDATED' | 'SKIPPED';

export interface DuplicateHit {
  id: string;
  label: string;
  reasons: string[];
}

/** What a row would do (validation, read-only) and, when it is clean, what it will write. */
export interface RowPlan {
  action: RowAction;
  /** Existing record that is updated, or matched when the row is skipped. */
  entityId: string | null;
  /** Blocking problems: the row is not imported. */
  errors: Issue[];
  warnings: Issue[];
  duplicates: DuplicateHit[];
  /** Natural key inside the file (two rows with the same key are refused). */
  key: string | null;
  /** Normalised values, as stored on the row (`mapped`). */
  values: Record<string, unknown>;
  /** Handler private data carried from `plan` to `commit`. */
  data?: unknown;
}

export interface RunOptions {
  /** Guest duplicates (L9): `SKIP` keeps the existing profile (default), `CREATE` imports anyway. */
  duplicates: 'SKIP' | 'CREATE';
  /** Existing record found by key: update it (default) or leave it untouched. */
  existing: 'UPDATE' | 'SKIP';
  /** Stock: warehouse that receives the initial stock when the row names none. */
  warehouseId?: string | undefined;
  /** Reservations: assign the room named by the row (otherwise unassigned). */
  batchSize: number;
}

export const runOptionsSchema = z.object({
  duplicates: z.enum(['SKIP', 'CREATE']).default('SKIP'),
  existing: z.enum(['UPDATE', 'SKIP']).default('UPDATE'),
  warehouseId: z.string().uuid().optional(),
  batchSize: z.number().int().min(1).max(500).default(100),
});

export interface RunInfo {
  jobId: string;
  entity: ImportEntity;
  propertyId: string | null;
  options: RunOptions;
  /** Validation only: nothing may be written (preview and simulation). */
  simulate: boolean;
}

export interface CommitResult {
  result: RowResult;
  entityId: string | null;
  warnings?: Issue[];
  /** A secondary write failed after the main record was written (e.g. a deposit). */
  errors?: Issue[];
}

export interface Handler<S = unknown> {
  entity: ImportEntity;
  /** Loads the lookups (room types, plans, ...) once per pass. */
  prepare(ctx: RCtx, run: RunInfo): Promise<S>;
  /** Read-only: parses, checks and decides. Never writes. */
  plan(ctx: RCtx, raw: Record<string, string>, st: S, run: RunInfo): Promise<RowPlan>;
  /** Writes through the business services; only called for a plan without error. */
  commit(ctx: RCtx, plan: RowPlan, st: S, run: RunInfo): Promise<CommitResult>;
}

// ───────────────────────────── helpers for handlers ─────────────────────────────

export const newPlan = (values: Record<string, unknown> = {}): RowPlan => ({
  action: 'CREATE',
  entityId: null,
  errors: [],
  warnings: [],
  duplicates: [],
  key: null,
  values,
});

export const issue = (
  field: string | null,
  code: string,
  params?: Record<string, string | number>,
): Issue => (params ? { field, code, params } : { field, code });

/** Pushes a normaliser failure as an error of `field`. */
export function addFail(plan: RowPlan, field: string, f: Fail): void {
  plan.errors.push(issue(field, f.code, f.params));
}

const FIELD_PREFIX = /^(body\.|input\.)/;

/** Turns a service error into row issues (validation paths become fields). */
export function issuesOfError(e: unknown): Issue[] {
  if (e instanceof AppError) {
    const detail = e.detail ?? e.message;
    if (e.code === 'VALIDATION_ERROR' && e.errors?.length)
      return e.errors.map((x) =>
        issue(
          x.path ? String(x.path).replace(FIELD_PREFIX, '') : null,
          x.code && x.code !== 'custom' ? `SERVICE_${x.code}` : 'SERVICE_ERROR',
          { message: x.message ?? detail },
        ),
      );
    const reason = typeof e.meta?.reason === 'string' ? e.meta.reason : e.code;
    return [issue(null, `SERVICE_${reason}`, { message: detail })];
  }
  return [issue(null, 'UNEXPECTED', { message: e instanceof Error ? e.message : String(e) })];
}

/** Zod failure → issues of the fields. */
export function issuesOfZod(err: z.ZodError, rename: Record<string, string> = {}): Issue[] {
  return err.issues.map((i) => {
    const head = String(i.path[0] ?? '');
    const field = rename[head] ?? (head || null);
    return issue(field, 'INVALID_VALUE', { message: i.message });
  });
}
