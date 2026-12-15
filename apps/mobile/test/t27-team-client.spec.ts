// apps/mobile/test/t27-team-client.spec.ts
// HAI-31 — M3 client booking with team. Pure logic only, no rendering.
import {
  buildStepPlan,
  stepCounterFor,
  resolveBookingStaffId,
  slotsOptionsFor,
  createBookingStaffField,
  bookingStaffDisplay,
  buildBookingDetailsPath,
  buildBookingStepPath,
  reconcileStaffPick,
  mapSlotAlternatives,
  shouldShowNextFreeDay,
  TEAM_PROVIDER_TYPES,
} from '../src/utils/teamClient';
import { formatShortDate } from '../src/utils/teamFormat';
import { TEAM_CLIENT_TRANSLATIONS } from '../src/contexts/translations/teamClient';
import { BASE_TRANSLATIONS } from '../src/contexts/LanguageContext';
import { TEAM_OWNER_TRANSLATIONS } from '../src/contexts/translations/teamOwner';
import { TEAM_OWNER_BOOKINGS_TRANSLATIONS } from '../src/contexts/translations/teamOwnerBookings';

// ─────────────────────────────────────────────────────────────────────────────
// 1. Step plan — which steps exist, counter totals, skip & none-offers
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 buildStepPlan', () => {
  it('classic (teamMode:false) keeps the existing 4-step flow with no staff step', () => {
    const plan = buildStepPlan({ teamMode: false, offeringStaffIds: ['a', 'b'] });
    expect(plan.team).toBe(false);
    expect(plan.totalSteps).toBe(4);
    expect(plan.steps).toEqual(['services', 'datetime', 'details', 'confirmation']);
    expect(plan.hasStaffStep).toBe(false);
    expect(plan.staffStepSkipped).toBe(false);
    expect(plan.noneOffers).toBe(false);
    expect(plan.skippedStaffId).toBeNull();
  });

  it('team with 2+ people offering → 5 steps including the person step', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['a', 'b'] });
    expect(plan.team).toBe(true);
    expect(plan.totalSteps).toBe(5);
    expect(plan.steps).toEqual(['services', 'staff', 'datetime', 'details', 'confirmation']);
    expect(plan.hasStaffStep).toBe(true);
    expect(plan.staffStepSkipped).toBe(false);
    expect(plan.noneOffers).toBe(false);
    expect(plan.skippedStaffId).toBeNull();
  });

  it('team with exactly 1 person offering → skip the person step (4 steps, id carried)', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['st-only'] });
    expect(plan.team).toBe(true);
    expect(plan.totalSteps).toBe(4);
    expect(plan.steps).toEqual(['services', 'datetime', 'details', 'confirmation']);
    expect(plan.hasStaffStep).toBe(false);
    expect(plan.staffStepSkipped).toBe(true);
    expect(plan.noneOffers).toBe(false);
    expect(plan.skippedStaffId).toBe('st-only');
  });

  it('team with 0 people offering → none-offers screen still step 2 of 5', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: [] });
    expect(plan.team).toBe(true);
    expect(plan.totalSteps).toBe(5);
    expect(plan.steps).toEqual(['services', 'staff', 'datetime', 'details', 'confirmation']);
    expect(plan.hasStaffStep).toBe(false);
    expect(plan.staffStepSkipped).toBe(false);
    expect(plan.noneOffers).toBe(true);
    expect(plan.skippedStaffId).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Step counter "Schritt x von y"
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 stepCounterFor', () => {
  it('classic: 1/4, 2/4, 3/4 and no counter on confirmation', () => {
    const plan = buildStepPlan({ teamMode: false, offeringStaffIds: [] });
    expect(stepCounterFor(plan, 'services')).toEqual({ number: 1, total: 4 });
    expect(stepCounterFor(plan, 'staff')).toBeNull();
    expect(stepCounterFor(plan, 'datetime')).toEqual({ number: 2, total: 4 });
    expect(stepCounterFor(plan, 'details')).toEqual({ number: 3, total: 4 });
    expect(stepCounterFor(plan, 'confirmation')).toBeNull();
  });

  it('team 5 steps: 1/5, 2/5, 3/5, 4/5 and no counter on confirmation', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['a', 'b'] });
    expect(stepCounterFor(plan, 'services')).toEqual({ number: 1, total: 5 });
    expect(stepCounterFor(plan, 'staff')).toEqual({ number: 2, total: 5 });
    expect(stepCounterFor(plan, 'datetime')).toEqual({ number: 3, total: 5 });
    expect(stepCounterFor(plan, 'details')).toEqual({ number: 4, total: 5 });
    expect(stepCounterFor(plan, 'confirmation')).toBeNull();
  });

  it('team skip (4 steps): datetime is 2/4, details 3/4', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['st-only'] });
    expect(stepCounterFor(plan, 'services')).toEqual({ number: 1, total: 4 });
    expect(stepCounterFor(plan, 'staff')).toBeNull();
    expect(stepCounterFor(plan, 'datetime')).toEqual({ number: 2, total: 4 });
    expect(stepCounterFor(plan, 'details')).toEqual({ number: 3, total: 4 });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Resolved staff id (slots + create payload share this rule)
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 resolveBookingStaffId', () => {
  it('classic never resolves a staff id, even if one was passed', () => {
    const plan = buildStepPlan({ teamMode: false, offeringStaffIds: ['a', 'b'] });
    expect(resolveBookingStaffId(plan, 'st-1')).toBeNull();
  });

  it('team choose-step: carries the explicit pick', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['a', 'b'] });
    expect(resolveBookingStaffId(plan, 'st-1')).toBe('st-1');
  });

  it('team choose-step: "Keine Präferenz" (null) resolves to no staff id', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['a', 'b'] });
    expect(resolveBookingStaffId(plan, null)).toBeNull();
  });

  it('team skip-step: resolves to the single person even without a pick', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['st-only'] });
    expect(resolveBookingStaffId(plan, null)).toBe('st-only');
  });

  it('team none-offers: no staff id', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: [] });
    expect(resolveBookingStaffId(plan, null)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Slots query options per case
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 slotsOptionsFor', () => {
  it('classic sends serviceIds but never staffId', () => {
    const plan = buildStepPlan({ teamMode: false, offeringStaffIds: [] });
    const opts = slotsOptionsFor(plan, ['a', 'b'], null);
    expect(opts).toEqual({ serviceIds: ['a', 'b'] });
    expect('staffId' in opts).toBe(false);
  });

  it('team with a chosen person sends serviceIds + staffId', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['a', 'b'] });
    expect(slotsOptionsFor(plan, ['a'], 'st-1')).toEqual({ serviceIds: ['a'], staffId: 'st-1' });
  });

  it('team "Keine Präferenz" sends serviceIds only, never staffId', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['a', 'b'] });
    const opts = slotsOptionsFor(plan, ['a'], null);
    expect(opts).toEqual({ serviceIds: ['a'] });
    expect('staffId' in opts).toBe(false);
  });

  it('team skip-step sends serviceIds + the single person id', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['st-only'] });
    expect(slotsOptionsFor(plan, ['a'], null)).toEqual({ serviceIds: ['a'], staffId: 'st-only' });
  });

  it('omits the serviceIds key entirely when no services are selected', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['a', 'b'] });
    const opts = slotsOptionsFor(plan, [], null);
    expect('serviceIds' in opts).toBe(false);
    expect('staffId' in opts).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Create payload staffId field
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 createBookingStaffField', () => {
  it('classic has no staffId key', () => {
    const plan = buildStepPlan({ teamMode: false, offeringStaffIds: [] });
    const field = createBookingStaffField(plan, null);
    expect(field).toEqual({});
    expect('staffId' in field).toBe(false);
  });

  it('team chosen person → { staffId }', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['a', 'b'] });
    expect(createBookingStaffField(plan, 'st-1')).toEqual({ staffId: 'st-1' });
  });

  it('team "Keine Präferenz" → no staffId key', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['a', 'b'] });
    const field = createBookingStaffField(plan, null);
    expect(field).toEqual({});
    expect('staffId' in field).toBe(false);
  });

  it('team skip-step → { staffId: the single person }', () => {
    const plan = buildStepPlan({ teamMode: true, offeringStaffIds: ['st-only'] });
    expect(createBookingStaffField(plan, null)).toEqual({ staffId: 'st-only' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Person label for a booking (HAI-34: the placeholder is team-flow only)
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 bookingStaffDisplay', () => {
  it('shows the person name when the booking has a staff member', () => {
    expect(bookingStaffDisplay({ staff: { displayName: 'Amaka' }, teamMode: true })).toEqual({
      kind: 'name',
      name: 'Amaka',
    });
  });

  it('shows the person name even outside team mode when a staff member is set', () => {
    expect(bookingStaffDisplay({ staff: { displayName: 'Amaka' }, teamMode: false })).toEqual({
      kind: 'name',
      name: 'Amaka',
    });
  });

  it('shows nothing for a classic salon booking without a resolved person (regression)', () => {
    expect(bookingStaffDisplay({ staff: null, teamMode: false })).toEqual({ kind: 'none' });
  });

  it('shows the assigned placeholder only for a team booking without a resolved person', () => {
    expect(bookingStaffDisplay({ staff: null, teamMode: true })).toEqual({ kind: 'assigned' });
  });

  it('treats a staff member with a null displayName as the assigned label in team mode', () => {
    expect(bookingStaffDisplay({ staff: { displayName: null }, teamMode: true })).toEqual({
      kind: 'assigned',
    });
  });

  it('treats a staff member with a null displayName as nothing outside team mode', () => {
    expect(bookingStaffDisplay({ staff: { displayName: null }, teamMode: false })).toEqual({
      kind: 'none',
    });
  });

  it('TEAM_PROVIDER_TYPES lists exactly salon and barber', () => {
    expect([...TEAM_PROVIDER_TYPES].sort()).toEqual(['barber', 'salon']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6b. Details return path (login redirect + alternative picker share it)
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 buildBookingDetailsPath', () => {
  it('carries the person and step count for a team booking', () => {
    const path = buildBookingDetailsPath({
      providerId: 'p1',
      selectedServiceIds: 's1,s2',
      totalPrice: '80.00',
      date: '2026-12-18',
      time: '11:30',
      teamMode: true,
      staffId: 'st-1',
      staffName: 'Amaka',
      totalSteps: 5,
    });
    expect(path).toBe(
      '/(client)/booking/details?providerId=p1&selectedServiceIds=s1%2Cs2&totalPrice=80.00&date=2026-12-18&time=11%3A30&teamMode=1&staffId=st-1&staffName=Amaka&totalSteps=5',
    );
  });

  it('omits every team param for a classic booking', () => {
    const path = buildBookingDetailsPath({
      providerId: 'p1',
      selectedServiceIds: 's1',
      totalPrice: '40.00',
      date: '2026-12-18',
      time: '09:00',
      teamMode: false,
      totalSteps: 4,
    });
    expect(path).toBe(
      '/(client)/booking/details?providerId=p1&selectedServiceIds=s1&totalPrice=40.00&date=2026-12-18&time=09%3A00&totalSteps=4',
    );
    expect(path).not.toContain('teamMode');
    expect(path).not.toContain('staffId');
  });

  it('omits empty optional fields', () => {
    const path = buildBookingDetailsPath({ date: '2026-12-18', time: '09:00' });
    expect(path).toBe('/(client)/booking/details?date=2026-12-18&time=09%3A00');
  });

  it('keeps the chosen person through the login redirect and the alternative picker', () => {
    const login = buildBookingDetailsPath({
      providerId: 'p1',
      selectedServiceIds: 's1',
      totalPrice: '80.00',
      date: '2026-12-18',
      time: '11:30',
      teamMode: true,
      staffId: 'st-1',
      staffName: 'Amaka',
      totalSteps: 5,
    });
    const alternative = buildBookingDetailsPath({
      providerId: 'p1',
      selectedServiceIds: 's1',
      totalPrice: '80.00',
      date: '2026-12-19',
      time: '09:00',
      teamMode: true,
      staffId: 'st-1',
      staffName: 'Amaka',
      totalSteps: 5,
    });
    for (const path of [login, alternative]) {
      expect(path).toContain('teamMode=1');
      expect(path).toContain('staffId=st-1');
      expect(path).toContain('staffName=Amaka');
      expect(path).toContain('totalSteps=5');
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6c. Explicit step paths (the booking screens are tab routes → back() leaves the flow)
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 buildBookingStepPath', () => {
  it('builds the services step with the provider only', () => {
    expect(buildBookingStepPath('services', { providerId: 'p1' })).toBe(
      '/(client)/booking/services?providerId=p1',
    );
  });

  it('builds the staff step with the team context (services, price, step count)', () => {
    const path = buildBookingStepPath('staff', {
      providerId: 'p1',
      selectedServiceIds: 's1,s2',
      totalPrice: '80.00',
      totalSteps: 5,
      serviceNames: 'Cut, Colour',
      totalDuration: '90',
      noneOffers: false,
    });
    expect(path).toBe(
      '/(client)/booking/staff?providerId=p1&selectedServiceIds=s1%2Cs2&totalPrice=80.00&totalSteps=5&serviceNames=Cut%2C+Colour&totalDuration=90&noneOffers=0',
    );
  });

  it('builds the datetime step with the team params and the chosen person', () => {
    const path = buildBookingStepPath('datetime', {
      providerId: 'p1',
      selectedServiceIds: 's1',
      totalPrice: '40.00',
      teamMode: true,
      totalSteps: 5,
      staffId: 'st-1',
      staffName: 'Amaka',
    });
    expect(path).toContain('/(client)/booking/datetime?');
    expect(path).toContain('teamMode=1');
    expect(path).toContain('staffId=st-1');
    expect(path).toContain('staffName=Amaka');
    expect(path).toContain('totalSteps=5');
  });

  it('marks the none-offers staff step when asked', () => {
    const path = buildBookingStepPath('staff', { providerId: 'p1', noneOffers: true, totalSteps: 5 });
    expect(path).toContain('noneOffers=1');
  });

  it('omits every empty optional (datetime with the provider only)', () => {
    expect(buildBookingStepPath('datetime', { providerId: 'p1' })).toBe(
      '/(client)/booking/datetime?providerId=p1',
    );
  });

  it('carries the refresh cache-buster for the datetime step (BUG-113)', () => {
    expect(buildBookingStepPath('datetime', { providerId: 'p1', refresh: '1700000000000' })).toBe(
      '/(client)/booking/datetime?providerId=p1&refresh=1700000000000',
    );
  });

  it('buildBookingDetailsPath is the details step of the same builder', () => {
    const input = {
      providerId: 'p1',
      selectedServiceIds: 's1',
      totalPrice: '80.00',
      date: '2026-12-18',
      time: '11:30',
      teamMode: true,
      staffId: 'st-1',
      staffName: 'Amaka',
      totalSteps: 5,
    };
    expect(buildBookingDetailsPath(input)).toBe(buildBookingStepPath('details', input));
  });

  it('keeps serviceNames and totalDuration on the date & time path (details → date & time)', () => {
    const path = buildBookingStepPath('datetime', {
      providerId: 'p1',
      selectedServiceIds: 's1,s2',
      totalPrice: '80.00',
      teamMode: true,
      totalSteps: 5,
      staffId: 'st-1',
      staffName: 'Amaka',
      serviceNames: 'Cut, Colour',
      totalDuration: '90',
    });
    expect(path).toContain('serviceNames=Cut%2C+Colour');
    expect(path).toContain('totalDuration=90');
  });

  it('buildBookingDetailsPath keeps serviceNames and totalDuration (login redirect / alternative)', () => {
    const path = buildBookingDetailsPath({
      providerId: 'p1',
      selectedServiceIds: 's1,s2',
      totalPrice: '80.00',
      date: '2026-12-18',
      time: '11:30',
      teamMode: true,
      staffId: 'st-1',
      staffName: 'Amaka',
      totalSteps: 5,
      serviceNames: 'Cut, Colour',
      totalDuration: '90',
    });
    expect(path).toContain('serviceNames=Cut%2C+Colour');
    expect(path).toContain('totalDuration=90');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6d. Staff pick reconciliation after a fresh list load
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 reconcileStaffPick', () => {
  it('keeps the picked person while they are still in the list', () => {
    expect(reconcileStaffPick('st-1', [{ id: 'st-1' }, { id: 'st-2' }])).toBe('st-1');
  });

  it('resets to "Keine Präferenz" (null) when the picked person is gone', () => {
    expect(reconcileStaffPick('st-1', [{ id: 'st-2' }])).toBeNull();
  });

  it('keeps "Keine Präferenz" (null) as null', () => {
    expect(reconcileStaffPick(null, [{ id: 'st-1' }])).toBeNull();
  });

  it('resets when the list is empty', () => {
    expect(reconcileStaffPick('st-1', [])).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Alternatives mapping (SLOT_TAKEN / STAFF_NOT_AVAILABLE)
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 mapSlotAlternatives', () => {
  it('maps alternatives to tappable options with a German date label', () => {
    const options = mapSlotAlternatives(
      [
        { date: '2026-12-18', time: '11:30' },
        { date: '2026-12-19', time: '09:00' },
      ],
      'de',
    );
    expect(options).toEqual([
      { id: '2026-12-18_11:30', date: '2026-12-18', time: '11:30', dateLabel: formatShortDate('2026-12-18', 'de') },
      { id: '2026-12-19_09:00', date: '2026-12-19', time: '09:00', dateLabel: formatShortDate('2026-12-19', 'de') },
    ]);
    expect(options[0].dateLabel).toBe('Fr., 18.12.');
  });

  it('uses the English date label for en', () => {
    const options = mapSlotAlternatives([{ date: '2026-12-18', time: '11:30' }], 'en');
    expect(options[0].dateLabel).toBe('Fri, 18 Dec');
  });

  it('returns an empty list for a missing or empty alternatives array', () => {
    expect(mapSlotAlternatives(undefined, 'de')).toEqual([]);
    expect(mapSlotAlternatives(null, 'de')).toEqual([]);
    expect(mapSlotAlternatives([], 'de')).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. "Next free day" button visibility
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 shouldShowNextFreeDay', () => {
  it('is visible when the day has no free start and a later nextAvailableDate exists', () => {
    expect(
      shouldShowNextFreeDay({ availableSlotCount: 0, nextAvailableDate: '2026-12-18', selectedDate: '2026-12-17' }),
    ).toBe(true);
  });

  it('is hidden when the day still has free starts', () => {
    expect(
      shouldShowNextFreeDay({ availableSlotCount: 3, nextAvailableDate: '2026-12-18', selectedDate: '2026-12-17' }),
    ).toBe(false);
  });

  it('is hidden when the response carries no nextAvailableDate', () => {
    expect(
      shouldShowNextFreeDay({ availableSlotCount: 0, nextAvailableDate: null, selectedDate: '2026-12-17' }),
    ).toBe(false);
    expect(
      shouldShowNextFreeDay({ availableSlotCount: 0, nextAvailableDate: undefined, selectedDate: '2026-12-17' }),
    ).toBe(false);
  });

  it('is hidden when nextAvailableDate equals the selected day', () => {
    expect(
      shouldShowNextFreeDay({ availableSlotCount: 0, nextAvailableDate: '2026-12-17', selectedDate: '2026-12-17' }),
    ).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. teamClient translation copy is wired, complete and non-overlapping
// ─────────────────────────────────────────────────────────────────────────────
describe('T27 teamClient translations', () => {
  const requiredKeys = [
    'teamClientTabTeam',
    'teamClientChooseTitle',
    'teamClientOnlyOfferingHint',
    'teamClientNoPreference',
    'teamClientNoPreferenceSub',
    'teamClientNoneOffersTitle',
    'teamClientNoneOffersText',
    'teamClientChangeServices',
    'teamClientChange',
    'teamClientNoPreferenceNote',
    'teamClientSlotLabelPerson',
    'teamClientSlotLabelAny',
    'teamClientEmptyPersonTitle',
    'teamClientEmptyAnyTitle',
    'teamClientEmptyText',
    'teamClientNextFreeDay',
    'teamClientSlotTakenTitle',
    'teamClientSlotTakenTextPerson',
    'teamClientSlotTakenTextAny',
    'teamClientChooseOtherTime',
    'teamClientAtName',
    'teamClientAssignedToSalon',
    'teamClientTeamMemberLabel',
    'teamClientNotAvailable',
    'teamClientNoTeamAvailable',
  ] as const;

  it('defines every M3 client key with a German and an English string', () => {
    for (const key of requiredKeys) {
      const entry = TEAM_CLIENT_TRANSLATIONS[key as keyof typeof TEAM_CLIENT_TRANSLATIONS];
      expect(entry).toBeDefined();
      expect(entry.de.length).toBeGreaterThan(0);
      expect(entry.en.length).toBeGreaterThan(0);
    }
  });

  it('carries the exact design copy for the key strings', () => {
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientTabTeam.de).toBe('Team');
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientChooseTitle.de).toBe('Bei wem möchtest du buchen?');
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientNoPreference.de).toBe('Keine Präferenz');
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientNoneOffersTitle.de).toBe(
      'Diese Kombination bietet niemand im Team an',
    );
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientChangeServices.de).toBe('Services ändern');
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientSlotTakenTitle.de).toBe('Diese Zeit wurde gerade vergeben');
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientChooseOtherTime.de).toBe('Andere Zeit wählen');
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientAssignedToSalon.de).toBe(
      'Teammitglied – wird vom Salon zugeteilt',
    );
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientNextFreeDay.de).toBe('Zum nächsten freien Tag');
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientNoTeamAvailable.de).toBe(
      'Gerade ist kein Teammitglied online buchbar.',
    );
    expect(TEAM_CLIENT_TRANSLATIONS.teamClientNoTeamAvailable.en).toBe(
      'No team member can be booked online right now.',
    );
  });

  it('does not overlap with the base dictionary or the owner dictionaries', () => {
    const keys = Object.keys(TEAM_CLIENT_TRANSLATIONS);
    const base = Object.keys(BASE_TRANSLATIONS);
    const owner = Object.keys(TEAM_OWNER_TRANSLATIONS);
    const ownerBookings = Object.keys(TEAM_OWNER_BOOKINGS_TRANSLATIONS);
    const intersect = (a: string[], b: string[]) => a.filter((k) => b.includes(k));
    expect(intersect(keys, base)).toEqual([]);
    expect(intersect(keys, owner)).toEqual([]);
    expect(intersect(keys, ownerBookings)).toEqual([]);
  });
});
