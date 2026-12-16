// apps/mobile/src/utils/teamOwnerBookings.ts
// Pure helpers behind the 1.0.7 M2 owner bookings screens (screens 9–13).
// No JSX, no I/O — everything here is unit-testable in isolation (see t28).
import type { BulkCompleteItem, BulkCompleteResult } from '@/types/team';
import { toHhMm } from '@/utils/teamOwner';

// ─── Screen 9: person line + calendar filter ──────────────────────────────────

export type OwnerBookingPersonLine =
  | { kind: 'name'; name: string }
  | { kind: 'open' }
  | { kind: 'none' };

export interface BookingPersonInput {
  teamMode: boolean;
  staff: { displayName?: string | null } | null;
}

/**
 * The person line of a booking row. Team UI only: a resolved name wins, a team
 * booking without a person reads „Teammitglied offen", and a classic provider
 * shows no person line at all.
 */
export function bookingPersonLine(input: BookingPersonInput): OwnerBookingPersonLine {
  if (!input.teamMode) return { kind: 'none' };
  const name = input.staff?.displayName?.trim();
  if (name) return { kind: 'name', name };
  return { kind: 'open' };
}

export interface BookingWithStaff {
  staff?: { id: string } | null;
}

/** „Alle" (null) returns every booking; a staff id returns only that person's. */
export function filterBookingsByStaff<T extends BookingWithStaff>(
  bookings: readonly T[],
  staffId: string | null,
): T[] {
  if (staffId == null) return [...bookings];
  return bookings.filter((booking) => booking.staff?.id === staffId);
}

// ─── Screens 10/12: eligible people + preselection ────────────────────────────

export interface BookingWithServices {
  services?: ReadonlyArray<{ id?: string | null }> | null;
}

/** The minimum of a staff row this module needs (keeps the helpers decoupled). */
export interface EligibilityMember {
  isBookable?: boolean;
  services?: ReadonlyArray<{ id: string }> | null;
}

const neededServiceIds = (booking: BookingWithServices): Set<string> => {
  const needed = new Set<string>();
  for (const service of booking.services ?? []) {
    if (service?.id) needed.add(service.id);
  }
  return needed;
};

const offersEveryService = (member: EligibilityMember, needed: Set<string>): boolean => {
  if (needed.size === 0) return true;
  const offered = new Set((member.services ?? []).map((service) => service.id));
  for (const id of needed) {
    if (!offered.has(id)) return false;
  }
  return true;
};

/** Bookable members who offer every booked service (order preserved). */
export function eligibleStaffForBooking<T extends EligibilityMember>(
  booking: BookingWithServices,
  staff: readonly T[],
): T[] {
  const needed = neededServiceIds(booking);
  return staff.filter((member) => member.isBookable === true && offersEveryService(member, needed));
}

/**
 * Members who do not offer every booked service (order preserved), regardless of
 * bookability. The reassign footer lists these names, so a member who does offer
 * the services but is switched to not bookable stays out of it.
 */
export function staffMissingBookedServices<T extends EligibilityMember>(
  booking: BookingWithServices,
  staff: readonly T[],
): T[] {
  const needed = neededServiceIds(booking);
  return staff.filter((member) => !offersEveryService(member, needed));
}

export interface BookingAssignment {
  staff?: { id: string } | null;
  requestedStaffId?: string | null;
}

/** The current assignment wins; otherwise the client's wish if it is selectable. */
export function preselectStaffId(
  booking: BookingAssignment,
  eligibleIds: readonly string[],
): string | null {
  const current = booking.staff?.id;
  if (current) return current;
  const requested = booking.requestedStaffId;
  if (requested && eligibleIds.includes(requested)) return requested;
  return null;
}

/** True when this member is the one the client explicitly asked for. */
export function isRequestedWish(
  booking: { requestedStaffId?: string | null },
  staffId: string,
): boolean {
  return booking.requestedStaffId != null && booking.requestedStaffId === staffId;
}

// ─── Screen 13: "open today" filter ───────────────────────────────────────────

export interface BookingTiming {
  totalMinutes?: number | null;
  scheduledTime?: string | null;
  services?: ReadonlyArray<{ durationMin?: number | null }> | null;
}

const minutesOf = (time: string | null | undefined): number => {
  const normalised = toHhMm(time);
  if (!normalised) return Number.NaN;
  const [hours, minutes] = normalised.split(':');
  return Number(hours) * 60 + Number(minutes);
};

/** The booking length: `totalMinutes`, else the sum of the booked service durations. */
export function bookingDurationMinutes<T extends BookingTiming>(booking: T): number {
  if (typeof booking.totalMinutes === 'number' && booking.totalMinutes > 0) {
    return booking.totalMinutes;
  }
  let sum = 0;
  for (const service of booking.services ?? []) {
    if (typeof service?.durationMin === 'number') sum += service.durationMin;
  }
  return sum;
}

/** Minutes-of-day of "start + duration" (NaN when the start time is unparseable). */
export function bookingEndMinutes<T extends BookingTiming>(booking: T): number {
  const start = minutesOf(booking.scheduledTime);
  if (Number.isNaN(start)) return Number.NaN;
  return start + bookingDurationMinutes(booking);
}

export interface OpenTodayOptions {
  /** YYYY-MM-DD */
  today: string;
  /** HH:MM */
  now: string;
}

export interface BookingOpenLike extends BookingTiming {
  status?: string | null;
  scheduledDate?: string | null;
}

const OPEN_STATUSES = new Set(['CONFIRMED', 'IN_PROGRESS']);

/** Today's CONFIRMED / IN_PROGRESS bookings whose end time has already passed. */
export function openTodayBookings<T extends BookingOpenLike>(
  bookings: readonly T[],
  opts: OpenTodayOptions,
): T[] {
  const nowMinutes = minutesOf(opts.now);
  if (Number.isNaN(nowMinutes)) return [];
  return bookings.filter((booking) => {
    if (booking.scheduledDate !== opts.today) return false;
    if (!booking.status || !OPEN_STATUSES.has(booking.status)) return false;
    const end = bookingEndMinutes(booking);
    if (Number.isNaN(end)) return false;
    return end <= nowMinutes;
  });
}

/** The banner count shown on provider Home. */
export function openTodayCount<T extends BookingOpenLike>(
  bookings: readonly T[],
  opts: OpenTodayOptions,
): number {
  return openTodayBookings(bookings, opts).length;
}

export interface BookingStatusLike {
  id: string;
  status?: string | null;
}

/**
 * Of the given rows, the ones still CONFIRMED. `completeBooking`/`bulkComplete`
 * only move IN_PROGRESS → COMPLETED, so these rows must be started first (screen 13).
 */
export function rowsNeedingStart<T extends BookingStatusLike>(bookings: readonly T[]): T[] {
  return bookings.filter((booking) => booking.status === 'CONFIRMED');
}

// ─── Screen 13: bulk-complete result → per-row state ──────────────────────────

export type BulkRowState = 'completed' | 'notFound' | 'invalidStatus' | 'error';

export function bulkCompleteOutcome(item: BulkCompleteItem): BulkRowState {
  if ('result' in item && item.result === 'completed') return 'completed';
  const error = 'error' in item ? item.error : undefined;
  if (error === 'NOT_FOUND') return 'notFound';
  if (error === 'INVALID_STATUS') return 'invalidStatus';
  return 'error';
}

/** Maps a bulk result to `{ [bookingId]: state }` for the per-row display. */
export function mapBulkCompleteResults(result: BulkCompleteResult): Record<string, BulkRowState> {
  const states: Record<string, BulkRowState> = {};
  for (const item of result.results ?? []) {
    states[item.bookingId] = bulkCompleteOutcome(item);
  }
  return states;
}
