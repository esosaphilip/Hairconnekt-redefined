import {
  shouldShowProviderConfirmStep,
  shouldShowInstantBookingBadge,
  ownerRequestConfirmedCopyKey,
} from '../src/utils/autoAccept';
import { TRANSLATIONS, BASE_TRANSLATIONS } from '../src/contexts/LanguageContext';
import { AUTO_ACCEPT_TRANSLATIONS } from '../src/contexts/translations/autoAccept';
import { TEAM_OWNER_TRANSLATIONS } from '../src/contexts/translations/teamOwner';
import { TEAM_OWNER_BOOKINGS_TRANSLATIONS } from '../src/contexts/translations/teamOwnerBookings';
import { TEAM_CLIENT_TRANSLATIONS } from '../src/contexts/translations/teamClient';

// ─────────────────────────────────────────────────────────────────────────────
// 1. Client confirmation — "provider confirms your appointment" step visibility
// ─────────────────────────────────────────────────────────────────────────────
describe('T29 shouldShowProviderConfirmStep', () => {
  it('hides the step for a CONFIRMED booking (auto-accept already confirmed it)', () => {
    expect(shouldShowProviderConfirmStep('CONFIRMED')).toBe(false);
  });

  it('hides the step for a lowercase confirmed status', () => {
    expect(shouldShowProviderConfirmStep('confirmed')).toBe(false);
  });

  it('shows the step for a PENDING booking exactly as today', () => {
    expect(shouldShowProviderConfirmStep('PENDING')).toBe(true);
  });

  it('shows the step when the status is missing (backend not deployed yet)', () => {
    expect(shouldShowProviderConfirmStep(undefined)).toBe(true);
    expect(shouldShowProviderConfirmStep(null)).toBe(true);
  });

  it('shows the step for any other status', () => {
    expect(shouldShowProviderConfirmStep('CANCELLED')).toBe(true);
    expect(shouldShowProviderConfirmStep('')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. "Sofort buchbar" badge visibility on the public provider profile
// ─────────────────────────────────────────────────────────────────────────────
describe('T29 shouldShowInstantBookingBadge', () => {
  it('shows the badge only when autoAcceptBookings is exactly true', () => {
    expect(shouldShowInstantBookingBadge(true)).toBe(true);
  });

  it('hides the badge for false', () => {
    expect(shouldShowInstantBookingBadge(false)).toBe(false);
  });

  it('hides the badge when the field is missing (backend not deployed yet)', () => {
    expect(shouldShowInstantBookingBadge(undefined)).toBe(false);
    expect(shouldShowInstantBookingBadge(null)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Owner request screen — confirmed copy choice
// ─────────────────────────────────────────────────────────────────────────────
describe('T29 ownerRequestConfirmedCopyKey', () => {
  it('uses the neutral "✓ Bestätigt" key for a CONFIRMED booking', () => {
    expect(ownerRequestConfirmedCopyKey('CONFIRMED')).toBe('bookingRequestConfirmedNeutral');
  });

  it('uses the neutral key for a lowercase confirmed status', () => {
    expect(ownerRequestConfirmedCopyKey('confirmed')).toBe('bookingRequestConfirmedNeutral');
  });

  it('falls back to the declined copy for anything else', () => {
    expect(ownerRequestConfirmedCopyKey('CANCELLED')).toBe('bookingRequestDeclined');
    expect(ownerRequestConfirmedCopyKey('PENDING')).toBe('bookingRequestDeclined');
    expect(ownerRequestConfirmedCopyKey(undefined)).toBe('bookingRequestDeclined');
  });

  it('points at keys that exist in TRANSLATIONS', () => {
    expect(
      TRANSLATIONS['bookingRequestConfirmedNeutral' as keyof typeof TRANSLATIONS],
    ).toBeDefined();
    expect(
      TRANSLATIONS['bookingRequestDeclined' as keyof typeof TRANSLATIONS],
    ).toBeDefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. New auto-accept translation module: wired, complete, no key collisions
// ─────────────────────────────────────────────────────────────────────────────
describe('T29 autoAccept translations: wired into TRANSLATIONS, no collisions', () => {
  const keysOf = (obj: object) => Object.keys(obj);

  it('spreads every auto-accept string into TRANSLATIONS', () => {
    for (const key of keysOf(AUTO_ACCEPT_TRANSLATIONS)) {
      expect(TRANSLATIONS[key as keyof typeof TRANSLATIONS]).toBeDefined();
    }
  });

  it('carries de + en for every string', () => {
    for (const entry of Object.values(AUTO_ACCEPT_TRANSLATIONS)) {
      expect(entry.de.length).toBeGreaterThan(0);
      expect(entry.en.length).toBeGreaterThan(0);
    }
  });

  it('does not overlap with the base or the other team modules', () => {
    const auto = keysOf(AUTO_ACCEPT_TRANSLATIONS);
    const others = [
      ...keysOf(BASE_TRANSLATIONS),
      ...keysOf(TEAM_OWNER_TRANSLATIONS),
      ...keysOf(TEAM_OWNER_BOOKINGS_TRANSLATIONS),
      ...keysOf(TEAM_CLIENT_TRANSLATIONS),
    ];
    expect(auto.filter((key) => others.includes(key))).toEqual([]);
  });

  it('defines the exact copy the screens use', () => {
    expect(AUTO_ACCEPT_TRANSLATIONS.providerAutoAcceptTitle.de).toBe(
      'Buchungen automatisch annehmen',
    );
    expect(AUTO_ACCEPT_TRANSLATIONS.providerAutoAcceptTitle.en).toBe('Auto-accept bookings');
    expect(AUTO_ACCEPT_TRANSLATIONS.providerAutoAcceptHint.de).toBe(
      'Neue Buchungen werden sofort bestätigt. Du kannst sie weiterhin absagen.',
    );
    expect(AUTO_ACCEPT_TRANSLATIONS.providerAutoAcceptHint.en).toBe(
      'New bookings are confirmed immediately. You can still cancel them.',
    );
    expect(AUTO_ACCEPT_TRANSLATIONS.clientInstantBookingBadge.de).toBe('Sofort buchbar');
    expect(AUTO_ACCEPT_TRANSLATIONS.clientInstantBookingBadge.en).toBe('Instant booking');
    expect(AUTO_ACCEPT_TRANSLATIONS.bookingRequestConfirmedNeutral.de).toBe('✓ Bestätigt');
    expect(AUTO_ACCEPT_TRANSLATIONS.bookingRequestConfirmedNeutral.en).toBe('✓ Confirmed');
  });
});
