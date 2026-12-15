// apps/mobile/src/contexts/translations/teamClient.ts
// 1.0.7 Salon — client-side strings specific to team mode (design screens 16–22).
// German copy mirrors ~/Downloads/HairConnekt-Salon-Design-1.0.7/ exactly.
export const TEAM_CLIENT_TRANSLATIONS = {
  // Screen 16 — Salon profile "Team" tab.
  teamClientTabTeam: { de: 'Team', en: 'Team' },
  teamClientNotAvailable: { de: 'Nicht verfügbar {range}', en: 'Not available {range}' },
  teamClientTeamMemberLabel: { de: 'Teammitglied', en: 'Team member' },
  teamClientAssignedToSalon: {
    de: 'Teammitglied – wird vom Salon zugeteilt',
    en: 'Team member – assigned by the salon',
  },
  teamClientNoTeamAvailable: {
    de: 'Gerade ist kein Teammitglied online buchbar.',
    en: 'No team member can be booked online right now.',
  },

  // Screen 17 — choose a person (step 2).
  teamClientChooseTitle: { de: 'Bei wem möchtest du buchen?', en: 'Who would you like to book with?' },
  teamClientOnlyOfferingHint: {
    de: 'Du siehst nur Teammitglieder, die diesen Service anbieten.',
    en: 'You only see team members who offer this service.',
  },
  teamClientNoPreference: { de: 'Keine Präferenz', en: 'No preference' },
  teamClientNoPreferenceSub: {
    de: 'Erste freie Person – größte Auswahl an Zeiten',
    en: 'First available person – largest choice of times',
  },

  // Screen 18 — nobody offers the combination.
  teamClientNoneOffersTitle: {
    de: 'Diese Kombination bietet niemand im Team an',
    en: 'Nobody in the team offers this combination',
  },
  teamClientNoneOffersText: {
    de: 'Buche die Services einzeln, oder wähle andere Services.',
    en: 'Book the services individually, or choose other services.',
  },
  teamClientChangeServices: { de: 'Services ändern', en: 'Change services' },

  // Screens 19 / 20 — date & time.
  teamClientDateTimeTitle: { de: 'Wann passt es dir?', en: 'When works for you?' },
  teamClientChange: { de: 'Ändern', en: 'Change' },
  teamClientAtName: { de: 'Bei {name}', en: 'With {name}' },
  teamClientNoPreferenceNote: {
    de: 'Den Namen siehst du, sobald der Salon deinen Termin bestätigt hat.',
    en: 'You will see the name as soon as the salon confirms your appointment.',
  },
  teamClientSlotLabelPerson: { de: '{name}s freie Zeiten am {date}', en: "{name}'s free times on {date}" },
  teamClientSlotLabelAny: { de: 'Freie Zeiten im Team am {date}', en: 'Free times across the team on {date}' },
  teamClientEmptyPersonTitle: {
    de: '{name} ist an diesem Tag ausgebucht',
    en: '{name} is fully booked on this day',
  },
  teamClientEmptyAnyTitle: {
    de: 'An diesem Tag ist alles ausgebucht',
    en: 'Everything is booked on this day',
  },
  teamClientEmptyText: {
    de: 'Der nächste freie Termin ist am {label}.',
    en: 'The next available appointment is on {label}.',
  },
  teamClientNextFreeDay: { de: 'Zum nächsten freien Tag', en: 'Jump to the next free day' },

  // Screen 21 — slot taken (409).
  teamClientSlotTakenTitle: {
    de: 'Diese Zeit wurde gerade vergeben',
    en: 'This time was just taken',
  },
  teamClientSlotTakenTextPerson: {
    de: 'Jemand hat {date} um {time} bei {name} kurz vor dir gebucht. Diese Zeiten sind noch frei:',
    en: 'Someone booked {date} at {time} with {name} just before you. These times are still free:',
  },
  teamClientSlotTakenTextAny: {
    de: 'Jemand hat {date} um {time} kurz vor dir gebucht. Diese Zeiten sind noch frei:',
    en: 'Someone booked {date} at {time} just before you. These times are still free:',
  },
  teamClientChooseOtherTime: { de: 'Andere Zeit wählen', en: 'Choose another time' },
} as const;
