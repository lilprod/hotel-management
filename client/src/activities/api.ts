import { get, patch, post } from '../reservations/api';

export { qs } from '../reservations/api';

/** Activities API (`/api/v1/t/activities`), mirroring the server schemas (L13). */
export const aget = <T>(path: string) => get<T>(`/activities${path}`);
export const apost = <T>(path: string, body?: unknown) => post<T>(`/activities${path}`, body);
export const apatch = <T>(path: string, body?: unknown) => patch<T>(`/activities${path}`, body);

export const ACTIVITY_EVENT_TYPES = ['activities.slot_changed'] as const;

export const aKeys = {
  all: ['activities'] as const,
  list: ['activities', 'list'] as const,
  slots: ['activities', 'slots'] as const,
  bookings: ['activities', 'bookings'] as const,
  reports: ['activities', 'reports'] as const,
};

export const ACTIVITY_CATEGORIES = ['EXCURSION', 'SPORT', 'KIDS_CLUB', 'CULTURE', 'WELLNESS', 'OTHER'] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export interface Activity {
  id: string;
  propertyId: string;
  name: { fr: string; en?: string };
  label: string;
  category: ActivityCategory;
  currency: string;
  pricePerPerson: number;
  capacity: number;
  durationMin: number | null;
  guideName: string | null;
  meetingPoint: string | null;
  minAge: number | null;
  isActive: boolean;
}

export interface ActivitySlot {
  id: string;
  activityId: string;
  activityName: string;
  category: ActivityCategory;
  startAt: string;
  endAt: string;
  localStart?: string;
  localEnd?: string;
  capacity: number;
  booked: number;
  remaining: number;
  guideName: string | null;
  pricePerPerson: number;
  currency: string;
  isCancelled: boolean;
}

export interface ActivityBooking {
  id: string;
  slotId: string;
  activityName: string;
  startAt: string;
  /** Start in the time zone of the establishment (YYYY-MM-DDTHH:mm). */
  localStart?: string;
  guestId: string;
  guestName: string;
  stayId: string | null;
  participants: number;
  status: 'BOOKED' | 'ATTENDED' | 'NO_SHOW' | 'CANCELLED';
  currency: string;
  amount: number | null;
  settlement: 'ROOM' | 'PAID' | 'PACKAGE' | 'NONE' | null;
  settledAt: string | null;
  folioId: string | null;
}

export interface ActivitiesReport {
  currency: string;
  bookings: number;
  participants: number;
  revenue: number;
  byActivity: { id: string; name: string; bookings: number; participants: number; revenue: number }[];
}
