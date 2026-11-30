import type { AdminClient } from '../src/index.js';
import { seedId, SEED_REFERENCE_DATE, type Logger } from './common.js';

const DAY_MS = 86_400_000;
const at = (days: number, hour = 9) =>
  new Date(SEED_REFERENCE_DATE.getTime() + days * DAY_MS + hour * 3_600_000);
const day = (days: number) => new Date(SEED_REFERENCE_DATE.getTime() + days * DAY_MS);

/**
 * Operations demo data (L14): equipment, maintenance requests with work orders, three preventive
 * plans and two found items per tenant. Deterministic ids and upserts: safe to run twice.
 */
export async function seedDemoOps(
  admin: AdminClient,
  o: { slug: string; tenantId: string; propertyId: string; guestIds: string[]; log: Logger },
): Promise<void> {
  const { slug, tenantId, propertyId } = o;
  const id = (key: string) => seedId(`ops:${slug}:${key}`);
  const rooms = await admin.room.findMany({
    where: { tenantId, propertyId, deletedAt: null },
    orderBy: { number: 'asc' },
    take: 4,
    select: { id: true, number: true },
  });
  const [r1, r2, r3] = rooms;
  if (!r1 || !r2 || !r3) return;

  // Equipment.
  const assets = [
    { key: 'generator', name: 'Groupe électrogène', category: 'Énergie', roomId: null },
    {
      key: 'extinguishers',
      name: 'Extincteurs (hall et couloirs)',
      category: 'Sécurité',
      roomId: null,
    },
    {
      key: 'ac',
      name: `Climatiseur chambre ${r1.number}`,
      category: 'Climatisation',
      roomId: r1.id,
    },
  ];
  for (const a of assets) {
    const data = {
      tenantId,
      propertyId,
      roomId: a.roomId,
      name: a.name,
      category: a.category,
      installDate: day(-400),
    };
    await admin.asset.upsert({
      where: { id: id(`asset:${a.key}`) },
      create: { id: id(`asset:${a.key}`), ...data },
      update: { name: a.name, category: a.category },
    });
  }

  // Preventive plans (three kinds of rhythm).
  const plans = [
    {
      key: 'extinguishers',
      title: 'Contrôle des extincteurs',
      frequencyType: 'MONTHS' as const,
      frequencyValue: 6,
      assetId: id('asset:extinguishers'),
      roomId: null,
      priority: 'HIGH' as const,
      next: 20,
    },
    {
      key: 'generator',
      title: 'Entretien du groupe électrogène',
      frequencyType: 'DAYS' as const,
      frequencyValue: 30,
      assetId: id('asset:generator'),
      roomId: null,
      priority: 'NORMAL' as const,
      next: 7,
    },
    {
      key: 'ac',
      title: `Nettoyage des filtres de climatisation (chambre ${r1.number})`,
      frequencyType: 'WEEKS' as const,
      frequencyValue: 2,
      assetId: null,
      roomId: r1.id,
      priority: 'LOW' as const,
      next: 3,
    },
  ];
  for (const p of plans) {
    const data = {
      tenantId,
      propertyId,
      assetId: p.assetId,
      roomId: p.roomId,
      title: p.title,
      frequencyType: p.frequencyType,
      frequencyValue: p.frequencyValue,
      priority: p.priority,
      nextDueAt: day(p.next),
    };
    await admin.preventivePlan.upsert({
      where: { id: id(`plan:${p.key}`) },
      create: { id: id(`plan:${p.key}`), ...data },
      update: { title: p.title, frequencyValue: p.frequencyValue, priority: p.priority },
    });
  }

  // Requests and work orders: open, in progress, resolved with parts.
  const requests = [
    {
      key: 'tap',
      roomId: r1.id,
      assetId: null,
      title: 'Robinet de la douche qui fuit',
      priority: 'NORMAL' as const,
      status: 'OPEN' as const,
      source: 'STAFF' as const,
      created: -1,
      wo: null,
    },
    {
      key: 'ac',
      roomId: r2.id,
      assetId: id('asset:ac'),
      title: 'Climatiseur bruyant',
      priority: 'HIGH' as const,
      status: 'IN_PROGRESS' as const,
      source: 'GUEST' as const,
      created: -2,
      wo: { status: 'IN_PROGRESS' as const },
    },
    {
      key: 'lock',
      roomId: r3.id,
      assetId: null,
      title: 'Serrure de la porte à remplacer',
      priority: 'URGENT' as const,
      status: 'RESOLVED' as const,
      source: 'STAFF' as const,
      created: -5,
      wo: { status: 'DONE' as const },
    },
  ];
  for (const r of requests) {
    const rid = id(`request:${r.key}`);
    const data = {
      tenantId,
      propertyId,
      roomId: r.roomId,
      assetId: r.assetId,
      title: r.title,
      priority: r.priority,
      status: r.status,
      source: r.source,
      dueAt: at(r.created + 1),
      resolvedAt: r.status === 'RESOLVED' ? at(r.created + 1) : null,
    };
    await admin.maintenanceRequest.upsert({
      where: { id: rid },
      create: { id: rid, createdAt: at(r.created), ...data },
      update: { title: r.title, priority: r.priority, status: r.status },
    });
    if (!r.wo) continue;
    const done = r.wo.status === 'DONE';
    const parts = done ? [{ label: 'Serrure à mortaise', quantity: 1, unitCost: 18_500 }] : [];
    const wo = {
      tenantId,
      requestId: rid,
      status: r.wo.status,
      startedAt: at(r.created, 10),
      completedAt: done ? at(r.created, 12) : null,
      laborMinutes: done ? 90 : null,
      dueAt: at(r.created + 1),
      parts,
      partsCost: BigInt(parts.reduce((s, p) => s + p.quantity * p.unitCost, 0)),
      resolution: done ? 'Serrure remplacée et testée' : null,
    };
    await admin.workOrder.upsert({
      where: { id: id(`wo:${r.key}`) },
      create: { id: id(`wo:${r.key}`), ...wo },
      update: { status: wo.status, partsCost: wo.partsCost },
    });
  }

  // Two found items with their journal (append-only: skipDuplicates, never updated).
  const items = [
    {
      key: 'umbrella',
      description: 'Parapluie noir',
      roomId: r2.id,
      location: `Chambre ${r2.number}`,
      storageLocation: 'Armoire objets trouvés (réception)',
      guestId: null,
    },
    {
      key: 'charger',
      description: 'Chargeur de téléphone blanc',
      roomId: r3.id,
      location: `Chambre ${r3.number}`,
      storageLocation: 'Armoire objets trouvés (réception)',
      guestId: o.guestIds[0] ?? null,
    },
  ];
  for (const it of items) {
    const iid = id(`lost:${it.key}`);
    const data = {
      tenantId,
      propertyId,
      roomId: it.roomId,
      guestId: it.guestId,
      description: it.description,
      foundAt: at(-3),
      location: it.location,
      storageLocation: it.storageLocation,
      disposalDueAt: day(-3 + 90),
    };
    await admin.lostFoundItem.upsert({
      where: { id: iid },
      create: { id: iid, ...data },
      update: { description: it.description, storageLocation: it.storageLocation },
    });
    await admin.lostFoundEvent.createMany({
      data: [
        { id: id(`lost-event:${it.key}`), tenantId, itemId: iid, action: 'DECLARED', at: at(-3) },
      ],
      skipDuplicates: true,
    });
  }
  o.log('3 equipment, 3 preventive plans, 3 maintenance requests, 2 found items');
}
