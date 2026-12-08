import { useQuery } from '@tanstack/react-query';

import { apiClient } from '../auth/session';
import i18n from '../i18n';

/** Customer portal API (`/api/v1/portal`): types mirror the server Zod schemas (L15). */

export type Lang = 'fr' | 'en';
export const currentLang = (): Lang => (i18n.language === 'en' ? 'en' : 'fr');

/** A fresh key per user intent: the server replays the first answer for the same key. */
export const newIdempotencyKey = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

export interface Money {
  amount: number;
  currency: string;
}

export interface UnitType {
  id: string;
  code: string;
  name: string;
  description: string | null;
  beds: string | null;
  sizeM2: number | null;
  maxAdults: number;
  maxChildren: number;
  amenities: string[];
  photos: string[];
  fromPrice: Money | null;
}

export interface SiteContent {
  hotel: {
    propertyId: string;
    name: string;
    city: string | null;
    address: string | null;
    phone: string | null;
    email: string | null;
    currency: string;
    checkinTime: string | null;
    checkoutTime: string | null;
    intro: string | null;
  };
  features: {
    booking: boolean;
    spa: boolean;
    restaurant: boolean;
    activities: boolean;
    loyalty: boolean;
  };
  unitTypes: UnitType[];
  spa: null | {
    text: string | null;
    services: { id: string; name: string; durationMin: number; price: number; currency: string }[];
  };
  restaurant: null | {
    text: string | null;
    outlets: { id: string; name: string; type: string }[];
  };
  activities: null | {
    text: string | null;
    items: {
      id: string;
      name: string;
      description: string | null;
      durationMin: number | null;
      pricePerPerson: number;
      currency: string;
    }[];
  };
}

export type DepositMethod = 'MIXX' | 'MOOV_MONEY' | 'BANK_TRANSFER';

export interface BookingOptions {
  deposit: {
    required: boolean;
    percent: number;
    methods: DepositMethod[];
    instructions: Partial<Record<DepositMethod, string>>;
  };
  holdHours: number;
  extras: {
    code: string;
    label: string;
    unit: 'STAY' | 'PERSON' | 'NIGHT' | 'PERSON_NIGHT';
    /** Catalogue price, TTC. */
    unitPrice: number;
  }[];
}

/** Stay + services priced by the server: the total and the deposit the booking will record. */
export interface BookingQuote {
  currency: string;
  stayTotal: number;
  extras: { code: string; label: string; qty: number; unitPrice: number; amount: number }[];
  extrasTotal: number;
  total: number;
  depositAmount: number;
}

/** A tax of a stay, as computed by the server from the tenant's tax rules. */
export interface TaxLine {
  code: string;
  name: string;
  inclusive: boolean;
  amount: number;
}

export interface AvailabilityItem {
  roomTypeId: string;
  name: string;
  description: string | null;
  beds: string | null;
  sizeM2: number | null;
  maxAdults: number;
  amenities: string[];
  photos: string[];
  ratePlans: {
    ratePlanId: string;
    name: string;
    mealPlan: string | null;
    /** TTC: what the guest pays, base of the deposit and of the stored reservation. */
    total: number;
    /** HT: the total without any tax. */
    subtotal: number;
    taxTotal: number;
    taxes: TaxLine[];
    /** Deposit announced by the server (percentage of `total`). */
    depositAmount: number;
    currency: string;
  }[];
}

export interface Availability {
  propertyId: string;
  arrival: string;
  departure: string;
  nights: number;
  options: BookingOptions;
  items: AvailabilityItem[];
}

export interface DepositView {
  id: string;
  amount: number;
  currency: string;
  method: DepositMethod;
  reference: string | null;
  status: 'SUBMITTED' | 'APPROVED' | 'REJECTED';
  rejectReason: string | null;
  createdAt: string;
}

export interface MyReservation {
  id: string;
  number: string;
  status:
    'PENDING' | 'CONFIRMED' | 'CHECKED_IN' | 'CHECKED_OUT' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  channel: string;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  currency: string;
  total: number;
  subtotal: number;
  taxTotal: number;
  taxes: TaxLine[];
  /** Part of the deposit still to be paid to reach the hotel's percentage. */
  depositDue: number;
  expiresAt: string | null;
  rooms: {
    id: string;
    roomType: string;
    roomNumber: string | null;
    adults: number;
    children: number;
  }[];
  deposits: DepositView[];
  isBooker: boolean;
  canModify: boolean;
  canCancel: boolean;
  canDeclareDeposit: boolean;
  cancelledAt: string | null;
}

export interface BookingBody {
  propertyId?: string;
  arrival: string;
  departure: string;
  rooms: { roomTypeId: string; ratePlanId?: string; adults: number; children: number }[];
  guest?: { firstName: string; lastName: string; email: string; phone?: string };
  extras: string[];
  notes?: string;
  payment:
    | { mode: 'AT_HOTEL' }
    | {
        mode: 'DEPOSIT';
        deposit: { method: DepositMethod; reference: string; attachmentFileId?: string };
      };
  locale: Lang;
  captchaToken?: string;
  website?: string;
}

export interface BookingResult {
  reservation: {
    id: string;
    number: string;
    status: string;
    arrival: string;
    departure: string;
    total: number;
    subtotal: number;
    taxTotal: number;
    taxes: TaxLine[];
    extras?: { code: string; label: string; qty: number; amount: number }[];
    extrasTotal?: number;
    currency: string;
    expiresAt: string;
  };
  deposit: { id: string; amount: number; status: string } | null;
}

export interface RequestBody {
  propertyId?: string;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  message?: string;
  locale: Lang;
  website?: string;
}

export const getSite = (locale: Lang) =>
  apiClient.get<SiteContent>(`/site?locale=${locale}`, { skipAuth: true });

/** Storefront content; `undefined` while loading or when the API is unreachable (demo content). */
export function useSite() {
  const lang = currentLang();
  const q = useQuery({
    queryKey: ['site', lang],
    queryFn: () => getSite(lang),
    staleTime: 60_000,
    retry: false,
  });
  // Anything that is not a storefront document (proxy error page, stale mock) counts as unknown.
  const site = q.data?.hotel && q.data.features ? q.data : undefined;
  return { site, status: q.status };
}

/** All sections are offered until the plan is known (never hide on a network hiccup). */
export function useFeatures(): SiteContent['features'] {
  const { site } = useSite();
  return (
    site?.features ?? {
      booking: true,
      spa: true,
      restaurant: true,
      activities: true,
      loyalty: true,
    }
  );
}

export function getAvailability(q: {
  arrival: string;
  departure: string;
  adults: number;
  children: number;
}) {
  const p = new URLSearchParams({
    arrival: q.arrival,
    departure: q.departure,
    adults: String(q.adults),
    children: String(q.children),
    locale: currentLang(),
  });
  return apiClient.get<Availability>(`/site/availability?${p.toString()}`, { skipAuth: true });
}

export function getBookingQuote(q: {
  propertyId: string;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  roomTypeId: string;
  ratePlanId: string;
  extras: string[];
}) {
  const p = new URLSearchParams({
    propertyId: q.propertyId,
    arrival: q.arrival,
    departure: q.departure,
    adults: String(q.adults),
    children: String(q.children),
    roomTypeId: q.roomTypeId,
    ratePlanId: q.ratePlanId,
    extras: q.extras.join(','),
    locale: currentLang(),
  });
  return apiClient.get<BookingQuote>(`/site/booking-quote?${p.toString()}`, { skipAuth: true });
}

export const createBooking = (body: BookingBody, key: string) =>
  apiClient.post<BookingResult>('/bookings', body, { headers: { 'Idempotency-Key': key } });

export const createRequest = (body: RequestBody, key: string) =>
  apiClient.post<{ id: string; status: string }>('/bookings/requests', body, {
    headers: { 'Idempotency-Key': key },
  });

/** Public contact form of the storefront (FIX-9): honeypot `website`, captcha, rate limited. */
export interface ContactBody {
  name: string;
  email: string;
  phone?: string;
  subject: string;
  message: string;
  locale: Lang;
  captchaToken?: string;
  website?: string;
}

export const sendContactMessage = (body: ContactBody, key: string) =>
  apiClient.post<{ id: string; status: string; createdAt: string }>('/contact', body, {
    headers: { 'Idempotency-Key': key },
  });

export function uploadReceipt(file: File) {
  const form = new FormData();
  form.append('file', file);
  return apiClient.post<{ fileId: string }>('/bookings/attachments', form);
}

// ───────────── signed-in guest ─────────────

export const meGet = <T>(path: string) => apiClient.get<T>(`/me${path}`);
export const mePost = <T>(path: string, body?: unknown, key?: string) =>
  apiClient.post<T>(
    `/me${path}`,
    body ?? {},
    key ? { headers: { 'Idempotency-Key': key } } : undefined,
  );
export const mePatch = <T>(path: string, body: unknown) => apiClient.patch<T>(`/me${path}`, body);

export const qk = {
  reservations: (scope: string) => ['me', 'reservations', scope] as const,
  reservation: (id: string) => ['me', 'reservation', id] as const,
  stay: ['me', 'stay'] as const,
  requests: ['me', 'requests'] as const,
  invoices: ['me', 'invoices'] as const,
  payments: ['me', 'payments'] as const,
  loyalty: ['me', 'loyalty'] as const,
  consents: ['me', 'consents'] as const,
  deletion: ['me', 'deletion'] as const,
  all: ['me'] as const,
};

export interface StayView {
  stayId: string;
  propertyId: string;
  reservationId: string;
  roomNumber: string | null;
  departure: string;
  /** Establishment timezone: slot times are shown in it. */
  timezone?: string;
}

export interface StayServices {
  restaurant: boolean;
  spa: boolean;
  activities: boolean;
}

export interface SpaTreatment {
  id: string;
  name: string;
  description: string | null;
  durationMin: number;
  price: number;
  currency: string;
}

export interface TableOutlet {
  id: string;
  name: string;
  type: string;
}

export interface ActivitySlot {
  id: string;
  name: string;
  startAt: string;
  endAt: string;
  remaining: number;
  pricePerPerson: number;
  currency: string;
}

export interface GuestRequest {
  id: string;
  type: 'ROOM_SERVICE' | 'AMENITY' | 'MAINTENANCE' | 'OTHER';
  details: string | null;
  status: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
  createdAt: string;
  updatedAt: string;
}

export interface Invoice {
  id: string;
  number: string;
  kind: 'INVOICE' | 'CREDIT_NOTE';
  issueDate: string;
  currency: string;
  total: number;
  status: string;
}

export interface Payment {
  id: string;
  receiptNumber: string | null;
  method: string;
  amount: number;
  currency: string;
  reference: string | null;
  isDeposit: boolean;
  at: string;
}

export interface ConsentState {
  current: { purpose: 'MARKETING' | 'PROFILING'; granted: boolean; at: string | null }[];
  history: { purpose: 'MARKETING' | 'PROFILING'; granted: boolean; at: string; source: string }[];
}

export interface DataRequest {
  id: string;
  status: 'PENDING' | 'DONE' | 'REJECTED';
  note: string | null;
  decisionNote: string | null;
  createdAt: string;
}
