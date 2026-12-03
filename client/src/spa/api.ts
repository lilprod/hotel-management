import { apiClient } from '../auth/session';
import { get, patch, post, qs } from '../reservations/api';

export { get, post, qs };

/** Spa API (`/api/v1/t/spa`), mirroring the server schemas (L13). */
export const sget = <T>(path: string) => get<T>(`/spa${path}`);
export const spost = <T>(path: string, body?: unknown) => post<T>(`/spa${path}`, body);
export const spatch = <T>(path: string, body?: unknown) => patch<T>(`/spa${path}`, body);
export const sput = <T>(path: string, body?: unknown) => apiClient.put<T>(`/spa${path}`, body);
export const sdel = <T>(path: string) => apiClient.delete<T>(`/spa${path}`);

export const SPA_EVENT_TYPES = ['spa.appointment_changed', 'spa.planning_changed'] as const;

export const sKeys = {
  all: ['spa'] as const,
  services: ['spa', 'services'] as const,
  therapists: ['spa', 'therapists'] as const,
  rooms: ['spa', 'rooms'] as const,
  unavailabilities: ['spa', 'unavailabilities'] as const,
  planning: ['spa', 'planning'] as const,
  appointments: ['spa', 'appointments'] as const,
  availability: ['spa', 'availability'] as const,
  packages: ['spa', 'packages'] as const,
  packageBookings: ['spa', 'package-bookings'] as const,
  records: ['spa', 'records'] as const,
  reports: ['spa', 'reports'] as const,
};

export type I18n = { fr: string; en?: string };
export type Gender = 'F' | 'M';
export type AppointmentStatus =
  | 'BOOKED'
  | 'CONFIRMED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'NO_SHOW';
export const APPOINTMENT_STATUSES: readonly AppointmentStatus[] = [
  'BOOKED',
  'CONFIRMED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
];

export interface SpaService {
  id: string;
  propertyId: string;
  name: I18n;
  label: string;
  description: Partial<I18n> | null;
  category: string | null;
  durationMin: number;
  prepMin: number;
  bufferMin: number;
  price: number;
  currency: string;
  taxId: string | null;
  requiredSkill: string | null;
  roomTypeRequired: string | null;
  preferredTherapistGender: Gender | null;
  allergens: string[];
  contraindications: string[];
  isActive: boolean;
}

export interface Therapist {
  id: string;
  employeeId: string;
  propertyId: string | null;
  name: string;
  gender: Gender | null;
  skills: string[];
  color: string | null;
  isActive: boolean;
  hours: { weekday: number; start: string; end: string }[];
}

export interface TreatmentRoom {
  id: string;
  propertyId: string;
  name: string;
  capabilities: string[];
  isActive: boolean;
}

export interface Unavailability {
  id: string;
  kind: 'ABSENCE' | 'MAINTENANCE' | 'CLOSURE';
  therapistId: string | null;
  treatmentRoomId: string | null;
  localStart: string;
  localEnd: string;
  reason: string | null;
}

export interface Slot {
  start: string;
  end: string;
  localStart: string;
  localEnd: string;
  therapistId: string;
  therapistName: string;
  therapistGender: Gender | null;
  roomId: string | null;
  roomName: string | null;
  genderMatch: boolean;
}

export interface SpaAlert {
  kind: 'ALLERGY' | 'CONTRAINDICATION' | 'RECORDED_CONTRAINDICATION' | 'BLACKLIST';
  item?: string;
  label?: string;
  allergy?: string;
  restricted?: boolean;
  detail?: string;
}

export interface Appointment {
  id: string;
  propertyId: string;
  guestId: string;
  guestName: string;
  serviceId: string;
  serviceName: string;
  therapistId: string;
  therapistName: string;
  treatmentRoomId: string | null;
  treatmentRoomName: string | null;
  guestVip?: boolean;
  startAt: string;
  endAt: string;
  localStart?: string;
  localEnd?: string;
  status: AppointmentStatus;
  price: number | null;
  currency: string;
  feeAmount: number | null;
  settlement: 'ROOM' | 'PAID' | 'PACKAGE' | 'NONE' | null;
  settledAt: string | null;
  folioId: string | null;
  stayId: string | null;
  packageEntitlementId: string | null;
  reversedAt: string | null;
  allergyAlerts: SpaAlert[] | null;
  preferences: { gender?: Gender; pressure?: string; note?: string } | null;
  notes: string | null;
  cancelReason?: string | null;
  hasRecord?: boolean;
}

export interface Planning {
  date: string;
  timezone: string;
  therapists: (Pick<Therapist, 'id' | 'name' | 'gender' | 'skills' | 'color'> & {
    hours: { startMin: number; endMin: number }[];
  })[];
  rooms: Pick<TreatmentRoom, 'id' | 'name' | 'capabilities'>[];
  appointments: Appointment[];
  unavailabilities: Unavailability[];
}

export interface PackageComponent {
  id?: string;
  type: 'ROOM_NIGHT' | 'SPA' | 'MEAL' | 'ACTIVITY';
  refId: string | null;
  qty: number;
  revenueShare: number;
  label?: string | null;
}
export interface Package {
  id: string;
  propertyId: string;
  code: string | null;
  name: I18n;
  label: string;
  price: number;
  currency: string;
  roomTypeId: string | null;
  ratePlanId: string | null;
  isActive: boolean;
  roomTypeName?: string | null;
  nights?: number;
  components: PackageComponent[];
  breakdown: { type: string; department: string; amount: number }[];
}
export interface PackageBooking {
  id: string;
  packageId: string;
  packageName?: string;
  reservationId: string;
  reservationNumber?: string | null;
  guestId: string;
  guestName?: string;
  arrival: string;
  departure: string;
  status: 'BOOKED' | 'CANCELLED';
  price: number;
  currency: string;
  entitlements: {
    id: string;
    type: string;
    refId: string | null;
    qty: number;
    used: number;
    remaining: number;
    amount: number;
  }[];
}

export interface TreatmentRecord {
  id: string;
  appointmentId: string;
  date: string;
  serviceName: string;
  therapistName: string;
  therapistNotes: string | null;
  contraindications: string | null;
}

export interface RevenueReport {
  currency: string;
  total: number;
  treatments: number;
  fees: number;
  completed: number;
  byTherapist: { id: string; name: string; count: number; revenue: number }[];
  byService: { id: string; name: string; count: number; revenue: number }[];
  byDay: { date: string; revenue: number }[];
}
export interface OccupancyReport {
  therapists: { id: string; name: string; availableMin: number; bookedMin: number; rate: number }[];
  rooms: { id: string; name: string; availableMin: number; bookedMin: number; rate: number }[];
  therapistRate: number;
  roomRate: number;
}

export const PAYMENT_METHODS = ['CASH', 'CARD', 'MIXX', 'MOOV_MONEY', 'BANK_TRANSFER'] as const;

/** `HH:mm` of a local stamp `YYYY-MM-DDTHH:mm`. */
export const hhmm = (stamp: string | undefined) => (stamp ? stamp.slice(11, 16) : '');
/** Local stamp of an ISO instant, falling back to UTC. */
export const stampOf = (a: { localStart?: string; startAt: string }) =>
  a.localStart ?? a.startAt.slice(0, 16);
