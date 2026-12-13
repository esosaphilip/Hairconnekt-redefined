// apps/mobile/src/types/team.ts
// 1.0.7 Salon & Barbershop — team mode contracts.
// Shapes mirror the backend responses exactly (see apps/backend/src/providers/staff.service.ts).

export type EmailStatus = 'none' | 'active' | 'off';

export type AbsenceReason = 'Urlaub' | 'Krank' | 'Sonstiges';

/** A single weekday in a staff member's schedule (response form, times serialized). */
export interface StaffScheduleDay {
  dayOfWeek: number; // 0 = Sunday … 6 = Saturday
  isOpen: boolean;
  openTime: string | null;
  closeTime: string | null;
}

/** A single weekday in a schedule payload (request form, times optional). */
export interface StaffScheduleDayInput {
  dayOfWeek: number;
  isOpen: boolean;
  openTime?: string;
  closeTime?: string;
}

/** A service offered by a staff member (id + display name). */
export interface StaffServiceRef {
  id: string;
  name: string;
}

/** An absence block of a staff member. */
export interface StaffAbsence {
  id: string;
  startDate: string;
  endDate: string;
  reason: string;
}

/** Server-serialized staff row (GET /providers/me/staff). */
export interface Staff {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  email: string | null;
  emailStatus: EmailStatus;
  isOwner: boolean;
  isBookable: boolean;
  sortOrder: number;
  services: StaffServiceRef[];
  schedule: StaffScheduleDay[];
  absences: StaffAbsence[];
  upcomingBookingCount: number;
}

/** Compact booking summary returned when deleting a staff member with future bookings. */
export interface StaffBookingSummary {
  id: string;
  date: string;
  time: string;
  clientDisplayName: string | null;
  services: string[];
}

/** An absence date range, as surfaced on public cards. */
export interface AbsenceRange {
  startDate: string;
  endDate: string;
}

/** Public staff card (GET /providers/:id/staff, anonymous). */
export interface PublicStaffListItem {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  workingDaysLabel: string;
  absence: AbsenceRange | null;
}

/** Public team member nested in the provider profile (GET /providers/:id). */
export interface PublicTeamMember {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  serviceNames: string[];
  absence: AbsenceRange | null;
}

/** A single bookable slot for team mode (GET /providers/:id/slots). */
export interface TeamSlot {
  time: string;
  startTime: string;
  available: boolean;
  isAvailable: boolean;
}

/** A suggested alternative slot returned with a 409 conflict. */
export interface SlotAlternative {
  date: string;
  time: string;
}

/** Team setup status (GET /providers/me/setup-status). */
export interface SetupStatus {
  featureEnabled: boolean;
  teamMode: boolean;
  bookable: boolean;
  missing: Array<'staff' | 'services' | 'hours'>;
}

/** Request payloads. */

export interface CreateStaffInput {
  displayName: string;
  avatarUrl?: string;
  email?: string | null;
  emailConsent?: boolean;
  serviceIds: string[];
  schedule: StaffScheduleDayInput[];
  isOwner?: boolean;
}

export interface UpdateStaffInput {
  displayName?: string;
  avatarUrl?: string | null;
  email?: string | null;
  emailConsent?: boolean;
  serviceIds?: string[];
  schedule?: StaffScheduleDayInput[];
  isBookable?: boolean;
}

export interface CreateAbsenceInput {
  startDate: string;
  endDate: string;
  reason: AbsenceReason;
}

export interface AcceptBookingInput {
  staffId?: string;
}

export interface CreateBookingInput {
  providerId: string;
  serviceIds: string[];
  scheduledDate: string;
  scheduledTime: string;
  isMobile: boolean;
  staffId?: string;
  clientNotes?: string;
  addressId?: string;
}

export interface ListPublicStaffOptions {
  serviceIds?: string[];
}

export interface GetSlotsOptions {
  serviceIds?: string[];
  staffId?: string;
}

/** Slots response (team mode adds an optional next available date). */
export interface SlotsResponse {
  date: string;
  providerId: string;
  slots: TeamSlot[];
  nextAvailableDate?: string;
}

export type TeamErrorCode =
  | 'FEATURE_DISABLED'
  | 'STAFF_HAS_FUTURE_BOOKINGS'
  | 'SLOT_TAKEN'
  | 'STAFF_NOT_AVAILABLE'
  | 'NO_STAFF_AVAILABLE'
  | 'BOOKING_CHANGED'
  | 'VALIDATION'
  | 'UNKNOWN'
  | 'NETWORK';
