/**
 * CRM (L9, OP-30..OP-34): purposes, communication kinds, usual preference keys and the alert
 * indicator shared by the server (Zod) and the staff client (labels).
 */
import { z } from 'zod';

type Labels = { fr: string; en: string };

/** Consent purposes (doc 04 `consents.purpose`). */
export const CONSENT_PURPOSES = ['MARKETING', 'PROFILING'] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];
export const CONSENT_PURPOSE_LABELS: Record<ConsentPurpose, Labels> = {
  MARKETING: { fr: 'Communications marketing', en: 'Marketing communications' },
  PROFILING: { fr: 'Profilage et personnalisation', en: 'Profiling and personalisation' },
};

/** What the journal holds (e-mails sent by the platform are `MESSAGE`). */
export const COMMUNICATION_KINDS = ['MESSAGE', 'NOTE', 'CALL', 'SPECIAL_REQUEST'] as const;
export type CommunicationKind = (typeof COMMUNICATION_KINDS)[number];
export const COMMUNICATION_KIND_LABELS: Record<CommunicationKind, Labels> = {
  MESSAGE: { fr: 'Message envoyé', en: 'Message sent' },
  NOTE: { fr: 'Note', en: 'Note' },
  CALL: { fr: 'Appel', en: 'Call' },
  SPECIAL_REQUEST: { fr: 'Demande spéciale', en: 'Special request' },
};
/** Kinds staff can add by hand. */
export const MANUAL_COMMUNICATION_KINDS = ['NOTE', 'CALL', 'SPECIAL_REQUEST'] as const;

/** Usual guest preference keys (free keys are accepted too: `^[a-z][a-z0-9_.]{0,59}$`, e.g. `notify.all`). */
export const PREFERENCE_KEYS = ['pillow', 'diet', 'allergies', 'floor', 'bed'] as const;
export type PreferenceKey = (typeof PREFERENCE_KEYS)[number];
export const PREFERENCE_LABELS: Record<PreferenceKey, Labels> = {
  pillow: { fr: 'Oreiller', en: 'Pillow' },
  diet: { fr: 'Régime alimentaire', en: 'Diet' },
  allergies: { fr: 'Allergies', en: 'Allergies' },
  floor: { fr: 'Étage', en: 'Floor' },
  bed: { fr: 'Lit', en: 'Bed' },
};
/** Preference whose content raises the allergy alert (EX-44). */
export const ALLERGY_PREFERENCE_KEY: PreferenceKey = 'allergies';

export const preferenceKeySchema = z.string().regex(/^[a-z][a-z0-9_.]{0,59}$/);
export const preferenceValueSchema = z.union([
  z.string().trim().min(1).max(500),
  z.array(z.string().trim().min(1).max(100)).min(1).max(30),
]);

/** Alerts raised by a guest profile and propagated to the reservation / arrivals screens (EX-44, EX-45). */
export const guestAlertsSchema = z.object({
  blacklisted: z.boolean(),
  vip: z.boolean(),
  /** Allergies as readable strings (empty = none known). */
  allergies: z.array(z.string()),
});
export type GuestAlerts = z.infer<typeof guestAlertsSchema>;

/** Flattens a stored allergy preference (string or list, `,` / `;` separated) into a list. */
export function allergyList(value: unknown): string[] {
  const parts = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,;\n]/)
      : [];
  return parts
    .filter((p): p is string => typeof p === 'string')
    .map((p) => p.trim())
    .filter(Boolean);
}
