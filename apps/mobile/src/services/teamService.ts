// apps/mobile/src/services/teamService.ts
// Thin, typed wrappers around every team-mode endpoint. One function per route.
import { apiJson } from './apiClient';
import type {
  AcceptBookingInput,
  BulkCompleteResult,
  ClientBooking,
  CreateAbsenceInput,
  CreateBookingResponse,
  CreateBookingInput,
  CreateStaffInput,
  GetSlotsOptions,
  ListPublicStaffOptions,
  ProviderBooking,
  PublicStaffListItem,
  SetupStatus,
  SlotsResponse,
  Staff,
  StaffAbsence,
  StaffBookingSummary,
  UpdateStaffInput,
} from '@/types/team';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** Absence creation result, including the conflicts the backend detected. */
export interface CreatedAbsence extends StaffAbsence {
  staffId: string;
  isAllDay: boolean;
  conflicts: StaffBookingSummary[];
}

// ─── Owner: staff management ──────────────────────────────────────────────────

export async function listStaff(): Promise<Staff[]> {
  return apiJson<Staff[]>('/providers/me/staff', { auth: true });
}

export async function createStaff(input: CreateStaffInput): Promise<Staff> {
  return apiJson<Staff>('/providers/me/staff', {
    auth: true,
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

export async function updateStaff(id: string, input: UpdateStaffInput): Promise<Staff> {
  return apiJson<Staff>(`/providers/me/staff/${id}`, {
    auth: true,
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

export async function deleteStaff(id: string): Promise<void> {
  await apiJson(`/providers/me/staff/${id}`, { auth: true, method: 'DELETE' });
}

// ─── Owner: absences ──────────────────────────────────────────────────────────

export async function createAbsence(
  staffId: string,
  input: CreateAbsenceInput,
): Promise<CreatedAbsence> {
  return apiJson<CreatedAbsence>(`/providers/me/staff/${staffId}/absences`, {
    auth: true,
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

export async function deleteAbsence(staffId: string, blockId: string): Promise<void> {
  // apiJson throws ApiError on any non-OK response (apiFetch alone does not).
  await apiJson(`/providers/me/staff/${staffId}/absences/${blockId}`, {
    auth: true,
    method: 'DELETE',
  });
}

// ─── Owner: dashboard ─────────────────────────────────────────────────────────

export async function getSetupStatus(): Promise<SetupStatus> {
  return apiJson<SetupStatus>('/providers/me/setup-status', { auth: true });
}

// ─── Owner: bookings ──────────────────────────────────────────────────────────

export async function acceptBooking(
  bookingId: string,
  input: AcceptBookingInput = {},
): Promise<ProviderBooking> {
  return apiJson<ProviderBooking>(`/bookings/${bookingId}/accept`, {
    auth: true,
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

export async function reassignBookingStaff(
  bookingId: string,
  staffId: string,
): Promise<ProviderBooking> {
  return apiJson<ProviderBooking>(`/providers/me/bookings/${bookingId}/staff`, {
    auth: true,
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ staffId }),
  });
}

export async function bulkCompleteBookings(bookingIds: string[]): Promise<BulkCompleteResult> {
  return apiJson<BulkCompleteResult>('/providers/me/bookings/complete', {
    auth: true,
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ bookingIds }),
  });
}

// ─── Public: team-visible staff + slots ───────────────────────────────────────

export async function listPublicStaff(
  providerId: string,
  options: ListPublicStaffOptions = {},
): Promise<PublicStaffListItem[]> {
  const query =
    options.serviceIds && options.serviceIds.length > 0
      ? `?serviceIds=${options.serviceIds.join(',')}`
      : '';
  return apiJson<PublicStaffListItem[]>(`/providers/${providerId}/staff${query}`, {
    auth: false,
  });
}

export async function getSlots(
  providerId: string,
  date: string,
  options: GetSlotsOptions = {},
): Promise<SlotsResponse> {
  let query = `?date=${date}`;
  if (options.serviceIds && options.serviceIds.length > 0) {
    query += `&serviceIds=${options.serviceIds.join(',')}`;
  }
  if (options.staffId) {
    query += `&staffId=${options.staffId}`;
  }
  return apiJson<SlotsResponse>(`/providers/${providerId}/slots${query}`, { auth: false });
}

// ─── Client: booking creation ─────────────────────────────────────────────────

export async function createBooking(input: CreateBookingInput): Promise<ClientBooking> {
  // POST /bookings answers { message, booking }; callers want the booking itself.
  const { booking } = await apiJson<CreateBookingResponse>('/bookings', {
    auth: true,
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  return booking;
}
