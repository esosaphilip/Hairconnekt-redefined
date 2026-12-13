// apps/mobile/src/contexts/translations/teamClient.ts
// 1.0.7 Salon — client-side strings specific to team mode.
export const TEAM_CLIENT_TRANSLATIONS = {
  teamClientChooseStaff: { de: 'Teammitglied wählen', en: 'Choose a team member' },
  teamClientAnyStaff: { de: 'Beliebiges Teammitglied', en: 'Any team member' },
  teamClientStaffRequired: { de: 'Bitte wähle ein Teammitglied.', en: 'Please choose a team member.' },
  teamClientStaffUnavailable: {
    de: 'Dieses Teammitglied ist zu dieser Zeit nicht verfügbar.',
    en: 'This team member is not available at this time.',
  },
  teamClientNoStaffAvailable: {
    de: 'Zurzeit ist kein Teammitglied für diesen Termin verfügbar.',
    en: 'No team member is currently available for this appointment.',
  },
} as const;
