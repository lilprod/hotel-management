/**
 * Catalogue of the importable entities (EX-20): fields with their French / English header,
 * aliases for the column auto-suggestion, and the Togolese example line of the downloadable
 * templates. No database access here.
 */
import { fold } from './normalize.js';

export const IMPORT_ENTITIES = [
  'guests',
  'companies',
  'room_types',
  'rooms',
  'rates',
  'reservations',
  'items',
] as const;
export type ImportEntity = (typeof IMPORT_ENTITIES)[number];

export type FieldKind =
  | 'text'
  | 'date'
  | 'amount'
  | 'count'
  | 'quantity'
  | 'phone'
  | 'email'
  | 'bool'
  | 'gender'
  | 'country'
  | 'list';

export interface FieldDef {
  key: string;
  fr: string;
  en: string;
  kind: FieldKind;
  /** Example of the template line (Togo). */
  example: string;
  required?: boolean;
  /** Other header spellings (French / English, without accents). */
  aliases?: readonly string[];
}

const f = (
  key: string,
  fr: string,
  en: string,
  kind: FieldKind,
  example: string,
  more: { required?: boolean; aliases?: readonly string[] } = {},
): FieldDef => ({ key, fr, en, kind, example, ...more });

const EXT = f('externalRef', 'Référence externe', 'External reference', 'text', 'ANC-0001', {
  aliases: ['ref externe', 'id externe', 'identifiant', 'id', 'reference', 'external id', 'code ancien systeme'],
});

export interface EntityDef {
  key: ImportEntity;
  fr: string;
  en: string;
  needsProperty: boolean;
  /** Plan feature the target module requires (the import follows the plan of the module). */
  feature?: string;
  /** Natural key used to recognise an existing record, besides `externalRef`. */
  naturalKey: readonly string[];
  fields: readonly FieldDef[];
}

export const ENTITIES: Record<ImportEntity, EntityDef> = {
  guests: {
    key: 'guests',
    fr: 'Clients',
    en: 'Guests',
    needsProperty: false,
    feature: 'lodging.core',
    naturalKey: [],
    fields: [
      EXT,
      f('lastName', 'Nom', 'Last name', 'text', 'Agbodjan', {
        required: true,
        aliases: ['nom de famille', 'surname', 'family name', 'nom client', 'name'],
      }),
      f('firstName', 'Prénom', 'First name', 'text', 'Kofi', {
        required: true,
        aliases: ['prenoms', 'given name', 'forename'],
      }),
      f('gender', 'Sexe', 'Gender', 'gender', 'M', { aliases: ['civilite', 'genre', 'sex', 'title'] }),
      f('birthDate', 'Date de naissance', 'Birth date', 'date', '14/03/1985', {
        aliases: ['naissance', 'ne le', 'date naiss', 'birthday', 'dob', 'born'],
      }),
      f('birthPlace', 'Lieu de naissance', 'Birth place', 'text', 'Lomé', {
        aliases: ['ne a', 'place of birth'],
      }),
      f('nationality', 'Nationalité', 'Nationality', 'country', 'TG', { aliases: ['pays', 'country', 'nation'] }),
      f('profession', 'Profession', 'Profession', 'text', 'Ingénieur', {
        aliases: ['metier', 'fonction', 'job', 'occupation'],
      }),
      f('phone', 'Téléphone', 'Phone', 'phone', '90 12 34 56', {
        aliases: ['tel', 'telephone portable', 'mobile', 'portable', 'gsm', 'cell', 'numero', 'contact'],
      }),
      f('email', 'E-mail', 'E-mail', 'email', 'kofi.agbodjan@exemple.tg', {
        aliases: ['mail', 'courriel', 'adresse mail', 'email address'],
      }),
      f('address', 'Adresse', 'Address', 'text', 'Rue des Hortensias, Tokoin, Lomé', {
        aliases: ['adresse postale', 'street', 'domicile'],
      }),
      f('idDocType', 'Type de pièce', 'ID type', 'text', 'CNI', {
        aliases: ['type piece identite', 'type document', 'piece identite', 'id document type'],
      }),
      f('idDocNumber', 'N° de pièce', 'ID number', 'text', 'TG1234567', {
        aliases: ['numero piece', 'numero cni', 'numero passeport', 'n piece', 'id number', 'passport'],
      }),
      f('tags', 'Étiquettes', 'Tags', 'list', 'fidèle|local', { aliases: ['tags', 'etiquette', 'categories'] }),
      f('vip', 'VIP', 'VIP', 'bool', 'non', { aliases: ['client vip', 'important'] }),
      f('notes', 'Notes', 'Notes', 'text', 'Préfère un étage élevé', {
        aliases: ['note', 'commentaire', 'commentaires', 'remarques', 'observation', 'comment'],
      }),
      f('consentMarketing', 'Consentement marketing', 'Marketing consent', 'bool', 'oui', {
        aliases: ['accepte marketing', 'opt in', 'newsletter', 'consentement communications', 'marketing'],
      }),
      f('consentProfiling', 'Consentement profilage', 'Profiling consent', 'bool', 'non', {
        aliases: ['profilage', 'personnalisation', 'profiling'],
      }),
    ],
  },
  companies: {
    key: 'companies',
    fr: 'Sociétés',
    en: 'Companies',
    needsProperty: false,
    feature: 'crm.core',
    naturalKey: ['taxId'],
    fields: [
      EXT,
      f('name', 'Raison sociale', 'Company name', 'text', 'Togo Négoce SARL', {
        required: true,
        aliases: ['societe', 'entreprise', 'nom', 'nom societe', 'company', 'denomination'],
      }),
      f('taxId', 'NIF', 'Tax ID', 'text', '1000123456', {
        aliases: ['numero fiscal', 'identifiant fiscal', 'n if', 'tax number', 'tin', 'nif societe'],
      }),
      f('address', 'Adresse', 'Address', 'text', 'Boulevard du 13 Janvier, Lomé', { aliases: ['adresse siege', 'siege'] }),
      f('contactName', 'Nom du contact', 'Contact name', 'text', 'Ama Mensah', {
        aliases: ['contact', 'interlocuteur', 'responsable'],
      }),
      f('contactPosition', 'Fonction du contact', 'Contact position', 'text', 'Responsable administrative', {
        aliases: ['fonction', 'poste', 'position'],
      }),
      f('contactEmail', 'E-mail du contact', 'Contact e-mail', 'email', 'ama.mensah@togonegoce.tg', {
        aliases: ['email', 'mail', 'courriel', 'e mail'],
      }),
      f('contactPhone', 'Téléphone du contact', 'Contact phone', 'phone', '+228 22 21 00 00', {
        aliases: ['telephone', 'tel', 'phone', 'mobile'],
      }),
      f('creditLimit', 'Plafond de crédit (XOF)', 'Credit limit (XOF)', 'amount', '2000000', {
        aliases: ['plafond', 'limite de credit', 'credit limit', 'encours maximum'],
      }),
      f('paymentTermsDays', 'Délai de paiement (jours)', 'Payment terms (days)', 'count', '30', {
        aliases: ['delai paiement', 'echeance', 'payment terms', 'jours'],
      }),
      f('conditions', 'Conditions', 'Conditions', 'text', 'Facturation mensuelle', {
        aliases: ['conditions commerciales', 'notes', 'commentaire'],
      }),
    ],
  },
  room_types: {
    key: 'room_types',
    fr: 'Types de chambre',
    en: 'Room types',
    needsProperty: true,
    feature: 'lodging.core',
    naturalKey: ['code'],
    fields: [
      EXT,
      f('code', 'Code', 'Code', 'text', 'DBL', { required: true, aliases: ['code type', 'type code', 'sigle'] }),
      f('name', 'Nom', 'Name', 'text', 'Chambre double confort', {
        required: true,
        aliases: ['libelle', 'designation', 'type de chambre', 'room type', 'intitule'],
      }),
      f('description', 'Description', 'Description', 'text', 'Climatisée, vue jardin', { aliases: ['descriptif'] }),
      f('maxAdults', 'Adultes max', 'Max adults', 'count', '2', {
        required: true,
        aliases: ['capacite adultes', 'nombre adultes max', 'adultes', 'adults', 'capacite', 'max occupancy'],
      }),
      f('maxChildren', 'Enfants max', 'Max children', 'count', '1', { aliases: ['capacite enfants', 'enfants', 'children'] }),
      f('baseOccupancy', 'Occupation de base', 'Base occupancy', 'count', '2', {
        aliases: ['occupation standard', 'personnes incluses', 'base occupancy', 'occupation'],
      }),
      f('beds', 'Lits', 'Beds', 'text', '1 lit double', { aliases: ['literie', 'couchage', 'bed'] }),
      f('sizeM2', 'Surface (m²)', 'Size (m²)', 'count', '24', { aliases: ['surface', 'm2', 'superficie', 'taille'] }),
      f('amenities', 'Équipements', 'Amenities', 'list', 'Climatisation|Wi-Fi|Télévision', {
        aliases: ['equipement', 'services', 'commodites', 'features'],
      }),
    ],
  },
  rooms: {
    key: 'rooms',
    fr: 'Chambres',
    en: 'Rooms',
    needsProperty: true,
    feature: 'lodging.core',
    naturalKey: ['number'],
    fields: [
      EXT,
      f('number', 'Numéro', 'Number', 'text', '101', {
        required: true,
        aliases: ['n chambre', 'numero chambre', 'chambre', 'room', 'room number', 'no', 'n'],
      }),
      f('roomType', 'Type de chambre', 'Room type', 'text', 'DBL', {
        required: true,
        aliases: ['type', 'code type', 'categorie', 'room type', 'type chambre'],
      }),
      f('floor', 'Étage', 'Floor', 'text', '1', { aliases: ['niveau', 'etage', 'level'] }),
      f('building', 'Bâtiment', 'Building', 'text', 'Bloc A', { aliases: ['batiment', 'aile', 'bloc', 'wing'] }),
      f('features', 'Caractéristiques', 'Features', 'list', 'Balcon|Vue mer', {
        aliases: ['caracteristique', 'equipements', 'options', 'particularites', 'attributes'],
      }),
      f('status', 'Statut', 'Status', 'text', 'actif', { aliases: ['etat', 'statut chambre', 'status', 'active'] }),
    ],
  },
  rates: {
    key: 'rates',
    fr: 'Tarifs',
    en: 'Rates',
    needsProperty: true,
    feature: 'lodging.core',
    naturalKey: ['planCode', 'roomType', 'season'],
    fields: [
      EXT,
      f('planCode', 'Code plan tarifaire', 'Rate plan code', 'text', 'BAR', {
        required: true,
        aliases: ['plan', 'code plan', 'tarif', 'rate plan', 'plan tarifaire', 'rate code'],
      }),
      f('planName', 'Nom du plan', 'Plan name', 'text', 'Tarif public', {
        aliases: ['libelle plan', 'nom plan tarifaire', 'plan name'],
      }),
      f('mealPlan', 'Formule repas', 'Meal plan', 'text', 'BB', {
        aliases: ['pension', 'repas', 'formule', 'meal', 'board'],
      }),
      f('roomType', 'Type de chambre', 'Room type', 'text', 'DBL', {
        required: true,
        aliases: ['type', 'code type', 'categorie', 'room type'],
      }),
      f('season', 'Période', 'Period', 'text', 'Haute saison', {
        aliases: ['saison', 'periode tarifaire', 'season', 'nom periode'],
      }),
      f('dateFrom', 'Début de période', 'Period start', 'date', '01/12/2026', {
        aliases: ['du', 'debut', 'date debut', 'from', 'start', 'a partir du', 'date de debut'],
      }),
      f('dateTo', 'Fin de période', 'Period end', 'date', '31/01/2027', {
        aliases: ['au', 'fin', 'date fin', 'to', 'end', 'jusqu au', 'date de fin'],
      }),
      f('price', 'Prix par nuit (XOF)', 'Price per night (XOF)', 'amount', '45000', {
        required: true,
        aliases: ['prix', 'tarif nuit', 'montant', 'price', 'rate', 'prix nuit', 'tarif'],
      }),
      f('extraAdult', 'Supplément adulte (XOF)', 'Extra adult (XOF)', 'amount', '10000', {
        aliases: ['adulte supplementaire', 'supplement adulte', 'extra adult'],
      }),
      f('extraChild', 'Supplément enfant (XOF)', 'Extra child (XOF)', 'amount', '5000', {
        aliases: ['enfant supplementaire', 'supplement enfant', 'extra child'],
      }),
      f('minStay', 'Séjour minimum (nuits)', 'Minimum stay (nights)', 'count', '1', {
        aliases: ['min sejour', 'sejour min', 'nuits minimum', 'min stay', 'minimum nuits'],
      }),
    ],
  },
  reservations: {
    key: 'reservations',
    fr: 'Réservations futures',
    en: 'Future reservations',
    needsProperty: true,
    feature: 'lodging.core',
    naturalKey: [],
    fields: [
      f('externalRef', 'Référence externe', 'External reference', 'text', 'RES-2026-0142', {
        required: true,
        aliases: ['ref externe', 'numero reservation', 'n reservation', 'reservation', 'booking', 'booking ref', 'id', 'reference'],
      }),
      f('guestLastName', 'Nom du client', 'Guest last name', 'text', 'Agbodjan', {
        required: true,
        aliases: ['nom', 'client', 'nom client', 'last name', 'nom de famille', 'guest'],
      }),
      f('guestFirstName', 'Prénom du client', 'Guest first name', 'text', 'Kofi', {
        required: true,
        aliases: ['prenom', 'prenom client', 'first name'],
      }),
      f('guestPhone', 'Téléphone du client', 'Guest phone', 'phone', '90 12 34 56', {
        aliases: ['telephone', 'tel', 'mobile', 'phone', 'portable'],
      }),
      f('guestEmail', 'E-mail du client', 'Guest e-mail', 'email', 'kofi.agbodjan@exemple.tg', {
        aliases: ['email', 'mail', 'courriel'],
      }),
      f('arrival', 'Arrivée', 'Arrival', 'date', '15/01/2027', {
        required: true,
        aliases: ['date arrivee', 'arrivee le', 'check in', 'checkin', 'date d arrivee', 'du', 'arrival date'],
      }),
      f('departure', 'Départ', 'Departure', 'date', '18/01/2027', {
        required: true,
        aliases: ['date depart', 'depart le', 'check out', 'checkout', 'date de depart', 'au', 'departure date'],
      }),
      f('roomType', 'Type de chambre', 'Room type', 'text', 'DBL', {
        required: true,
        aliases: ['type', 'code type', 'categorie', 'room type'],
      }),
      f('ratePlan', 'Plan tarifaire', 'Rate plan', 'text', 'BAR', {
        required: true,
        aliases: ['tarif', 'code tarif', 'plan', 'rate', 'rate plan', 'rate code'],
      }),
      f('room', 'Chambre', 'Room', 'text', '101', { aliases: ['numero chambre', 'n chambre', 'room number', 'unite'] }),
      f('adults', 'Adultes', 'Adults', 'count', '2', { aliases: ['nb adultes', 'nombre adultes', 'adults', 'pax'] }),
      f('children', 'Enfants', 'Children', 'count', '0', { aliases: ['nb enfants', 'nombre enfants', 'children'] }),
      f('company', 'Société', 'Company', 'text', 'Togo Négoce SARL', {
        aliases: ['entreprise', 'nom societe', 'nif societe', 'company', 'nif'],
      }),
      f('notes', 'Notes', 'Notes', 'text', 'Arrivée tardive prévue', {
        aliases: ['commentaire', 'remarques', 'comment', 'note'],
      }),
      f('depositAmount', 'Acompte versé (XOF)', 'Deposit paid (XOF)', 'amount', '50000', {
        aliases: ['acompte', 'avance', 'arrhes', 'deposit', 'montant acompte', 'paye'],
      }),
      f('depositMethod', "Mode de paiement de l'acompte", 'Deposit method', 'text', 'MIXX', {
        aliases: ['mode paiement', 'moyen de paiement', 'paiement', 'mode acompte', 'deposit method', 'payment method'],
      }),
      f('depositReference', "Référence de l'acompte", 'Deposit reference', 'text', 'MX260112-4471', {
        aliases: ['reference paiement', 'ref acompte', 'reference transaction', 'deposit reference', 'transaction', 'n recu'],
      }),
      f('depositDate', "Date de l'acompte", 'Deposit date', 'date', '12/01/2027', {
        aliases: ['date paiement', 'date acompte', 'paye le', 'deposit date', 'payment date'],
      }),
    ],
  },
  items: {
    key: 'items',
    fr: 'Articles de stock',
    en: 'Stock items',
    needsProperty: true,
    feature: 'inventory',
    naturalKey: ['sku'],
    fields: [
      EXT,
      f('sku', 'Code article (SKU)', 'SKU', 'text', 'RIZ-25', {
        required: true,
        aliases: ['code', 'code article', 'reference article', 'ref', 'article code', 'sku'],
      }),
      f('name', 'Désignation', 'Name', 'text', 'Riz parfumé 25 kg', {
        required: true,
        aliases: ['nom', 'libelle', 'article', 'produit', 'designation', 'item', 'description'],
      }),
      f('unit', 'Unité de stock', 'Stock unit', 'text', 'sac', {
        required: true,
        aliases: ['unite', 'unite stock', 'unit', 'uom', 'unite de mesure'],
      }),
      f('category', 'Catégorie', 'Category', 'text', 'Épicerie', { aliases: ['famille', 'categorie article', 'type', 'group'] }),
      f('purchaseUnit', "Unité d'achat", 'Purchase unit', 'text', 'carton', { aliases: ['unite achat', 'purchase unit'] }),
      f('purchaseFactor', "Unités de stock par unité d'achat", 'Stock units per purchase unit', 'count', '1', {
        aliases: ['conditionnement', 'facteur achat', 'purchase factor', 'colisage'],
      }),
      f('consumptionUnit', 'Unité de consommation', 'Consumption unit', 'text', 'kg', {
        aliases: ['unite consommation', 'consumption unit'],
      }),
      f('consumptionFactor', 'Unités de consommation par unité de stock', 'Consumption units per stock unit', 'count', '25', {
        aliases: ['facteur consommation', 'consumption factor'],
      }),
      f('minQty', 'Stock minimum', 'Minimum stock', 'quantity', '2', { aliases: ['seuil', 'min', 'stock mini', 'seuil alerte', 'min qty'] }),
      f('reorderQty', 'Quantité de réapprovisionnement', 'Reorder quantity', 'quantity', '10', {
        aliases: ['reappro', 'qte reappro', 'reorder', 'quantite commande'],
      }),
      f('safetyQty', 'Stock de sécurité', 'Safety stock', 'quantity', '1', { aliases: ['securite', 'safety'] }),
      f('salePrice', 'Prix de vente (XOF)', 'Sale price (XOF)', 'amount', '1500', {
        aliases: ['prix vente', 'pv', 'sale price', 'prix'],
      }),
      f('unitCost', 'Coût unitaire (XOF)', 'Unit cost (XOF)', 'amount', '18000', {
        aliases: ['cout', 'cout achat', 'prix achat', 'pa', 'cout moyen', 'cost', 'unit cost', 'pmp'],
      }),
      f('initialQty', 'Stock initial', 'Initial stock', 'quantity', '12', {
        aliases: ['stock', 'quantite', 'qte', 'stock actuel', 'quantite en stock', 'initial stock', 'on hand', 'qty'],
      }),
      f('warehouse', 'Entrepôt', 'Warehouse', 'text', 'Économat', { aliases: ['depot', 'magasin', 'lieu de stockage', 'warehouse', 'stockage'] }),
    ],
  },
};

export function isEntity(x: string): x is ImportEntity {
  return (IMPORT_ENTITIES as readonly string[]).includes(x);
}

export const entityDef = (e: ImportEntity): EntityDef => ENTITIES[e];

// ───────────────────────────── column mapping ─────────────────────────────

/** `field key → header of the file` (the header text, so a saved model works on a similar file). */
export type Mapping = Record<string, string>;

const words = (key: string) => key.replace(/([a-z])([A-Z])/g, '$1 $2');

function candidates(field: FieldDef): string[] {
  return [
    ...new Set(
      [words(field.key), field.fr, field.en, ...(field.aliases ?? [])].map((x) => fold(x)).filter(Boolean),
    ),
  ];
}

function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length]!;
}

/** Score 0-100 of a header for a field. */
export function scoreHeader(field: FieldDef, header: string): number {
  const h = fold(header);
  if (!h) return 0;
  let best = 0;
  for (const c of candidates(field)) {
    if (h === c) return 100;
    const hw = ` ${h} `;
    const cw = ` ${c} `;
    if (c.length >= 4 && hw.includes(cw)) best = Math.max(best, 70);
    else if (h.length >= 4 && cw.includes(hw)) best = Math.max(best, 55);
    else {
      const d = distance(h, c);
      if (h.length >= 5 && d <= 1) best = Math.max(best, 60);
      else if (h.length >= 9 && d <= 2) best = Math.max(best, 45);
    }
  }
  return best;
}

/**
 * Suggests the mapping: every field takes its best header (score ≥ 45), a header serving a single
 * field (the highest score wins). Returns only the fields that found a column.
 */
export function suggestMapping(fields: readonly FieldDef[], headers: readonly string[]): Mapping {
  const pairs: { field: string; header: string; score: number }[] = [];
  for (const fd of fields)
    for (const h of headers) {
      const score = scoreHeader(fd, h);
      if (score >= 45) pairs.push({ field: fd.key, header: h, score });
    }
  pairs.sort((a, b) => b.score - a.score || a.field.localeCompare(b.field));
  const out: Mapping = {};
  const used = new Set<string>();
  for (const p of pairs) {
    if (out[p.field] || used.has(p.header)) continue;
    out[p.field] = p.header;
    used.add(p.header);
  }
  return out;
}

/** Index of `header` among the file headers: exact first, then accent / case insensitive. */
export function headerIndex(headers: readonly string[], header: string): number {
  const exact = headers.indexOf(header);
  if (exact >= 0) return exact;
  const key = fold(header);
  return headers.findIndex((h) => fold(h) === key);
}

/** Drops the entries of a mapping that do not name a field of the entity or a column of the file. */
export function cleanMapping(
  entity: ImportEntity,
  headers: readonly string[],
  mapping: Mapping,
): { mapping: Mapping; unknownFields: string[]; missingHeaders: string[] } {
  const keys = new Set(ENTITIES[entity].fields.map((x) => x.key));
  const out: Mapping = {};
  const unknownFields: string[] = [];
  const missingHeaders: string[] = [];
  for (const [k, h] of Object.entries(mapping)) {
    if (!keys.has(k)) {
      unknownFields.push(k);
      continue;
    }
    const i = headerIndex(headers, h);
    if (i < 0) missingHeaders.push(h);
    else out[k] = headers[i]!;
  }
  return { mapping: out, unknownFields, missingHeaders };
}

export const missingRequired = (entity: ImportEntity, mapping: Mapping): string[] =>
  ENTITIES[entity].fields.filter((x) => x.required && !mapping[x.key]).map((x) => x.key);

/** Row of the file as `field key → raw text` through the mapping. */
export function applyMapping(
  headers: readonly string[],
  cells: readonly string[],
  mapping: Mapping,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, h] of Object.entries(mapping)) {
    const i = headerIndex(headers, h);
    if (i >= 0) out[k] = (cells[i] ?? '').trim();
  }
  return out;
}
