// apps/mobile/src/contexts/translations/autoAccept.ts
// 1.0.7 Auto-accept strings (HAI-51): owner switch copy, the client-facing
// "Sofort buchbar" badge and the neutral confirmed copy on the owner request
// screen. Spread into TRANSLATIONS in LanguageContext.tsx.
export const AUTO_ACCEPT_TRANSLATIONS = {
  providerAutoAcceptTitle: {
    de: 'Buchungen automatisch annehmen',
    en: 'Auto-accept bookings',
  },
  providerAutoAcceptHint: {
    de: 'Neue Buchungen werden sofort bestätigt. Du kannst sie weiterhin absagen.',
    en: 'New bookings are confirmed immediately. You can still cancel them.',
  },
  clientInstantBookingBadge: {
    de: 'Sofort buchbar',
    en: 'Instant booking',
  },
  bookingRequestConfirmedNeutral: {
    de: '✓ Bestätigt',
    en: '✓ Confirmed',
  },
  bookingRequestInProgress: {
    de: 'Läuft',
    en: 'In progress',
  },
  bookingRequestCompleted: {
    de: '✓ Abgeschlossen',
    en: '✓ Completed',
  },
} as const;
