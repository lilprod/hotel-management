/** Row messages of the import report (fr / en): an issue is stored as a code + parameters. */
import { ENTITIES, type ImportEntity } from './fields.js';
import type { Issue } from './types.js';

export type Locale = 'fr' | 'en';

type Msg = { fr: string; en: string };

const M: Record<string, Msg> = {
  REQUIRED: { fr: 'Valeur obligatoire manquante', en: 'Required value is missing' },
  INVALID_VALUE: { fr: 'Valeur invalide : {message}', en: 'Invalid value: {message}' },
  DATE_FORMAT: { fr: 'Date « {value} » illisible : utilisez JJ/MM/AAAA', en: 'Date "{value}" not understood: use DD/MM/YYYY' },
  DATE_INVALID: { fr: 'Date « {value} » inexistante au calendrier', en: 'Date "{value}" does not exist' },
  AMOUNT_INVALID: { fr: 'Montant « {value} » invalide (entier en XOF attendu)', en: 'Amount "{value}" is invalid (whole XOF expected)' },
  AMOUNT_NEGATIVE: { fr: 'Montant « {value} » négatif refusé', en: 'Negative amount "{value}" refused' },
  AMOUNT_DECIMAL: { fr: 'Montant « {value} » avec décimales refusé : le franc CFA est un entier', en: 'Amount "{value}" with decimals refused: the CFA franc is a whole number' },
  AMOUNT_ZERO: { fr: 'Montant nul refusé', en: 'Zero amount refused' },
  INTEGER_INVALID: { fr: '« {value} » n’est pas un nombre entier', en: '"{value}" is not a whole number' },
  INTEGER_RANGE: { fr: '{value} hors des bornes ({min} à {max})', en: '{value} out of range ({min} to {max})' },
  QUANTITY_INVALID: { fr: 'Quantité « {value} » invalide (3 décimales au plus)', en: 'Quantity "{value}" invalid (at most 3 decimals)' },
  PHONE_INVALID: { fr: 'Téléphone « {value} » invalide : 8 chiffres togolais ou numéro international avec +', en: 'Phone "{value}" invalid: 8 Togolese digits or an international number with +' },
  PHONE_PREFIX: { fr: 'Numéro togolais « {value} » au préfixe inhabituel (attendu 2, 7 ou 9)', en: 'Togolese number "{value}" has an unusual prefix (2, 7 or 9 expected)' },
  EMAIL_INVALID: { fr: 'Adresse e-mail « {value} » invalide', en: 'E-mail address "{value}" is invalid' },
  BOOLEAN_INVALID: { fr: '« {value} » : répondre oui ou non', en: '"{value}": answer yes or no' },
  GENDER_INVALID: { fr: 'Sexe « {value} » inconnu (M, F, X)', en: 'Gender "{value}" unknown (M, F, X)' },
  COUNTRY_INVALID: { fr: 'Pays ou nationalité « {value} » inconnu : code ISO à deux lettres attendu (TG, BJ…)', en: 'Country or nationality "{value}" unknown: two-letter ISO code expected (TG, BJ…)' },
  DUPLICATE_REF_IN_FILE: { fr: 'Même référence externe que la ligne {first} du fichier', en: 'Same external reference as row {first} of the file' },
  DUPLICATE_KEY_IN_FILE: { fr: 'Même clé que la ligne {first} du fichier', en: 'Same key as row {first} of the file' },
  DUPLICATE_IN_FILE: { fr: 'Doublon dans le fichier', en: 'Duplicate inside the file' },
  EXISTS_LEFT_AS_IS: { fr: 'Existe déjà : laissé tel quel', en: 'Already exists: left untouched' },
  UNCHANGED: { fr: 'Déjà à jour : rien à modifier', en: 'Already up to date: nothing to change' },
  DUPLICATE_SKIPPED: { fr: 'Doublon probable ({count}) : ligne ignorée, fusion à décider dans la fiche client', en: 'Probable duplicate ({count}): row skipped, merge to be decided in the guest screen' },
  DUPLICATE_CREATED: { fr: 'Doublon probable ({count}) : créé quand même, fusion proposée dans les doublons', en: 'Probable duplicate ({count}): created anyway, merge proposed in the duplicates screen' },
  GUEST_ANONYMIZED: { fr: 'Client anonymisé : modification impossible', en: 'Anonymised guest: cannot be modified' },
  ROOM_TYPE_UNKNOWN: { fr: 'Type de chambre « {value} » inconnu dans cet établissement', en: 'Room type "{value}" unknown in this property' },
  ROOM_STATUS_UNKNOWN: { fr: 'Statut « {value} » inconnu (actif, inactif, propre, sale)', en: 'Status "{value}" unknown (active, inactive, clean, dirty)' },
  QUOTA_UNITS: { fr: 'Quota d’unités du forfait atteint ({used}/{limit})', en: 'Plan unit quota reached ({used}/{limit})' },
  ROOM_HK_NOT_APPLIED: { fr: 'Chambre créée ; état de ménage « {value} » non appliqué', en: 'Room created; housekeeping status "{value}" not applied' },
  MEAL_PLAN_UNKNOWN: { fr: 'Formule repas « {value} » inconnue (RO, BB, HB, FB)', en: 'Meal plan "{value}" unknown (RO, BB, HB, FB)' },
  PERIOD_INCOMPLETE: { fr: 'Période incomplète : renseignez début et fin', en: 'Incomplete period: give both start and end' },
  PERIOD_REVERSED: { fr: 'La fin de période précède son début', en: 'The period ends before it starts' },
  SEASON_UNKNOWN: { fr: 'Période « {value} » inconnue : ajoutez ses dates', en: 'Period "{value}" unknown: add its dates' },
  SEASON_DATES_DIFFER: { fr: 'La période « {value} » existe avec d’autres dates ({from} → {to})', en: 'Period "{value}" exists with other dates ({from} → {to})' },
  PLAN_WILL_BE_CREATED: { fr: 'Le plan tarifaire « {value} » sera créé', en: 'Rate plan "{value}" will be created' },
  SEASON_WILL_BE_CREATED: { fr: 'La période « {value} » sera créée', en: 'Period "{value}" will be created' },
  RESERVATION_PAST: { fr: 'Réservation passée refusée : l’arrivée précède la date comptable ({businessDate})', en: 'Past reservation refused: arrival is before the business date ({businessDate})' },
  DEPARTURE_BEFORE_ARRIVAL: { fr: 'Le départ doit suivre l’arrivée (nuits : arrivée incluse, départ exclu)', en: 'Departure must be after arrival (nights: arrival included, departure excluded)' },
  STAY_TOO_LONG: { fr: 'Séjour de plus de 365 nuits refusé', en: 'Stay longer than 365 nights refused' },
  RATE_PLAN_UNKNOWN: { fr: 'Plan tarifaire « {value} » inconnu ou inactif', en: 'Rate plan "{value}" unknown or inactive' },
  ROOM_UNKNOWN: { fr: 'Chambre « {value} » inconnue ou inactive', en: 'Room "{value}" unknown or inactive' },
  ROOM_TYPE_MISMATCH: { fr: 'La chambre « {value} » n’est pas de ce type', en: 'Room "{value}" is not of this type' },
  COMPANY_UNKNOWN: { fr: 'Société « {value} » introuvable (NIF ou raison sociale)', en: 'Company "{value}" not found (tax id or name)' },
  METHOD_UNKNOWN: { fr: 'Mode de paiement « {value} » inconnu (Mixx, Moov Money, espèces, carte, virement)', en: 'Payment method "{value}" unknown (Mixx, Moov Money, cash, card, transfer)' },
  DEPOSIT_DATE_FUTURE: { fr: 'Date d’acompte postérieure à la date comptable ({businessDate})', en: 'Deposit date is after the business date ({businessDate})' },
  PERIOD_CLOSED: { fr: 'Période comptable {period} clôturée : acompte daté du {date} refusé, saisissez-le dans la période ouverte', en: 'Accounting period {period} is closed: deposit dated {date} refused, post it in the open period' },
  NO_CASH_SESSION: { fr: 'Paiement en espèces : ouvrez d’abord une session de caisse', en: 'Cash payment: open a cash session first' },
  DEPOSIT_REFERENCE_USED: { fr: 'Référence d’acompte « {value} » déjà utilisée par un autre paiement', en: 'Deposit reference "{value}" already used by another payment' },
  DEPOSIT_IGNORED: { fr: 'Acompte ignoré : aucun montant', en: 'Deposit ignored: no amount' },
  ALREADY_IMPORTED: { fr: 'Déjà importée (réservation {number}) : ignorée', en: 'Already imported (reservation {number}): skipped' },
  ALREADY_IMPORTED_DEPOSIT: { fr: 'Réservation {number} déjà importée : seul l’acompte manquant est enregistré', en: 'Reservation {number} already imported: only the missing deposit is recorded' },
  GUEST_MATCHED: { fr: 'Client existant retrouvé (même e-mail ou téléphone) : réutilisé', en: 'Existing guest found (same e-mail or phone): reused' },
  PRICE_ESTIMATE: { fr: 'Prix calculé par la grille tarifaire : {total} {currency}', en: 'Price from the rate grid: {total} {currency}' },
  ROOM_UNAVAILABLE: { fr: 'Chambre indisponible le {date} ({reason})', en: 'Room unavailable on {date} ({reason})' },
  NO_AVAILABILITY: { fr: 'Plus de disponibilité pour ce type le {date}', en: 'No availability left for this type on {date}' },
  ROOM_CONFLICT_IN_FILE: { fr: 'Chambre déjà prise le {date} par une autre ligne du fichier', en: 'Room already taken on {date} by another row of the file' },
  ENGINE_WARNING: { fr: '{message}', en: '{message}' },
  DEPOSIT_POSTED_ON_OPEN_DAY: { fr: 'Acompte du {date} enregistré à la date comptable ouverte ({businessDate})', en: 'Deposit of {date} recorded on the open business date ({businessDate})' },
  WAREHOUSE_UNKNOWN: { fr: 'Entrepôt « {value} » inconnu dans cet établissement', en: 'Warehouse "{value}" unknown in this property' },
  NO_WAREHOUSE: { fr: 'Aucun entrepôt pour recevoir le stock initial : créez-en un ou choisissez-le', en: 'No warehouse to receive the initial stock: create one or choose it' },
  INITIAL_STOCK_IGNORED: { fr: 'Article existant : stock initial ignoré (utilisez un inventaire)', en: 'Existing item: initial stock ignored (use a stock count)' },
  UNEXPECTED: { fr: 'Erreur inattendue : {message}', en: 'Unexpected error: {message}' },
};

const fill = (tpl: string, params: Record<string, string | number> = {}) =>
  tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''));

/** Text of an issue; codes coming from the business services show the service message. */
export function renderIssue(i: Issue, locale: Locale): string {
  const m = M[i.code];
  if (m) return fill(m[locale], i.params);
  if (i.params?.message !== undefined) return String(i.params.message);
  return i.code;
}

export const knownCodes = (): string[] => Object.keys(M);

/** Label of a field of an entity (header of the template). */
export function fieldLabel(entity: ImportEntity, key: string | null, locale: Locale): string {
  if (!key) return '';
  const f = ENTITIES[entity].fields.find((x) => x.key === key);
  return f ? f[locale] : key;
}
