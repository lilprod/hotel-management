import { get, patch, post, qs } from '../reservations/api';

export { get, patch, post, qs };

/** Reception queues of the customer portal (`/api/v1/t/portal`, L15). */
export const pget = <T>(path: string) => get<T>(`/portal${path}`);
export const ppost = <T>(path: string, body?: unknown) => post<T>(`/portal${path}`, body ?? {});
export const ppatch = <T>(path: string, body?: unknown) => patch<T>(`/portal${path}`, body);

/** Realtime events the queues refresh on (`department` room FRONT_DESK). */
export const PORTAL_EVENT_TYPES = [
  'portal.booking.created',
  'portal.deposit.declared',
  'portal.booking_request.created',
  'portal.guest_request.created',
  'portal.data_request.created',
  'portal.contact_message.created',
] as const;

export const pKeys = {
  all: ['portal-desk'] as const,
  summary: ['portal-desk', 'summary'] as const,
  list: (name: string) => ['portal-desk', 'list', name] as const,
};

export type DepositMethod = 'MIXX' | 'MOOV_MONEY' | 'BANK_TRANSFER';

export interface Deposit {
  id: string;
  amount: number;
  currency: string;
  method: DepositMethod;
  reference: string | null;
  status: 'SUBMITTED' | 'APPROVED' | 'REJECTED';
  rejectReason: string | null;
  createdAt: string;
}

export interface DeskSummary {
  bookings: number;
  deposits: number;
  requests: number;
  guestRequests: number;
  dataRequests: number;
  contactMessages: number;
}

export interface PortalBooking {
  id: string;
  number: string;
  status: 'PENDING' | 'CONFIRMED' | 'CANCELLED';
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  notes: string | null;
  total: number;
  currency: string;
  expiresAt: string | null;
  createdAt: string;
  guest: { id: string; firstName: string; lastName: string; email: string | null; phone: string | null } | null;
  rooms: string[];
  deposits: Deposit[];
}

export interface DepositRow extends Deposit {
  reviewedAt: string | null;
  attachmentUrl: string | null;
  reservation: {
    id: string;
    number: string;
    status: string;
    arrival: string;
    departure: string;
    guest: { firstName: string; lastName: string; phone: string | null } | null;
  };
}

export interface BookingRequestRow {
  id: string;
  status: 'PENDING' | 'CONVERTED' | 'DECLINED';
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  message: string | null;
  reservationId: string | null;
  declineReason: string | null;
  createdAt: string;
}

export interface GuestRequestRow {
  id: string;
  type: 'ROOM_SERVICE' | 'AMENITY' | 'MAINTENANCE' | 'OTHER';
  details: string | null;
  status: 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
  guestName: string;
  roomNumber: string | null;
  createdAt: string;
}

export interface DataRequestRow {
  id: string;
  status: 'PENDING' | 'DONE' | 'REJECTED';
  guestId: string;
  guestName: string;
  note: string | null;
  decisionNote: string | null;
  createdAt: string;
}

export type ContactStatus = 'NEW' | 'HANDLED';

/** A message of the storefront contact form (FIX-9). */
export interface ContactMessageRow {
  id: string;
  propertyId: string;
  guestId: string | null;
  name: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string;
  locale: string;
  status: ContactStatus;
  handledBy: string | null;
  handledByName: string | null;
  handledAt: string | null;
  createdAt: string;
}
