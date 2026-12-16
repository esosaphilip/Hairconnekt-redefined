// apps/mobile/src/contexts/translations/teamOwnerBookings.ts
// 1.0.7 Salon — owner-side booking strings specific to team mode (screens 9–13).
// Copy is taken from the design folder (~/Downloads/HairConnekt-Salon-Design-1.0.7/) and
// filled by the M2 owner-booking screens ticket (HAI-43).
export const TEAM_OWNER_BOOKINGS_TRANSLATIONS = {
  // Screen 9 — calendar person filter + person line
  ownerBookFilterAll: { de: 'Alle', en: 'All' },
  ownerBookPersonWith: { de: 'mit {name}', en: 'with {name}' },
  ownerBookPersonOpen: { de: 'Teammitglied offen', en: 'Team member open' },

  // Screen 10 — request detail person section
  ownerBookPersonLabel: { de: 'Teammitglied', en: 'Team member' },
  ownerBookNoPreference: {
    de: 'Kund:in hat „Keine Präferenz“ gewählt',
    en: 'The client chose “No preference”',
  },
  ownerBookWishBadge: { de: 'Wunsch der Kund:in', en: 'Client’s choice' },
  ownerBookChangePerson: { de: 'Ändern', en: 'Change' },
  ownerBookEmailOwner: {
    de: 'Du bist selbst eingeteilt – keine E-Mail nötig.',
    en: 'You are assigned yourself – no email needed.',
  },
  ownerBookEmailOther: {
    de: '{name} bekommt eine E-Mail, sobald du annimmst.',
    en: '{name} gets an email as soon as you accept.',
  },
  ownerBookClientSeesName: {
    de: '{name} sieht den Namen, sobald du annimmst.',
    en: '{name} sees the name as soon as you accept.',
  },

  // Screen 11 — appointment detail person row
  ownerBookPersonChosenBy: {
    de: 'Teammitglied · von {name} gewählt',
    en: 'Team member · chosen by {name}',
  },

  // Screen 12 — „Teammitglied ändern“ sheet
  ownerBookSheetTitle: { de: 'Teammitglied ändern', en: 'Change team member' },
  ownerBookSheetHint: {
    de: 'Nur Teammitglieder, die diesen Service anbieten.',
    en: 'Only team members who offer this service.',
  },
  ownerBookSheetClientWish: {
    de: 'Kund:in hat {name} gewählt.',
    en: 'The client chose {name}.',
  },
  ownerBookCurrentNote: { de: 'aktuell', en: 'current' },
  ownerBookFreeNote: { de: 'frei', en: 'available' },
  ownerBookApply: { de: 'Übernehmen', en: 'Apply' },
  ownerBookFooterChoose: {
    de: 'Wähle, wer den Termin übernimmt.',
    en: 'Choose who takes over this appointment.',
  },
  ownerBookFooterExcluded: {
    de: '{names} bieten diesen Service nicht an.',
    en: '{names} do not offer this service.',
  },
  ownerBookNotifyClient: {
    de: '{name} bekommt eine Nachricht, dass der Termin jetzt bei {staff} ist.',
    en: '{name} gets a message that the appointment is now with {staff}.',
  },
  ownerBookNotifyPrevious: {
    de: '{name} bekommt die E-Mail „Termin neu zugeteilt“.',
    en: '{name} gets the email “Appointment reassigned”.',
  },
  ownerBookNotifySelfNone: {
    de: 'Du selbst brauchst keine E-Mail.',
    en: 'You do not need an email yourself.',
  },

  // Screen 13 — „Noch offen von heute“ (in-app, no push)
  ownerBookOpenTitle: { de: 'Noch offen von heute', en: 'Still open today' },
  ownerBookOpenBanner: {
    de: '{n} Termine von heute sind noch offen',
    en: '{n} appointments from today are still open',
  },
  ownerBookOpenSubtitle: {
    de: 'Erst nach „Abschließen“ können Kund:innen eine Bewertung schreiben.',
    en: 'Only after “Complete” can clients write a review.',
  },
  ownerBookComplete: { de: 'Abschließen', en: 'Complete' },
  ownerBookNoShow: { de: 'Nicht erschienen', en: 'No-show' },
  ownerBookDone: { de: 'Abgeschlossen', en: 'Completed' },
  ownerBookMarkedNoShow: {
    de: 'Als „Nicht erschienen“ markiert',
    en: 'Marked as “no-show”',
  },
  ownerBookConfirmTitle: {
    de: '{n} Termine als abgeschlossen markieren?',
    en: 'Mark {n} appointments as completed?',
  },
  ownerBookConfirmBody: {
    de: 'Kund:innen können dann bewerten. Wer nicht da war, markiere einzeln als „Nicht erschienen“.',
    en: 'Clients can then leave a review. Mark anyone who did not show up individually as “no-show”.',
  },
  ownerBookConfirmYes: { de: 'Ja, abschließen', en: 'Yes, complete' },
  ownerBookCompleteAll: { de: 'Alle {n} abschließen', en: 'Complete all {n}' },
  ownerBookClose: { de: 'Schließen', en: 'Close' },
} as const;
