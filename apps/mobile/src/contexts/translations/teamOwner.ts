// apps/mobile/src/contexts/translations/teamOwner.ts
// 1.0.7 Salon — owner-side team management strings.
export const TEAM_OWNER_TRANSLATIONS = {
  teamEmailStatusNone: { de: 'Keine E-Mail hinterlegt', en: 'No e-mail on file' },
  teamEmailStatusActive: { de: 'E-Mail aktiv', en: 'E-mail active' },
  teamEmailStatusOff: { de: 'E-Mail aus', en: 'E-mail off' },

  teamOwnerTitle: { de: 'Team', en: 'Team' },
  teamAddMember: { de: 'Teammitglied hinzufügen', en: 'Add team member' },
  teamEditMember: { de: 'Teammitglied bearbeiten', en: 'Edit team member' },
  teamDeleteMember: { de: 'Teammitglied löschen', en: 'Delete team member' },
  teamMemberName: { de: 'Name', en: 'Name' },
  teamMemberServices: { de: 'Services', en: 'Services' },
  teamMemberSchedule: { de: 'Arbeitszeiten', en: 'Working hours' },
  teamMemberAbsences: { de: 'Abwesenheiten', en: 'Absences' },
  teamMemberBookable: { de: 'Buchbar', en: 'Bookable' },
  teamMemberIsOwner: { de: 'Inhaber', en: 'Owner' },
  teamMemberUpcomingBookings: { de: 'Anstehende Termine', en: 'Upcoming appointments' },

  teamAddAbsence: { de: 'Abwesenheit hinzufügen', en: 'Add absence' },
  teamAbsenceStart: { de: 'Von', en: 'From' },
  teamAbsenceEnd: { de: 'Bis', en: 'To' },
  teamAbsenceReason: { de: 'Grund', en: 'Reason' },
  teamAbsenceReasonHoliday: { de: 'Urlaub', en: 'Holiday' },
  teamAbsenceReasonSick: { de: 'Krank', en: 'Sick' },
  teamAbsenceReasonOther: { de: 'Sonstiges', en: 'Other' },

  teamSetupTitle: { de: 'Team einrichten', en: 'Set up your team' },
  teamSetupNeedStaff: {
    de: 'Füge mindestens ein Teammitglied hinzu.',
    en: 'Add at least one team member.',
  },
  teamSetupNeedServices: {
    de: 'Wähle mindestens einen Service aus.',
    en: 'Select at least one service.',
  },
  teamSetupNeedHours: {
    de: 'Hinterlege deine Öffnungszeiten.',
    en: 'Set your opening hours.',
  },
  teamFeatureOff: {
    de: 'Die Team-Funktion ist für diesen Betrieb nicht aktiviert.',
    en: 'Team mode is not enabled for this business.',
  },
} as const;
