import type { TransactionClient } from '../clients.js';
import { OTHER_MAPPING_KEYS, type OtherMappingKey } from './chart.js';
import type { ResolvedMappings } from './engine.js';

type Db = Pick<TransactionClient, 'accountMapping'>;

/**
 * Mappings of a property: a property-level mapping overrides the tenant-level one (property_id
 * NULL). Inactive or deleted accounts are ignored (the mapping then counts as missing).
 */
export async function resolveMappings(
  db: Db,
  input: { tenantId: string; propertyId: string },
): Promise<ResolvedMappings> {
  const rows = await db.accountMapping.findMany({
    where: { tenantId: input.tenantId, OR: [{ propertyId: null }, { propertyId: input.propertyId }] },
    select: {
      kind: true,
      key: true,
      propertyId: true,
      auxiliary: true,
      ledgerAccount: { select: { code: true, journalCode: true, isActive: true, deletedAt: true } },
    },
  });
  // Tenant level first, property level last (overrides).
  rows.sort((a, b) => Number(a.propertyId !== null) - Number(b.propertyId !== null));
  const out: ResolvedMappings = { department: {}, paymentMethod: {}, tax: {}, company: {}, supplier: {}, other: {} };
  for (const r of rows) {
    const acc = r.ledgerAccount;
    if (!acc.isActive || acc.deletedAt) continue;
    const ref = { code: acc.code, journal: acc.journalCode };
    switch (r.kind) {
      case 'DEPARTMENT':
        out.department[r.key] = ref;
        break;
      case 'PAYMENT_METHOD':
        out.paymentMethod[r.key] = ref;
        break;
      case 'TAX':
        out.tax[r.key] = ref;
        break;
      case 'COMPANY':
        if (r.auxiliary) out.company[r.key] = { code: acc.code, aux: r.auxiliary };
        break;
      case 'SUPPLIER':
        if (r.auxiliary) out.supplier[r.key] = { code: acc.code, aux: r.auxiliary };
        break;
      case 'OTHER':
        if ((OTHER_MAPPING_KEYS as readonly string[]).includes(r.key))
          out.other[r.key as OtherMappingKey] = ref;
        break;
    }
  }
  return out;
}
