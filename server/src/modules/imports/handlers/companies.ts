/**
 * Companies (L5 / city ledger accounts). Recognised by external key, then by tax id (NIF, unique
 * among active companies). A same-named company without tax id is only a warning.
 */
import { companyInput } from '../../companies/schemas.js';
import { createCompany, updateCompany } from '../../companies/service.js';
import { changedFields, lookupRef, readValues, recordRef } from '../read.js';
import { issue, issuesOfZod, newPlan, type Handler } from '../types.js';

interface State {
  taxIds: Set<string>;
}

export const companiesHandler: Handler<State> = {
  entity: 'companies',
  prepare: () => Promise.resolve({ taxIds: new Set() }),

  async plan(ctx, raw, st, run) {
    const p = newPlan();
    readValues('companies', raw, p);
    const v = p.values;
    const contact = {
      name: v.contactName,
      position: v.contactPosition,
      email: v.contactEmail,
      phone: v.contactPhone,
    };
    const hasContact = Object.values(contact).some((x) => x !== undefined);
    const input = Object.fromEntries(
      Object.entries({
        name: v.name,
        taxId: v.taxId,
        address: v.address,
        creditLimit: v.creditLimit,
        paymentTermsDays: v.paymentTermsDays,
        conditions: v.conditions,
        ...(hasContact ? { contact: Object.fromEntries(Object.entries(contact).filter(([, x]) => x !== undefined)) } : {}),
      }).filter(([, x]) => x !== undefined),
    );
    const parsed = companyInput.safeParse(input);
    if (!parsed.success && !p.errors.length) p.errors.push(...issuesOfZod(parsed.error));
    if (p.errors.length || !parsed.success) return p;
    const data = parsed.data;
    p.key = (v.externalRef as string | undefined) ?? (data.taxId ? `nif:${data.taxId.toLowerCase()}` : null);

    const refId = await lookupRef(ctx, 'companies', v.externalRef as string | undefined);
    let existing = refId
      ? await ctx.db.company.findFirst({ where: { id: refId, deletedAt: null } })
      : null;
    if (!existing && data.taxId)
      existing = await ctx.db.company.findFirst({
        where: { taxId: { equals: data.taxId, mode: 'insensitive' }, deletedAt: null },
      });
    if (!existing && data.taxId && st.taxIds.has(data.taxId.toLowerCase()))
      p.warnings.push(issue('taxId', 'DUPLICATE_IN_FILE'));
    if (data.taxId) st.taxIds.add(data.taxId.toLowerCase());

    if (existing) {
      p.entityId = existing.id;
      if (run.options.existing === 'SKIP') {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'EXISTS_LEFT_AS_IS'));
        return p;
      }
      const c = (existing.contact ?? {}) as Record<string, unknown>;
      const patch = changedFields(
        {
          name: existing.name,
          taxId: existing.taxId,
          address: existing.address,
          creditLimit: existing.creditLimit === null ? null : Number(existing.creditLimit),
          paymentTermsDays: existing.paymentTermsDays,
          conditions: existing.conditions,
        },
        Object.fromEntries(Object.entries(data).filter(([k]) => k !== 'contact')),
      ) as Record<string, unknown>;
      if (data.contact) {
        const merged = { ...c, ...data.contact };
        if (JSON.stringify(merged) !== JSON.stringify(c)) patch.contact = merged;
      }
      if (!Object.keys(patch).length) {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'UNCHANGED'));
        return p;
      }
      p.action = 'UPDATE';
      p.data = { patch };
      return p;
    }
    if (!data.taxId) {
      const same = await ctx.db.company.findFirst({
        where: { name: { equals: data.name, mode: 'insensitive' }, deletedAt: null },
        select: { id: true, name: true },
      });
      if (same) {
        p.duplicates = [{ id: same.id, label: same.name, reasons: ['NAME'] }];
        if (run.options.duplicates === 'SKIP') {
          p.action = 'SKIP';
          p.warnings.push(issue(null, 'DUPLICATE_SKIPPED', { count: 1 }));
          return p;
        }
        p.warnings.push(issue(null, 'DUPLICATE_CREATED', { count: 1 }));
      }
    }
    p.data = { input: data };
    return p;
  },

  async commit(ctx, p, _st, run) {
    const d = p.data as { input?: Parameters<typeof createCompany>[1]; patch?: Parameters<typeof updateCompany>[2] };
    if (p.action === 'UPDATE' && p.entityId) {
      await updateCompany(ctx, p.entityId, d.patch!);
      return { result: 'UPDATED', entityId: p.entityId };
    }
    const c = await createCompany(ctx, d.input!);
    await recordRef(ctx, 'companies', p.values.externalRef as string | undefined, c.id, run.jobId);
    return { result: 'CREATED', entityId: c.id };
  },
};
