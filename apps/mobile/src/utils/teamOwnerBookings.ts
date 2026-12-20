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

/**
 * The current assignment wins only if it is eligible; otherwise the client's
 * wish if it is selectable; otherwise null (accept is then sent without a
 * staffId and the backend picks). A current person who can no longer be booked
 * must not be preselected.
 */
export function preselectStaffId(
  booking: BookingAssignment,
  eligibleIds: readonly string[],
): string | null {
  const current = booking.staff?.id;
  if (current && eligibleIds.includes(current)) return current;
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

// ─── Screen 11: appointment-detail person row label ───────────────────────────

export type PersonRowLabelKey = 'ownerBookPersonChosenBy' | 'ownerBookPersonLabel';

/**
 * The person row says „von {name} gewählt" only when the booking's request is
 * exactly the assigned person; an automatic pick (or none yet) reads the neutral
 * „Teammitglied".
 */
export function personRowLabelKey(booking: BookingAssignment): PersonRowLabelKey {
  const assigned = booking.staff?.id;
  if (assigned && booking.requestedStaffId === assigned) return 'ownerBookPersonChosenBy';
  return 'ownerBookPersonLabel';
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
  // The backend floors the summed service duration at 30 minutes
  // (`bookings.service.ts` `sumServiceDurationMin`: `Math.max(total, 30)`), so the
  // open-today filter must use the same minimum or a short booking looks shorter than it is.
  return Math.max(sum, 30);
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

// ─── Berlin "today"/"now" (screens 13 + Home banner) ──────────────────────────

export interface BerlinNow {
  /** YYYY-MM-DD in Europe/Berlin. */
  today: string;
  /** HH:MM in Europe/Berlin. */
  now: string;
}

// The backend dials "today" in Europe/Berlin (`berlin-time.util.ts`), so the
// screens must use the same clock regardless of the device timezone.
const BERLIN_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const BERLIN_TIME = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** The current Berlin date (YYYY-MM-DD) and wall clock (HH:MM). */
export function berlinNow(date: Date): BerlinNow {
  return { today: BERLIN_DATE.format(date), now: BERLIN_TIME.format(date) };
}

// ─── Pagination + bulk-complete chunking (screens 13 + Home banner) ───────────

// The backend caps `POST /providers/me/bookings/complete` at 50 ids
// (`bulk-complete-bookings.dto.ts`: @ArrayMaxSize(50)).
export const BULK_COMPLETE_MAX_IDS = 50;

/** Splits booking ids into backend-sized chunks (≤ maxSize, order preserved). */
export function chunkBookingIds(
  ids: readonly string[],
  maxSize: number = BULK_COMPLETE_MAX_IDS,
): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += maxSize) {
    chunks.push(ids.slice(i, i + maxSize));
  }
  return chunks;
}

export interface BookingPageMeta {
  /** 1-based page number of the response. */
  page: number;
  /** Page size used for the request. */
  limit: number;
  /** Total rows the backend reports. */
  total: number;
}

/** True while a paginated `/bookings` response still has pages left to fetch. */
export function hasMoreBookings(meta: BookingPageMeta): boolean {
  return meta.page * meta.limit < meta.total;
}

// The backend caps `GET /bookings` at `MAX_PAGE_SIZE = 50` (`common/pagination.ts`).
export const BOOKINGS_PAGE_LIMIT = 50;

export interface BookingsPage<T> {
  rows: T[];
  /** Total rows the backend reports, or null when the body carries no total. */
  total: number | null;
}

/**
 * Reads one page out of a `/bookings` response. The paginated body arrives as
 * `{ data: [...], total, page, limit }`, sometimes wrapped as
 * `{ data: { data: [...], total, … } }` — accept both.
 */
export function readBookingsPage<T>(res: unknown): BookingsPage<T> {
  const body = (res as { data?: unknown } | null | undefined)?.data ?? res;
  const rows: T[] = Array.isArray((body as { data?: unknown })?.data)
    ? ((body as { data: T[] }).data)
    : Array.isArray(body)
      ? (body as T[])
      : [];
  const total =
    typeof (body as { total?: unknown })?.total === 'number'
      ? (body as { total: number }).total
      : typeof (res as { total?: unknown } | null | undefined)?.total === 'number'
        ? (res as { total: number }).total
        : null;
  return { rows, total };
}
