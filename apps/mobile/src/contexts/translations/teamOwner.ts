// apps/mobile/src/contexts/translations/teamOwner.ts
// 1.0.7 Salon — owner-side team strings (M0 e-mail statuses + M1 screens 1–8).
// German copy is copied verbatim from the design (~/Downloads/Hairconnekt redefined/design-1.0.7/).
export const TEAM_OWNER_TRANSLATIONS = {
  // ─── M0 shared: e-mail status labels (formatted by teamFormat.emailStatusLabelKey) ───
  teamEmailStatusNone: { de: 'Keine E-Mail hinterlegt', en: 'No e-mail on file' },
  teamEmailStatusActive: { de: 'E-Mail aktiv', en: 'E-mail active' },
  teamEmailStatusOff: { de: 'E-Mail aus', en: 'E-mail off' },

  // ─── Screen 1: setup checklist (01_SetupChecklist) ───
  teamChecklistBanner: {
    de: 'Dein Salon ist noch nicht buchbar. Füge mindestens ein Teammitglied mit einem Service hinzu.',
    en: 'Your salon is not bookable yet. Add at least one team member with a service.',
  },
  teamChecklistHeading: { de: 'So richtest du deinen Salon ein', en: 'Set up your salon' },
  teamChecklistRowHours: { de: '1. Öffnungszeiten', en: '1. Opening hours' },
  teamChecklistRowServices: { de: '2. Services & Preise', en: '2. Services & prices' },
  teamChecklistRowTeam: { de: '3. Team', en: '3. Team' },
  teamChecklistHoursOpenSuffix: { de: 'geöffnet', en: 'open' },
  teamChecklistNotSet: { de: 'Noch nicht eingerichtet', en: 'Not set up yet' },
  teamChecklistAdded: { de: 'angelegt', en: 'added' },
  teamChecklistTeamMissing: { de: 'Noch kein Teammitglied', en: 'No team member yet' },
  teamChecklistTeamSingular: { de: 'Teammitglied', en: 'team member' },
  teamChecklistTeamPlural: { de: 'Teammitglieder', en: 'team members' },
  teamChecklistFooter: {
    de: 'Sobald ein Teammitglied einen Service anbietet, erscheint dein Salon in der Suche.',
    en: 'As soon as a team member offers a service, your salon appears in search.',
  },

  // ─── Screen 2: profile menu row (02_Main) ───
  teamMenuTitle: { de: 'Team', en: 'Team' },
  teamMenuBadgeNew: { de: 'NEU', en: 'NEW' },

  // ─── Screens 3/4: team list (03_TeamEmpty, 04_Team) ───
  teamTitle: { de: 'Team', en: 'Team' },
  teamEmptyTitle: { de: 'Noch kein Team', en: 'No team yet' },
  teamEmptyBody: {
    de: 'Füge die Personen hinzu, die in deinem Salon arbeiten. Kund:innen können dann wählen, bei wem sie buchen.',
    en: 'Add the people who work in your salon. Clients can then choose who they book with.',
  },
  teamAddMember: { de: 'Teammitglied hinzufügen', en: 'Add team member' },
  teamSelfAddTitle: { de: 'Arbeitest du selbst mit?', en: 'Do you work yourself?' },
  teamSelfAddBody: {
    de: 'Dann trag dich mit deinen Services und Arbeitszeiten selbst ein.',
    en: 'Then add yourself with your services and working hours.',
  },
  teamSelfAddButton: { de: 'Mich selbst hinzufügen', en: 'Add myself' },
  teamListIntro: {
    de: 'Kund:innen sehen dein Team im Profil und wählen bei der Buchung, bei wem sie buchen.',
    en: 'Clients see your team on your profile and choose who they book with.',
  },
  teamNobodyOffersSuffix: {
    de: 'bietet niemand an – Kund:innen können es nicht buchen.',
    en: 'is not offered by anyone – clients cannot book it.',
  },
  teamNobodyOffersAction: { de: 'Zuordnen', en: 'Assign' },
  teamOwnerChip: { de: 'Du · Inhaber:in', en: 'You · Owner' },
  teamChipBookable: { de: 'Buchbar', en: 'Bookable' },
  teamChipNotBookable: { de: 'Nicht buchbar', en: 'Not bookable' },
  teamChipAbsentPrefix: { de: 'Abwesend', en: 'Away' },
  teamServicesSingular: { de: 'Service', en: 'service' },
  teamServicesPlural: { de: 'Services', en: 'services' },

  // ─── Screens 5/6: add/edit form ───
  teamNewTitle: { de: 'Neues Teammitglied', en: 'New team member' },
  teamEditTitle: { de: 'Teammitglied bearbeiten', en: 'Edit team member' },
  teamFieldName: { de: 'Name *', en: 'Name *' },
  teamFieldNamePlaceholder: { de: 'z. B. Amaka', en: 'e.g. Amaka' },
  teamFieldNameError: { de: 'Bitte gib einen Namen ein.', en: 'Please enter a name.' },
  teamFieldNameTooLong: {
    de: 'Der Name darf höchstens 60 Zeichen lang sein.',
    en: 'The name may be at most 60 characters.',
  },
  teamFieldEmail: { de: 'E-Mail (optional)', en: 'E-mail (optional)' },
  teamFieldEmailError: { de: 'Diese E-Mail-Adresse ist ungültig.', en: 'This e-mail address is invalid.' },
  teamConsentNew: {
    de: 'Ich habe die Person informiert, dass E-Mails von HairConnekt kommen. (Pflicht, sobald eine E-Mail eingetragen ist)',
    en: 'I have informed the person that e-mails come from HairConnekt. (Required as soon as an e-mail is entered)',
  },
  teamConsentEdit: {
    de: 'Ich habe {name} informiert, dass E-Mails von HairConnekt kommen. {name} bekommt außerdem einmalig eine Info-E-Mail.',
    en: 'I have informed {name} that e-mails come from HairConnekt. {name} also receives a one-off info e-mail.',
  },
  teamConsentRequired: {
    de: 'Bitte bestätige, dass du die Person über die E-Mails informiert hast.',
    en: 'Please confirm that you informed the person about the e-mails.',
  },
  teamEmailInfoBox: {
    de: '{name} bekommt eine E-Mail, wenn du einen Termin mit {name} bestätigst, verschiebst, stornierst oder neu zuteilst. Kein Konto und keine App nötig.',
    en: '{name} receives an e-mail when you confirm, reschedule, cancel or reassign an appointment with {name}. No account and no app required.',
  },
  teamEmailReactivate: { de: 'Wieder aktivieren', en: 'Reactivate' },
  teamServicesHeadingAdd: { de: 'Services', en: 'Services' },
  teamServicesHeadingEdit: { de: 'Services von {name}', en: 'Services for {name}' },
  teamServicesHintEdit: {
    de: 'Nur diese Services kann man bei {name} buchen.',
    en: 'Only these services can be booked with {name}.',
  },
  teamServicesError: { de: 'Wähle mindestens einen Service.', en: 'Choose at least one service.' },
  teamHoursNote: {
    de: 'Arbeitszeiten und Abwesenheiten stellst du nach dem Speichern ein.',
    en: 'You set working hours and absences after saving.',
  },
  teamHoursHeading: { de: 'Arbeitszeiten', en: 'Working hours' },
  teamHoursHint: {
    de: 'Immer innerhalb der Öffnungszeiten des Salons ({summary}).',
    en: 'Always within the salon opening hours ({summary}).',
  },
  teamHoursClosedDay: { de: 'Salon geschlossen', en: 'Salon closed' },
  teamHoursFree: { de: 'frei', en: 'off' },
  teamHoursOClock: { de: 'Uhr', en: '' },
  teamHoursClosedLabel: { de: 'geschlossen', en: 'closed' },
  teamHoursError: {
    de: 'Die Arbeitszeiten müssen innerhalb der Öffnungszeiten des Salons liegen.',
    en: 'Working hours must lie within the salon opening hours.',
  },
  teamHoursUnavailable: {
    de: 'Die Öffnungszeiten konnten nicht geladen werden.',
    en: 'The opening hours could not be loaded.',
  },
  teamAbsenceRow: { de: 'Abwesenheit eintragen', en: 'Add absence' },
  teamBookableTitle: { de: 'Buchbar', en: 'Bookable' },
  teamBookableHint: {
    de: 'Wenn ausgeschaltet, kann {name} nicht mehr gebucht werden. Bestehende Termine bleiben erhalten.',
    en: 'When switched off, {name} can no longer be booked. Existing appointments are kept.',
  },
  teamUpcomingWarning: {
    de: '{name} hat noch {n} kommende Termine. Sie bleiben bestehen.',
    en: '{name} still has {n} upcoming appointments. They remain.',
  },
  teamRemoveMember: { de: 'Teammitglied entfernen', en: 'Remove team member' },
  teamSaveButton: { de: 'Teammitglied speichern', en: 'Save team member' },
  teamSaveEdit: { de: 'Speichern', en: 'Save' },

  // ─── Screen 7: remove dialog (07_RemoveDialog) ───
  teamRemoveTitle: { de: '{name} entfernen?', en: 'Remove {name}?' },
  teamRemoveBody: {
    de: '{name} hat noch {n} kommende Termine. Was soll mit ihnen passieren?',
    en: '{name} still has {n} upcoming appointments. What should happen to them?',
  },
  teamRemoveConfirmBody: {
    de: 'Möchtest du {name} wirklich entfernen?',
    en: 'Do you really want to remove {name}?',
  },
  teamRemoveCancel: { de: 'Abbrechen', en: 'Cancel' },
  teamRemoveNote: {
    de: 'Kund:innen werden bei einer Stornierung benachrichtigt. Vergangene Termine und Bewertungen bleiben erhalten.',
    en: 'Clients are notified on cancellation. Past appointments and reviews are kept.',
  },

  // ─── Screen 8: absence (08_TimeBlock) ───
  teamAbsenceTitle: { de: 'Abwesenheit', en: 'Absence' },
  teamAbsenceWhoHeading: { de: 'Für wen?', en: 'For whom?' },
  teamAbsenceWholeSalon: { de: 'Ganzer Salon', en: 'Whole salon' },
  teamAbsenceFrom: { de: 'Von (ganzer Tag)', en: 'From (full day)' },
  teamAbsenceTo: { de: 'Bis (ganzer Tag)', en: 'To (full day)' },
  teamAbsenceReasonHeading: { de: 'Grund', en: 'Reason' },
  teamAbsenceNoteSalon: {
    de: 'Der ganze Salon ist in dieser Zeit geschlossen.',
    en: 'The whole salon is closed during this time.',
  },
  teamAbsenceNoteStaff: {
    de: '{name} ist in dieser Zeit nicht buchbar und bleibt im Team sichtbar.',
    en: '{name} is not bookable during this time and stays visible in the team.',
  },
  teamAbsenceConflictOne: {
    de: '1 bestehender Termin in dieser Zeit.',
    en: '1 existing appointment during this time.',
  },
  teamAbsenceConflictMany: {
    de: '{n} bestehende Termine in dieser Zeit.',
    en: '{n} existing appointments during this time.',
  },
  teamAbsenceNoConflict: {
    de: 'Keine bestehenden Termine betroffen.',
    en: 'No existing appointments affected.',
  },
  teamAbsenceConflictHeading: {
    de: 'Bestehende Termine in dieser Zeit',
    en: 'Existing appointments during this time',
  },
  teamAbsenceConflictKeep: {
    de: 'Die bestehenden Termine bleiben erhalten.',
    en: 'The existing appointments remain.',
  },
  teamAbsenceRangeError: {
    de: 'Das Enddatum darf nicht vor dem Startdatum liegen.',
    en: 'The end date must not be before the start date.',
  },
  teamAbsenceExistingHeading: { de: 'Bestehende Abwesenheiten', en: 'Existing absences' },
  teamAbsenceDelete: { de: 'Löschen', en: 'Delete' },
  teamAbsenceSave: { de: 'Speichern', en: 'Save' },
  teamAbsenceListError: {
    de: 'Die Liste konnte nicht geladen werden.',
    en: 'The list could not be loaded.',
  },

  // ─── Availability: clip warning after saving the salon hours (M1) ───
  teamAvailabilityClipWarning: {
    de: 'Die Arbeitszeiten von {names} wurden an die neuen Öffnungszeiten angepasst.',
    en: 'The working hours of {names} were adjusted to the new opening hours.',
  },
} as const;
