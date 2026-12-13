// apps/mobile/src/contexts/translations/teamOwner.ts
// 1.0.7 Salon — owner-side team management strings.
// M0 ships only the strings M0 code uses (the e-mail-status labels returned by
// `emailStatusLabelKey`). The rest of the owner team copy is filled from the design
// (~/Downloads/HairConnekt-Salon-Design-1.0.7/) in M1 (owner team screens).
export const TEAM_OWNER_TRANSLATIONS = {
  teamEmailStatusNone: { de: 'Keine E-Mail hinterlegt', en: 'No e-mail on file' },
  teamEmailStatusActive: { de: 'E-Mail aktiv', en: 'E-mail active' },
  teamEmailStatusOff: { de: 'E-Mail aus', en: 'E-mail off' },
} as const;
