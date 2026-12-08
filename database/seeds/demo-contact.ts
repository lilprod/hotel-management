import type { AdminClient } from '../src/index.js';
import { seedId, seedToday, silentLog, type Logger } from './common.js';
import { demoIds } from './demo-common.js';
import { LOME_SLUG } from './demo-lome.js';

/**
 * Contact form demo (FIX-9) for Hôtel 2 Février: two messages sent from the storefront contact form,
 * one still NEW in the reception queue and one already HANDLED by the owner. Fictitious Togolese
 * senders, no real data. Deterministic (ids from keys, dates relative to the seed date) and
 * idempotent (upserts).
 */
export interface DemoContactOptions {
  log?: Logger;
  /** Reference day (UTC midnight), default the seed's « today ». */
  today?: Date;
}

const at = (today: Date, daysBefore: number, hhmm: string) =>
  new Date(
    `${new Date(today.getTime() - daysBefore * 86_400_000).toISOString().slice(0, 10)}T${hhmm}:00Z`,
  );

export async function seedDemoContact(admin: AdminClient, options: DemoContactOptions = {}) {
  const log = options.log ?? silentLog;
  const today = options.today ?? seedToday();
  const slug = LOME_SLUG;
  const tenantId = demoIds.tenant(slug);
  const propertyId = demoIds.property(slug);
  const owner = seedId(`user:${slug}:owner`);
  const rows = [
    {
      id: seedId(`contact-message:${slug}:1`),
      name: 'Yawa Kpodo',
      email: 'yawa.kpodo@client.example.invalid',
      phone: '+22890112277',
      subject: 'Séminaire de 20 personnes en février',
      message:
        'Bonjour, nous organisons un séminaire de deux jours pour une vingtaine de collaborateurs. ' +
        'Disposez-vous d’une salle équipée et d’une formule demi-pension ? Merci de nous recontacter.',
      locale: 'fr',
      status: 'NEW' as const,
      handledBy: null,
      handledAt: null,
      createdAt: at(today, 0, '08:42'),
    },
    {
      id: seedId(`contact-message:${slug}:2`),
      name: 'Kodjo Agbeko',
      email: 'kodjo.agbeko@client.example.invalid',
      phone: null,
      subject: 'Navette depuis l’aéroport',
      message:
        'Bonsoir, proposez-vous une navette depuis l’aéroport de Lomé pour une arrivée vers 23 h ? ' +
        'Quel en est le tarif ?',
      locale: 'fr',
      status: 'HANDLED' as const,
      handledBy: owner,
      handledAt: at(today, 1, '10:15'),
      createdAt: at(today, 2, '19:05'),
    },
  ];
  for (const { id, ...r } of rows) {
    const data = { tenantId, propertyId, ...r };
    await admin.contactMessage.upsert({ where: { id }, create: { id, ...data }, update: data });
  }
  log(`contact: ${rows.length} messages (Hôtel 2 Février)`);
  return { messages: rows.length };
}
