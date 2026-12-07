import type { RCtx } from '../reservations/context.js';
import { ENTITIES, type FieldDef, type ImportEntity } from './fields.js';
import {
  EMAIL_RE,
  clean,
  parseAmount,
  parseBool,
  parseCount,
  parseCountry,
  parseDate,
  parseGender,
  parseList,
  parsePhone,
  parseQuantity,
  type Parsed,
} from './normalize.js';
import { addFail, issue, type RowPlan } from './types.js';

function parseKind(fd: FieldDef, raw: string, plan: RowPlan): Parsed<unknown> {
  switch (fd.kind) {
    case 'text':
      return { ok: true, value: clean(raw) };
    case 'date':
      return parseDate(raw);
    case 'amount':
      return parseAmount(raw, { allowZero: true });
    case 'count':
      return parseCount(raw);
    case 'quantity':
      return parseQuantity(raw);
    case 'phone': {
      const r = parsePhone(raw);
      if (r.ok && r.warning) plan.warnings.push(issue(fd.key, r.warning, { value: clean(raw) }));
      return r;
    }
    case 'email':
      return EMAIL_RE.test(clean(raw))
        ? { ok: true, value: clean(raw).toLowerCase() }
        : { ok: false, code: 'EMAIL_INVALID', params: { value: clean(raw) } };
    case 'bool':
      return parseBool(raw);
    case 'gender':
      return parseGender(raw);
    case 'country':
      return parseCountry(raw);
    case 'list':
      return { ok: true, value: parseList(raw) };
  }
}

/**
 * Typed values of a row through the field catalogue: every non-empty cell is normalised, an empty
 * required cell is an error. Fields the file does not map are simply absent (never blanked).
 */
export function readValues(entity: ImportEntity, raw: Record<string, string>, plan: RowPlan): void {
  for (const fd of ENTITIES[entity].fields) {
    const cell = clean(raw[fd.key]);
    if (!cell) {
      if (fd.required) plan.errors.push(issue(fd.key, 'REQUIRED'));
      continue;
    }
    const r = parseKind(fd, cell, plan);
    if (r.ok) plan.values[fd.key] = r.value;
    else addFail(plan, fd.key, r);
  }
}

// ───────────────────────────── external references ─────────────────────────────

/** Entity id registered for an external key (idempotent re-import), if any. */
export async function lookupRef(
  ctx: RCtx,
  entity: ImportEntity,
  externalRef: string | undefined,
): Promise<string | null> {
  if (!externalRef) return null;
  const r = await ctx.db.importRef.findUnique({
    where: { tenantId_entity_externalRef: { tenantId: ctx.tenantId, entity, externalRef } },
    select: { entityId: true },
  });
  return r?.entityId ?? null;
}

export async function recordRef(
  ctx: RCtx,
  entity: ImportEntity,
  externalRef: string | undefined,
  entityId: string | null,
  jobId: string,
): Promise<void> {
  if (!externalRef || !entityId) return;
  if (await lookupRef(ctx, entity, externalRef)) return;
  await ctx.db.importRef.create({
    data: { tenantId: ctx.tenantId, entity, externalRef, entityId, jobId },
  });
}

/** Keeps only the keys whose value differs from the current one (idempotent update). */
export function changedFields<T extends Record<string, unknown>>(
  current: Record<string, unknown>,
  patch: T,
): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    const c = current[k];
    const same = Array.isArray(v)
      ? JSON.stringify([...v].sort()) === JSON.stringify([...((c as unknown[]) ?? [])].sort())
      : (c ?? null) === (v ?? null);
    if (!same) out[k] = v;
  }
  return out as Partial<T>;
}
