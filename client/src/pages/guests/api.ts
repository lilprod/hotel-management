import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

import type { ConsentPurpose, GuestAlerts } from '@hm/shared';

import { apiClient } from '../../auth/session';
import { get, qs } from '../../reservations/api';

/** CRM API (`/api/v1/t/guests`, `/companies`, L9): types mirror the server Zod schemas. */

export interface Guest {
  id: string;
  firstName: string;
  lastName: string;
  gender: string | null;
  birthDate: string | null;
  birthPlace: string | null;
  nationality: string | null;
  profession: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  idDocType: string | null;
  idDocNumberMasked: string | null;
  tags: string[];
  isBlacklisted: boolean;
  blacklistReason: string | null;
  blacklistedAt: string | null;
  vip: boolean;
  notes: string | null;
  alerts: GuestAlerts;
  anonymizedAt: string | null;
  createdAt: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Preference {
  key: string;
  value: unknown;
  updatedAt: string;
}

export type CommunicationKind = 'MESSAGE' | 'NOTE' | 'CALL' | 'SPECIAL_REQUEST';
export interface Communication {
  id: string;
  kind: CommunicationKind;
  channel: string;
  direction: 'INBOUND' | 'OUTBOUND';
  subject: string | null;
  body: string;
  templateCode: string | null;
  occurredAt: string;
  user: { id: string; name: string } | null;
}

export interface ConsentState {
  purpose: ConsentPurpose;
  granted: boolean;
  at: string | null;
  source: string | null;
}
export interface ConsentLine {
  id: string;
  purpose: ConsentPurpose;
  granted: boolean;
  at: string;
  source: string;
}
export interface Consents {
  current: ConsentState[];
  history: ConsentLine[];
}

export interface Stay {
  reservationId: string;
  number: string;
  status: string;
  role: 'BOOKER' | 'GUEST';
  arrival: string;
  departure: string;
  nights: number;
  rooms: { roomType: string; roomNumber: string | null }[];
  companyName: string | null;
  currency: string;
  invoiced: number;
  folios: { id: string; number: string; status: string; balance: number }[];
}

export interface Profile {
  guest: Guest;
  preferences: Preference[];
  stats: {
    stays: number;
    nights: number;
    lastDeparture: string | null;
    revenue: { currency: string; amount: number }[];
  };
  stays: Stay[];
  hasMoreStays: boolean;
  communications: Communication[];
  consents: ConsentState[];
  loyalty: {
    programId: string;
    programName: string;
    balance: number;
    lifetimePoints: number;
    tier: string | null;
  }[];
  hasPortalAccount: boolean;
}

export interface DuplicateGuest {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  birthDate: string | null;
  isBlacklisted: boolean;
  vip: boolean;
  reservations: number;
  createdAt: string;
}
export interface DuplicatePair {
  reasons: ('EMAIL' | 'PHONE' | 'NAME')[];
  score: number;
  a: DuplicateGuest;
  b: DuplicateGuest;
}

export const MERGEABLE_FIELDS = [
  'gender',
  'birthDate',
  'birthPlace',
  'nationality',
  'profession',
  'phone',
  'email',
  'address',
  'idDocType',
  'idDocNumber',
] as const;
export type MergeableField = (typeof MERGEABLE_FIELDS)[number];

export interface MergeReport {
  sourceId: string;
  targetId: string;
  moved: Record<string, number>;
  filledFields: string[];
  fieldConflicts: { field: string; kept: 'target' | 'source' }[];
  preferences: {
    moved: string[];
    united: string[];
    conflicts: { key: string; kept: 'target' | 'source' }[];
  };
  loyalty: { transferred: number; summed: { programId: string; points: number }[] };
  portalAccount: 'none' | 'moved' | 'kept_target' | 'source_disabled';
  blacklist: 'none' | 'inherited' | 'kept';
}
export interface MergePreview {
  source: DuplicateGuest;
  target: DuplicateGuest;
  report: MergeReport;
}

export interface Retention {
  retentionMonths: number;
  cutoff: string;
  items: { id: string; name: string; lastActivityAt: string }[];
}

export const crmKeys = {
  guests: ['crm', 'guests'] as const,
  list: (f: object) => ['crm', 'guests', 'list', f] as const,
  profile: (id: string) => ['crm', 'guest', id] as const,
  stays: (id: string) => ['crm', 'guest', id, 'stays'] as const,
  communications: (id: string, kind?: string) =>
    ['crm', 'guest', id, 'communications', kind ?? ''] as const,
  consents: (id: string) => ['crm', 'guest', id, 'consents'] as const,
  duplicates: ['crm', 'duplicates'] as const,
  retention: ['crm', 'retention'] as const,
  companies: ['crm', 'companies'] as const,
};

export interface GuestFilters {
  search?: string;
  blacklisted?: boolean;
  vip?: boolean;
  tag?: string;
}

/** Guest list with "load more" (cursor); a search returns one ranked page. */
export function useGuestList(filters: GuestFilters) {
  return useInfiniteQuery({
    queryKey: crmKeys.list(filters),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      get<Page<Guest>>(`/guests${qs({ ...filters, limit: 25, cursor: pageParam })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export const useProfile = (id: string) =>
  useQuery({ queryKey: crmKeys.profile(id), queryFn: () => get<Profile>(`/guests/${id}/profile`) });

export const useConsents = (id: string) =>
  useQuery({
    queryKey: crmKeys.consents(id),
    queryFn: () => get<Consents>(`/guests/${id}/consents`),
  });

export function useStays(id: string) {
  return useInfiniteQuery({
    queryKey: crmKeys.stays(id),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      get<Page<Stay>>(`/guests/${id}/stays${qs({ limit: 10, cursor: pageParam })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export function useCommunications(id: string, kind?: string) {
  return useInfiniteQuery({
    queryKey: crmKeys.communications(id, kind),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      get<Page<Communication>>(
        `/guests/${id}/communications${qs({ limit: 20, kind, cursor: pageParam })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export const useDuplicates = (enabled: boolean, guestId?: string) =>
  useQuery({
    queryKey: [...crmKeys.duplicates, guestId ?? ''],
    queryFn: () =>
      get<{ items: DuplicatePair[] }>(`/guests/duplicates${qs({ guestId, limit: 50 })}`),
    enabled,
  });

export const put = <T>(path: string, body?: unknown) => apiClient.put<T>(path, body);
export const del = <T>(path: string) => apiClient.delete<T>(path);

/** Preference value as an editable string (lists are comma separated). */
export function prefToText(value: unknown): string {
  return Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : '';
}

/** Editable string → stored value: allergies become a list, other keys stay text. */
export function textToPref(key: string, text: string): string | string[] {
  const t = text.trim();
  return key === 'allergies'
    ? t
        .split(/[,;\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
    : t;
}
