import {
  buildSetupChecklist,
  servicesNobodyOffers,
  defaultScheduleFromSalonHours,
  isScheduleWithinSalonHours,
  currentAbsence,
  staffStatus,
  emailCopyCase,
  requiresEmailConsent,
  nextConsentOnEmailChange,
  isValidEmail,
  validateStaffForm,
  hasErrors,
  buildCreateStaffPayload,
  buildUpdateStaffPayload,
  weeklyHoursSummary,
  fillTemplate,
  initialsOf,
  toHhMm,
} from '../src/utils/teamOwner';
import type {
  EmailStatus,
  Staff,
  StaffScheduleDay,
  StaffScheduleDayInput,
  StaffServiceRef,
} from '../src/types/team';

// ─────────────────────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────────────────────

const salonWeek = (
  openDays: number[],
  open = '10:00',
  close = '18:00',
): StaffScheduleDay[] =>
  Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    isOpen: openDays.includes(dayOfWeek),
    openTime: openDays.includes(dayOfWeek) ? open : null,
    closeTime: openDays.includes(dayOfWeek) ? close : null,
  }));

const service = (id: string, name = id): StaffServiceRef => ({ id, name });

const makeStaff = (over: Partial<Staff> = {}): Staff => ({
  id: 'st-1',
  displayName: 'Amaka',
  avatarUrl: null,
  email: null,
  emailStatus: 'none',
  isOwner: false,
  isBookable: true,
  sortOrder: 0,
  services: [],
  schedule: [],
  absences: [],
  upcomingBookingCount: 0,
  ...over,
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. Screen 1 — setup checklist from SetupStatus + missing[]
// ─────────────────────────────────────────────────────────────────────────────

describe('T26 buildSetupChecklist', () => {
  it('returns the three rows always, in hours → services → staff order', () => {
    const rows = buildSetupChecklist({
      featureEnabled: true,
      teamMode: true,
      bookable: false,
      missing: [],
    });
    expect(rows.map((r) => r.key)).toEqual(['hours', 'services', 'staff']);
  });

  it('marks a row done exactly when its key is not in missing[]', () => {
    const rows = buildSetupChecklist({
      featureEnabled: true,
      teamMode: true,
      bookable: false,
      missing: ['staff'],
    });
    expect(rows).toEqual([
      { key: 'hours', done: true },
      { key: 'services', done: true },
      { key: 'staff', done: false },
    ]);
  });

  it('marks every row undone when all three are missing', () => {
    const rows = buildSetupChecklist({
      featureEnabled: true,
      teamMode: true,
      bookable: false,
      missing: ['hours', 'services', 'staff'],
    });
    expect(rows.every((r) => r.done === false)).toBe(true);
  });

  it('marks every row done when nothing is missing (bookable)', () => {
    const rows = buildSetupChecklist({
      featureEnabled: true,
      teamMode: true,
      bookable: true,
      missing: [],
    });
    expect(rows.every((r) => r.done === true)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Screens 3/4 — services nobody offers
// ─────────────────────────────────────────────────────────────────────────────

describe('T26 servicesNobodyOffers', () => {
  it('returns the services no team member offers (design: Kinderzöpfe)', () => {
    const all = [service('kb', 'Knotless Braids'), service('kz', 'Kinderzöpfe')];
    const staff = [
      makeStaff({ services: [service('kb', 'Knotless Braids')] }),
      makeStaff({ id: 'st-2', services: [service('kb', 'Knotless Braids')] }),
    ];
    expect(servicesNobodyOffers(all, staff)).toEqual([service('kz', 'Kinderzöpfe')]);
  });

  it('returns everything when there are no team members yet', () => {
    const all = [service('kb'), service('kz')];
    expect(servicesNobodyOffers(all, [])).toEqual(all);
  });

  it('returns nothing when every service is offered by someone', () => {
    const all = [service('kb'), service('kz')];
    const staff = [makeStaff({ services: [service('kb'), service('kz')] })];
    expect(servicesNobodyOffers(all, staff)).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Screens 5/6 — default schedule copies the salon's opening hours
// ─────────────────────────────────────────────────────────────────────────────

describe('T26 defaultScheduleFromSalonHours', () => {
  it('copies open days with the salon times and keeps closed days closed', () => {
    const salon = salonWeek([1, 2, 3, 4, 5, 6]);
    const result = defaultScheduleFromSalonHours(salon);
    expect(result).toHaveLength(7);
    expect(result[0]).toEqual({ dayOfWeek: 0, isOpen: false }); // Sunday closed
    expect(result[1]).toEqual({ dayOfWeek: 1, isOpen: true, openTime: '10:00', closeTime: '18:00' });
    expect(result[6]).toEqual({ dayOfWeek: 6, isOpen: true, openTime: '10:00', closeTime: '18:00' });
  });

  it('never opens a day the salon is closed on', () => {
    const salon = salonWeek([1, 2]); // salon open Mon+Tue only
    const result = defaultScheduleFromSalonHours(salon);
    expect(result.filter((d) => d.isOpen).map((d) => d.dayOfWeek)).toEqual([1, 2]);
    for (const day of result.filter((d) => !d.isOpen)) {
      expect(day.openTime).toBeUndefined();
      expect(day.closeTime).toBeUndefined();
    }
  });

  it('returns days sorted 0..6 regardless of input order', () => {
    const salon = salonWeek([1, 3, 5]).slice().reverse();
    expect(defaultScheduleFromSalonHours(salon).map((d) => d.dayOfWeek)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Screen 6 — staff hours must sit inside the salon's opening hours
// ─────────────────────────────────────────────────────────────────────────────

describe('T26 isScheduleWithinSalonHours', () => {
  const salon = salonWeek([1, 2, 3, 4, 5, 6]);

  it('accepts staff hours exactly equal to the salon hours', () => {
    const staff = defaultScheduleFromSalonHours(salon);
    expect(isScheduleWithinSalonHours(staff, salon)).toBe(true);
  });

  it('accepts staff hours strictly inside the salon hours', () => {
    const staff: StaffScheduleDayInput[] = [
      { dayOfWeek: 1, isOpen: true, openTime: '11:00', closeTime: '17:00' },
    ];
    expect(isScheduleWithinSalonHours(staff, salon)).toBe(true);
  });

  it('rejects staff opening before the salon opens', () => {
    const staff: StaffScheduleDayInput[] = [
      { dayOfWeek: 1, isOpen: true, openTime: '09:00', closeTime: '17:00' },
    ];
    expect(isScheduleWithinSalonHours(staff, salon)).toBe(false);
  });

  it('rejects staff closing after the salon closes', () => {
    const staff: StaffScheduleDayInput[] = [
      { dayOfWeek: 1, isOpen: true, openTime: '11:00', closeTime: '20:00' },
    ];
    expect(isScheduleWithinSalonHours(staff, salon)).toBe(false);
  });

  it('rejects an open staff day on a closed salon day', () => {
    const staff: StaffScheduleDayInput[] = [
      { dayOfWeek: 0, isOpen: true, openTime: '10:00', closeTime: '12:00' },
    ];
    expect(isScheduleWithinSalonHours(staff, salon)).toBe(false);
  });

  it('ignores closed staff days entirely', () => {
    const staff: StaffScheduleDayInput[] = [{ dayOfWeek: 1, isOpen: false }];
    expect(isScheduleWithinSalonHours(staff, salon)).toBe(true);
  });

  it('accepts Postgres HH:MM:SS salon times against HH:MM staff times (real API shape)', () => {
    const salonWithSeconds: StaffScheduleDay[] = [
      { dayOfWeek: 1, isOpen: true, openTime: '10:00:00', closeTime: '18:00:00' },
    ];
    const staff: StaffScheduleDayInput[] = [
      { dayOfWeek: 1, isOpen: true, openTime: '10:00', closeTime: '18:00' },
    ];
    expect(isScheduleWithinSalonHours(staff, salonWithSeconds)).toBe(true);
  });

  it('accepts HH:MM:SS staff times inside HH:MM:SS salon times', () => {
    const salonWithSeconds: StaffScheduleDay[] = [
      { dayOfWeek: 1, isOpen: true, openTime: '10:00:00', closeTime: '18:00:00' },
    ];
    const staff: StaffScheduleDayInput[] = [
      { dayOfWeek: 1, isOpen: true, openTime: '10:00:00', closeTime: '18:00:00' },
    ];
    expect(isScheduleWithinSalonHours(staff, salonWithSeconds)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4b. Postgres `time` columns come back as "HH:MM:SS" — normalise to "HH:MM"
// ─────────────────────────────────────────────────────────────────────────────

describe('T26 toHhMm (Postgres time normaliser)', () => {
  it('strips the seconds from a Postgres time', () => {
    expect(toHhMm('10:00:00')).toBe('10:00');
    expect(toHhMm('18:00:00')).toBe('18:00');
    expect(toHhMm('09:30:00')).toBe('09:30');
  });

  it('leaves an already-normalised HH:MM unchanged', () => {
    expect(toHhMm('10:00')).toBe('10:00');
  });

  it('zero-pads a single-digit hour', () => {
    expect(toHhMm('9:05')).toBe('09:05');
    expect(toHhMm('9:05:00')).toBe('09:05');
  });

  it('returns null for empty or unparseable values', () => {
    expect(toHhMm(null)).toBeNull();
    expect(toHhMm(undefined)).toBeNull();
    expect(toHhMm('')).toBeNull();
    expect(toHhMm('  ')).toBeNull();
    expect(toHhMm('nonsense')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Screens 3/4 — a person's status chip (absent > bookable > not bookable)
// ─────────────────────────────────────────────────────────────────────────────

describe('T26 currentAbsence / staffStatus', () => {
  const today = '2026-12-18';
  const absence = { id: 'ab-1', startDate: '2026-12-21', endDate: '2027-01-05', reason: 'Urlaub' };

  it('returns the absence whose range contains today (inclusive)', () => {
    const staff = makeStaff({
      absences: [{ ...absence, startDate: '2026-12-17', endDate: '2026-12-20' }],
    });
    expect(currentAbsence(staff, today)?.id).toBe('ab-1');
  });

  it('matches on the exact start and end day', () => {
    expect(
      currentAbsence(makeStaff({ absences: [{ ...absence, startDate: today, endDate: today }] }), today)
        ?.id,
    ).toBe('ab-1');
  });

  it('ignores a future absence', () => {
    expect(currentAbsence(makeStaff({ absences: [absence] }), today)).toBeNull();
  });

  it('status is "absent" when a current absence covers today', () => {
    const staff = makeStaff({
      isBookable: true,
      absences: [{ ...absence, startDate: '2026-12-17', endDate: '2026-12-20' }],
    });
    expect(staffStatus(staff, today)).toBe('absent');
  });

  it('status is "bookable" when there is no current absence', () => {
    expect(staffStatus(makeStaff({ isBookable: true, absences: [absence] }), today)).toBe('bookable');
  });

  it('status is "notBookable" when there is no current absence and the person is off', () => {
    expect(staffStatus(makeStaff({ isBookable: false }), today)).toBe('notBookable');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Screens 5/6 — the four e-mail copy cases + when a tick is required
// ─────────────────────────────────────────────────────────────────────────────

describe('T26 emailCopyCase / requiresEmailConsent', () => {
  const base = {
    isNew: false,
    originalEmail: 'amaka@beispiel.de' as string | null,
    originalStatus: 'active' as EmailStatus,
    nextEmail: 'amaka@beispiel.de',
  };

  it('case 1 — new member → "new"', () => {
    expect(emailCopyCase({ ...base, isNew: true, originalEmail: null, originalStatus: 'none' })).toBe(
      'new',
    );
  });

  it('case 2 — unchanged active e-mail → "unchanged"', () => {
    expect(emailCopyCase(base)).toBe('unchanged');
  });

  it('case 3 — changed e-mail → "changed"', () => {
    expect(emailCopyCase({ ...base, nextEmail: 'neu@beispiel.de' })).toBe('changed');
  });

  it('case 4 — same e-mail but status off → "reactivate"', () => {
    expect(emailCopyCase({ ...base, originalStatus: 'off' })).toBe('reactivate');
  });

  it('requires a tick for new / changed / reactivate, never for unchanged', () => {
    expect(requiresEmailConsent('new')).toBe(true);
    expect(requiresEmailConsent('changed')).toBe(true);
    expect(requiresEmailConsent('reactivate')).toBe(true);
    expect(requiresEmailConsent('unchanged')).toBe(false);
  });
});

describe('T26 nextConsentOnEmailChange (consent belongs to one address)', () => {
  it('resets the tick as soon as the e-mail text changes', () => {
    expect(nextConsentOnEmailChange('a@beispiel.de', 'b@beispiel.de', true)).toBe(false);
  });

  it('keeps the tick while the e-mail text is unchanged', () => {
    expect(nextConsentOnEmailChange('a@beispiel.de', 'a@beispiel.de', true)).toBe(true);
  });

  it('ignores whitespace-only differences (same trimmed address)', () => {
    expect(nextConsentOnEmailChange('a@beispiel.de', '  a@beispiel.de  ', true)).toBe(true);
  });

  it('leaves an unticked box unticked when the e-mail changes', () => {
    expect(nextConsentOnEmailChange('a@beispiel.de', 'b@beispiel.de', false)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Screens 5/6 — form validation
// ─────────────────────────────────────────────────────────────────────────────

describe('T26 isValidEmail', () => {
  it('accepts a normal address', () => {
    expect(isValidEmail('amaka@beispiel.de')).toBe(true);
  });
  it('rejects the design invalid sample (amaka@beispiel)', () => {
    expect(isValidEmail('amaka@beispiel')).toBe(false);
  });
  it('rejects an empty string', () => {
    expect(isValidEmail('')).toBe(false);
  });
});

describe('T26 validateStaffForm', () => {
  const base = {
    displayName: 'Amaka',
    email: '',
    emailConsent: false,
    serviceIds: ['sv-1'],
  };

  it('requires a name', () => {
    expect(
      validateStaffForm({ ...base, displayName: '   ' }, { isNew: true }).displayName,
    ).toBe('required');
  });

  it('accepts a 60-char name and rejects 61', () => {
    const sixty = 'a'.repeat(60);
    expect(validateStaffForm({ ...base, displayName: sixty }, { isNew: true }).displayName).toBeUndefined();
    expect(
      validateStaffForm({ ...base, displayName: 'a'.repeat(61) }, { isNew: true }).displayName,
    ).toBe('tooLong');
  });

  it('rejects a malformed e-mail', () => {
    expect(
      validateStaffForm({ ...base, email: 'amaka@beispiel' }, { isNew: true }).email,
    ).toBe('invalid');
  });

  it('does not require the tick for a new member with no e-mail', () => {
    expect(validateStaffForm({ ...base, email: '' }, { isNew: true }).emailConsent).toBeUndefined();
  });

  it('requires the tick for a new member with an e-mail', () => {
    expect(
      validateStaffForm({ ...base, email: 'neu@beispiel.de' }, { isNew: true }).emailConsent,
    ).toBe('required');
  });

  it('requires the tick when an existing e-mail changes', () => {
    const errors = validateStaffForm(
      { ...base, email: 'neu@beispiel.de' },
      { isNew: false, originalEmail: 'alt@beispiel.de', originalEmailStatus: 'active' },
    );
    expect(errors.emailConsent).toBe('required');
  });

  it('does not require the tick when an existing active e-mail is untouched', () => {
    const errors = validateStaffForm(
      { ...base, email: 'amaka@beispiel.de' },
      { isNew: false, originalEmail: 'amaka@beispiel.de', originalEmailStatus: 'active' },
    );
    expect(errors.emailConsent).toBeUndefined();
  });

  it('requires a re-tick when the e-mail status is off (even if unchanged)', () => {
    const errors = validateStaffForm(
      { ...base, email: 'amaka@beispiel.de' },
      { isNew: false, originalEmail: 'amaka@beispiel.de', originalEmailStatus: 'off' },
    );
    expect(errors.emailConsent).toBe('required');
  });

  it('requires at least one service', () => {
    expect(
      validateStaffForm({ ...base, serviceIds: [] }, { isNew: true }).serviceIds,
    ).toBe('required');
  });

  it('never validates an e-mail or tick for the owner (no e-mail field)', () => {
    const errors = validateStaffForm(
      { ...base, email: '', emailConsent: false, isOwner: true },
      { isNew: true, isOwner: true },
    );
    expect(errors.email).toBeUndefined();
    expect(errors.emailConsent).toBeUndefined();
    expect(errors.displayName).toBeUndefined();
    expect(errors.serviceIds).toBeUndefined();
  });
});

describe('T26 hasErrors (only counting set errors)', () => {
  it('is false for an empty error object', () => {
    expect(hasErrors({})).toBe(false);
  });

  it('is false when every key is present but undefined (Object.keys would count them)', () => {
    expect(hasErrors({ displayName: undefined, email: undefined, emailConsent: undefined })).toBe(
      false,
    );
  });

  it('is true as soon as one error is set', () => {
    expect(hasErrors({ displayName: 'required' })).toBe(true);
  });

  it('stays true when a cleared key is undefined next to a set one', () => {
    expect(hasErrors({ displayName: undefined, email: 'invalid' })).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. Screens 5/6 — payload building
// ─────────────────────────────────────────────────────────────────────────────

describe('T26 buildCreateStaffPayload', () => {
  const salon = salonWeek([1, 2, 3, 4, 5, 6]);

  it('sends the trimmed name, the services and the salon hours as the default schedule', () => {
    const payload = buildCreateStaffPayload(
      { displayName: '  Amaka ', email: '', emailConsent: false, serviceIds: ['sv-1'] },
      salon,
    );
    expect(payload.displayName).toBe('Amaka');
    expect(payload.serviceIds).toEqual(['sv-1']);
    expect(payload.schedule).toEqual(defaultScheduleFromSalonHours(salon));
    expect('email' in payload).toBe(false);
    expect('emailConsent' in payload).toBe(false);
  });

  it('includes the e-mail and emailConsent:true only when the tick is set', () => {
    const payload = buildCreateStaffPayload(
      {
        displayName: 'Amaka',
        email: 'amaka@beispiel.de',
        emailConsent: true,
        serviceIds: ['sv-1'],
      },
      salon,
    );
    expect(payload.email).toBe('amaka@beispiel.de');
    expect(payload.emailConsent).toBe(true);
  });

  it('never sends an e-mail field for the owner', () => {
    const payload = buildCreateStaffPayload(
      {
        displayName: 'Nala',
        email: 'nala@beispiel.de',
        emailConsent: true,
        serviceIds: ['sv-1'],
        isOwner: true,
      },
      salon,
    );
    expect(payload.isOwner).toBe(true);
    expect('email' in payload).toBe(false);
    expect('emailConsent' in payload).toBe(false);
  });
});

describe('T26 buildUpdateStaffPayload (only changed fields)', () => {
  const salon = salonWeek([1, 2, 3, 4, 5, 6]);
  const original = makeStaff({
    displayName: 'Amaka',
    email: 'amaka@beispiel.de',
    emailStatus: 'active',
    services: [service('sv-1', 'Knotless Braids')],
    schedule: defaultScheduleFromSalonHours(salon).map((d) => ({
      dayOfWeek: d.dayOfWeek,
      isOpen: d.isOpen,
      openTime: d.openTime ?? null,
      closeTime: d.closeTime ?? null,
    })),
    isBookable: true,
  });

  const unchanged = {
    displayName: 'Amaka',
    email: 'amaka@beispiel.de',
    emailConsent: false,
    serviceIds: ['sv-1'],
    schedule: defaultScheduleFromSalonHours(salon),
    isBookable: true,
  };

  it('returns an empty payload when nothing changed', () => {
    expect(buildUpdateStaffPayload(original, unchanged)).toEqual({});
  });

  it('includes only the displayName when just the name changed', () => {
    expect(buildUpdateStaffPayload(original, { ...unchanged, displayName: 'Amaka K.' })).toEqual({
      displayName: 'Amaka K.',
    });
  });

  it('includes the e-mail and emailConsent:true when the e-mail changed and is ticked', () => {
    const payload = buildUpdateStaffPayload(original, {
      ...unchanged,
      email: 'neu@beispiel.de',
      emailConsent: true,
    });
    expect(payload).toEqual({ email: 'neu@beispiel.de', emailConsent: true });
  });

  it('never sets emailConsent when the tick is not set', () => {
    const payload = buildUpdateStaffPayload(original, {
      ...unchanged,
      email: 'neu@beispiel.de',
      emailConsent: false,
    });
    expect('emailConsent' in payload).toBe(false);
  });

  it('reactivating an off e-mail sends the unchanged address plus the consent', () => {
    const off = makeStaff({
      email: 'amaka@beispiel.de',
      emailStatus: 'off',
      isOwner: false,
      services: original.services,
      schedule: original.schedule,
      isBookable: true,
    });
    expect(buildUpdateStaffPayload(off, { ...unchanged, emailConsent: true })).toEqual({
      email: 'amaka@beispiel.de',
      emailConsent: true,
    });
  });

  it('sends no e-mail field for an untouched active address', () => {
    const payload = buildUpdateStaffPayload(original, unchanged);
    expect('email' in payload).toBe(false);
    expect('emailConsent' in payload).toBe(false);
  });

  it('includes isBookable only when it changed', () => {
    expect(buildUpdateStaffPayload(original, { ...unchanged, isBookable: false })).toEqual({
      isBookable: false,
    });
  });

  it('includes serviceIds only when the selection changed', () => {
    expect(buildUpdateStaffPayload(original, { ...unchanged, serviceIds: ['sv-1', 'sv-2'] })).toEqual({
      serviceIds: ['sv-1', 'sv-2'],
    });
  });

  it('includes schedule only when the hours changed', () => {
    const nextSchedule = defaultScheduleFromSalonHours(salon).map((d) =>
      d.dayOfWeek === 1 ? { ...d, openTime: '11:00', closeTime: '17:00' } : d,
    );
    expect(buildUpdateStaffPayload(original, { ...unchanged, schedule: nextSchedule })).toEqual({
      schedule: nextSchedule,
    });
  });

  it('never includes any e-mail field for the owner', () => {
    const owner = makeStaff({ isOwner: true, email: null, emailStatus: 'none' });
    const payload = buildUpdateStaffPayload(owner, {
      ...unchanged,
      email: 'owner@beispiel.de',
      emailConsent: true,
      isOwner: true,
    });
    expect('email' in payload).toBe(false);
    expect('emailConsent' in payload).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. Screen 6 hint — salon-hours summary + small helpers
// ─────────────────────────────────────────────────────────────────────────────

describe('T26 weeklyHoursSummary', () => {
  it('compresses the design week to "Mo 10–18 Uhr, Di–Sa 10–20 Uhr, So geschlossen"', () => {
    const salon: StaffScheduleDay[] = [
      { dayOfWeek: 0, isOpen: false, openTime: null, closeTime: null },
      { dayOfWeek: 1, isOpen: true, openTime: '10:00', closeTime: '18:00' },
      { dayOfWeek: 2, isOpen: true, openTime: '10:00', closeTime: '20:00' },
      { dayOfWeek: 3, isOpen: true, openTime: '10:00', closeTime: '20:00' },
      { dayOfWeek: 4, isOpen: true, openTime: '10:00', closeTime: '20:00' },
      { dayOfWeek: 5, isOpen: true, openTime: '10:00', closeTime: '20:00' },
      { dayOfWeek: 6, isOpen: true, openTime: '10:00', closeTime: '20:00' },
    ];
    expect(weeklyHoursSummary(salon, 'de')).toBe('Mo 10–18 Uhr, Di–Sa 10–20 Uhr, So geschlossen');
  });

  it('summarizes a Mon–Fri week as one run', () => {
    const salon = salonWeek([1, 2, 3, 4, 5]);
    expect(weeklyHoursSummary(salon, 'de')).toBe('Mo–Fr 10–18 Uhr, Sa, So geschlossen');
  });
});

describe('T26 fillTemplate / initialsOf', () => {
  it('fills every {name} placeholder', () => {
    expect(fillTemplate('Hallo {name}, tschüss {name}.', { name: 'Amaka' })).toBe(
      'Hallo Amaka, tschüss Amaka.',
    );
  });

  it('leaves unknown placeholders untouched', () => {
    expect(fillTemplate('Hallo {name}.', {})).toBe('Hallo {name}.');
  });

  it('takes one initial for a single name and two for a full name', () => {
    expect(initialsOf('Nala')).toBe('N');
    expect(initialsOf('Anna K.')).toBe('AK');
    expect(initialsOf('   ')).toBe('?');
  });
});
