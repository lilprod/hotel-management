/**
 * Default SYSCOHADA (revised, 2017) chart of accounts for a hotel and default mappings (L22a,
 * EX-50). Every account flagged `toConfirm` is a proposal to validate with the chartered
 * accountant (doc 09 §10) — the tenant can rename, add or remap any of them.
 */

export interface DefaultAccount {
  code: string;
  name: string;
  accountClass: string;
  /** Treasury journal of cash / bank / mobile-money accounts. */
  journalCode?: string;
  toConfirm?: boolean;
  description?: string;
}

export const DEFAULT_CHART: readonly DefaultAccount[] = [
  { code: '401', name: 'Fournisseurs, dettes en compte', accountClass: '4' },
  { code: '411', name: 'Clients', accountClass: '4', description: 'Comptes débiteurs (city ledger), un compte auxiliaire par entreprise' },
  {
    code: '4111',
    name: 'Clients hébergés (en-maison)',
    accountClass: '4',
    toConfirm: true,
    description: 'Main courante : séjours et consommations non encore encaissés',
  },
  {
    code: '419',
    name: 'Clients créditeurs — avances et acomptes reçus',
    accountClass: '4',
  },
  {
    code: '4198',
    name: 'Clients — points de fidélité à accorder',
    accountClass: '4',
    toConfirm: true,
    description: 'Dette de fidélité soldée par les règlements en points',
  },
  { code: '4431', name: 'État, TVA facturée sur ventes', accountClass: '4' },
  {
    code: '4432',
    name: 'État, TVA facturée sur prestations de services',
    accountClass: '4',
    toConfirm: true,
  },
  {
    code: '447',
    name: 'État, taxe de séjour à reverser',
    accountClass: '4',
    toConfirm: true,
    description: 'Collectivité bénéficiaire et assiette à confirmer (doc 09 §3)',
  },
  { code: '521', name: 'Banques', accountClass: '5', journalCode: 'BQ' },
  {
    code: '5521',
    name: 'Monnaie électronique — Mixx by Yas',
    accountClass: '5',
    journalCode: 'MX',
    toConfirm: true,
    description: 'SYSCOHADA révisé 552 ; certains cabinets utilisent 585',
  },
  {
    code: '5522',
    name: 'Monnaie électronique — Moov Money',
    accountClass: '5',
    journalCode: 'MV',
    toConfirm: true,
    description: 'SYSCOHADA révisé 552 ; certains cabinets utilisent 585',
  },
  { code: '571', name: 'Caisse', accountClass: '5', journalCode: 'CA' },
  {
    code: '585',
    name: 'Virements de fonds',
    accountClass: '5',
    toConfirm: true,
    description: 'Entrées et sorties de caisse hors encaissements (remise en banque, fonds)',
  },
  {
    code: '602',
    name: 'Achats de matières premières et fournitures liées',
    accountClass: '6',
    toConfirm: true,
  },
  {
    code: '603',
    name: 'Variations des stocks de biens achetés',
    accountClass: '6',
    toConfirm: true,
    description: 'Non alimenté en v1 : variation constatée à l’inventaire',
  },
  { code: '658', name: 'Charges diverses — manquants de caisse', accountClass: '6', toConfirm: true },
  { code: '7061', name: 'Prestations — hébergement', accountClass: '7' },
  { code: '7062', name: 'Prestations — restauration et bar', accountClass: '7', toConfirm: true },
  { code: '7063', name: 'Prestations — spa et bien-être', accountClass: '7' },
  { code: '7064', name: 'Prestations — activités et loisirs', accountClass: '7' },
  { code: '7065', name: 'Prestations — minibar', accountClass: '7', toConfirm: true },
  { code: '7066', name: 'Prestations — blanchisserie', accountClass: '7' },
  {
    code: '7068',
    name: 'Autres prestations (divers, pénalités)',
    accountClass: '7',
    toConfirm: true,
  },
  { code: '709', name: 'Rabais, remises et ristournes accordés', accountClass: '7' },
  { code: '758', name: 'Produits divers — excédents de caisse', accountClass: '7', toConfirm: true },
];

/** Keys of the `OTHER` mappings. */
export const OTHER_MAPPING_KEYS = [
  'GUEST_RECEIVABLE',
  'DEPOSITS',
  'CASH_SHORTAGE',
  'CASH_OVERAGE',
  'CASH_TRANSFER',
  'PURCHASES',
] as const;
export type OtherMappingKey = (typeof OTHER_MAPPING_KEYS)[number];

/** Payment methods that need a treasury (or liability) account; CITY_LEDGER uses the company's. */
export const MAPPED_PAYMENT_METHODS = [
  'CASH',
  'CARD',
  'BANK_TRANSFER',
  'MIXX',
  'MOOV_MONEY',
  'LOYALTY_POINTS',
] as const;

export const DEFAULT_OTHER_MAPPINGS: Record<OtherMappingKey, string> = {
  GUEST_RECEIVABLE: '4111',
  DEPOSITS: '419',
  CASH_SHORTAGE: '658',
  CASH_OVERAGE: '758',
  CASH_TRANSFER: '585',
  PURCHASES: '602',
};

export const DEFAULT_PAYMENT_MAPPINGS: Record<(typeof MAPPED_PAYMENT_METHODS)[number], string> = {
  CASH: '571',
  CARD: '521',
  BANK_TRANSFER: '521',
  MIXX: '5521',
  MOOV_MONEY: '5522',
  LOYALTY_POINTS: '4198',
};

/** Department code → revenue account (codes of the generated lines and of the demo departments). */
export const DEFAULT_DEPARTMENT_MAPPINGS: Record<string, string> = {
  ROOM: '7061',
  HEB: '7061',
  RES: '7062',
  RESTAURANT: '7062',
  BAR: '7062',
  SPA: '7063',
  ACT: '7064',
  ACTIVITY: '7064',
  MINIBAR: '7065',
  LAUNDRY: '7066',
  HK: '7066',
  EXTRA: '7068',
  OTHER: '7068',
  NO_SHOW: '7068',
  DISCOUNT: '709',
};

/** Labels of the department codes generated by the application (others use the department name). */
export const DEPARTMENT_LABELS: Record<string, string> = {
  ROOM: 'Hébergement',
  RESTAURANT: 'Restauration',
  BAR: 'Bar',
  SPA: 'Spa',
  ACTIVITY: 'Activités',
  MINIBAR: 'Minibar',
  LAUNDRY: 'Blanchisserie',
  EXTRA: 'Prestations diverses',
  OTHER: 'Autres prestations',
  NO_SHOW: 'Pénalités (no-show, annulation)',
  DISCOUNT: 'Remises',
};

/** Default account of a tax: percentage (VAT) → 4432, fixed amount (tourist tax) → 447. */
export const defaultTaxAccount = (type: string): string => (type === 'PERCENT' ? '4432' : '447');

/** Default auxiliary account: prefix + the first alphanumerics of the name, upper case. */
export function defaultAuxiliary(prefix: 'C' | 'F', name: string): string {
  const core = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 9);
  return `${prefix}${core || '0'}`;
}

/** Default analytic code of a property: initials of its name (« Hôtel 2 Février » → H2F). */
export function defaultPropertyCode(name: string): string {
  const words = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  const code = words.map((w) => (/^\d+$/.test(w) ? w : w[0])).join('').slice(0, 10);
  return code || 'PROP';
}

/** Default journal codes of sales, purchases and miscellaneous operations (setting `accounting.journals`). */
export const DEFAULT_JOURNALS = { sales: 'VT', purchases: 'HA', misc: 'OD' } as const;
