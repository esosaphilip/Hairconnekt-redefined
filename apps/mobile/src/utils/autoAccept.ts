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
 * Which copy key the owner request screen uses once a booking is confirmed.
 * Auto-accepted bookings are CONFIRMED without an owner tap, so the neutral
 * "✓ Bestätigt" copy replaces the "you declined" copy; anything else keeps the
 * existing declined wording.
 */
export const ownerRequestConfirmedCopyKey = (status?: string | null): string =>
  bookingStatus(status ?? undefined) === 'confirmed'
    ? 'bookingRequestConfirmedNeutral'
    : 'bookingRequestDeclined';
