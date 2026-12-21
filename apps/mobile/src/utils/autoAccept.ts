// apps/mobile/src/utils/autoAccept.ts
// 1.0.7 Auto-accept helpers (HAI-51). Pure functions so the screens stay dumb
// and the behaviour is unit-tested in test/t29-auto-accept.spec.ts.
import { bookingStatus } from './booking-status';

/**
 * Whether the client confirmation screen should still show the "the provider
 * will confirm your appointment" step. When a provider auto-accepts, the
 * booking arrives already CONFIRMED, so that step is meaningless — hide it.
 * Any missing/other status keeps today's behaviour (step shown).
 */
export const shouldShowProviderConfirmStep = (status?: string | null): boolean =>
  bookingStatus(status ?? undefined) !== 'confirmed';

/**
 * Whether to show the "Sofort buchbar" badge on the public provider profile.
 * Strictly opt-in: only an explicit `true` counts while the backend field is
 * not deployed yet (a missing value must read as "no instant booking").
 */
export const shouldShowInstantBookingBadge = (value?: boolean | null): boolean =>
  value === true;

/**
 * Copy key for the owner request screen's status card, per booking status.
 * The card is only shown for non-pending bookings; a booking that is not
 * confirmed/in-progress/completed must never fall back to the "declined" copy
 * (regression: completed and in-progress bookings read as „abgelehnt“).
 * Returns `null` for anything else, so the screen shows the booking's own
 * neutral status label instead.
 */
export const ownerRequestStatusCopyKey = (status?: string | null): string | null => {
  switch (bookingStatus(status ?? undefined)) {
    case 'confirmed':
      return 'bookingRequestConfirmedNeutral';
    case 'in_progress':
      return 'bookingRequestInProgress';
    case 'completed':
      return 'bookingRequestCompleted';
    case 'cancelled':
      return 'bookingRequestDeclined';
    default:
      return null;
  }
};

/**
 * Tone for the owner request status card: green for confirmed/completed,
 * neutral for in-progress (and any unknown status), red only for cancelled.
 */
export const ownerRequestStatusTone = (
  status?: string | null,
): 'positive' | 'neutral' | 'negative' => {
  switch (bookingStatus(status ?? undefined)) {
    case 'confirmed':
    case 'completed':
      return 'positive';
    case 'cancelled':
      return 'negative';
    default:
      return 'neutral';
  }
};
