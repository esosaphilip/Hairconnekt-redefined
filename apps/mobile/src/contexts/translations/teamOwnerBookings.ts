// apps/mobile/src/contexts/translations/teamOwnerBookings.ts
// 1.0.7 Salon — owner-side booking strings specific to team mode.
export const TEAM_OWNER_BOOKINGS_TRANSLATIONS = {
  teamBookingAssignStaff: { de: 'Teammitglied zuweisen', en: 'Assign team member' },
  teamBookingUnassigned: { de: 'Nicht zugewiesen', en: 'Unassigned' },
  teamBookingAccept: { de: 'Annehmen', en: 'Accept' },
  teamBookingReassign: { de: 'Neu zuweisen', en: 'Reassign' },
  teamBookingCompleteBulk: { de: 'Auswahl abschließen', en: 'Complete selected' },
  teamBookingStaffLabel: { de: 'Teammitglied', en: 'Team member' },
  teamBookingAlternatives: { de: 'Alternativen', en: 'Alternatives' },
  teamBookingConflictTitle: { de: 'Termin nicht verfügbar', en: 'Appointment not available' },
  teamBookingChanged: {
    de: 'Der Termin wurde gerade geändert. Bitte neu laden.',
    en: 'The appointment was just changed. Please reload.',
  },
  teamBookingNoStaff: {
    de: 'Zurzeit ist kein Teammitglied für diesen Termin verfügbar.',
    en: 'No team member is currently available for this appointment.',
  },
  teamBookingStaffUnavailable: {
    de: 'Dieses Teammitglied ist zu dieser Zeit nicht verfügbar.',
    en: 'This team member is not available at this time.',
  },
  teamBookingSlotTaken: {
    de: 'Dieser Zeitslot überschneidet sich mit einer bestehenden Buchung. Bitte wähle eine andere Zeit.',
    en: 'This time slot overlaps an existing booking. Please choose another time.',
  },
  teamBookingStaffHasFutureBookings: {
    de: 'Dieses Teammitglied hat noch anstehende Termine.',
    en: 'This team member still has upcoming appointments.',
  },
} as const;
