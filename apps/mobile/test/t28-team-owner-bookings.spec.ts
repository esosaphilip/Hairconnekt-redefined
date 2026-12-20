// apps/mobile/test/t28-team-owner-bookings.spec.ts
// HAI-43 — M2 owner bookings with team. Pure logic only, no rendering.
import {
  filterBookingsByStaff,
  bookingPersonLine,
  eligibleStaffForBooking,
  preselectStaffId,
  isRequestedWish,
  personRowLabelKey,
  bookingDurationMinutes,
  bookingEndMinutes,
  openTodayBookings,
  openTodayCount,
  berlinNow,
  rowsNeedingStart,
  chunkBookingIds,
  hasMoreBookings,
  readBookingsPage,
  BOOKINGS_PAGE_LIMIT,
  bulkCompleteOutcome,
  mapBulkCompleteResults,
  staffMissingBookedServices,
} from '../src/utils/teamOwnerBookings';
import { TEAM_OWNER_BOOKINGS_TRANSLATIONS } from '../src/contexts/translations/teamOwnerBookings';
import { BASE_TRANSLATIONS } from '../src/contexts/LanguageContext';
import { TEAM_OWNER_TRANSLATIONS } from '../src/contexts/translations/teamOwner';
import { TEAM_CLIENT_TRANSLATIONS } from '../src/contexts/translations/teamClient';

type BookingLike = {
  id: string;
  status?: string;
  scheduledDate?: string;
  scheduledTime?: string;
  totalMinutes?: number;
  services?: Array<{ id?: string; name?: string; durationMin?: number }>;
  staff?: { id: string; displayName?: string | null } | null;
  requestedStaffId?: string | null;
};

type StaffLike = {
  id: string;
  displayName?: string | null;
  isBookable?: boolean;
  services?: Array<{ id: string }>;
};

// ─────────────────────────────────────────────────────────────────────────────
// 1. Calendar person filter (screen 9)
// ─────────────────────────────────────────────────────────────────────────────
describe('T28 filterBookingsByStaff', () => {
  const bookings: BookingLike[] = [
    { id: 'b1', staff: { id: 'st-amaka' } },
    { id: 'b2', staff: { id: 'st-nala' } },
    { id: 'b3', staff: null },
  ];

  it('returns every booking for "Alle" (no staff id)', () => {
    expect(filterBookingsByStaff(bookings, null).map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
  });

  it('returns only the bookings of the selected person', () => {
    expect(filterBookingsByStaff(bookings, 'st-amaka').map((b) => b.id)).toEqual(['b1']);
    expect(filterBookingsByStaff(bookings, 'st-nala').map((b) => b.id)).toEqual(['b2']);
  });

  it('shows a booking without a person only under "Alle", never under a person', () => {
    expect(filterBookingsByStaff(bookings, 'st-amaka').map((b) => b.id)).not.toContain('b3');
    expect(filterBookingsByStaff(bookings, 'st-nala').map((b) => b.id)).not.toContain('b3');
    expect(filterBookingsByStaff(bookings, null).map((b) => b.id)).toContain('b3');
  });

  it('returns nothing for an id that matches no booking', () => {
    expect(filterBookingsByStaff(bookings, 'st-unknown')).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Person line on a booking row (screen 9)
// ─────────────────────────────────────────────────────────────────────────────
describe('T28 bookingPersonLine', () => {
  it('shows the person name in team mode', () => {
    expect(bookingPersonLine({ teamMode: true, staff: { displayName: 'Amaka' } })).toEqual({
      kind: 'name',
      name: 'Amaka',
    });
  });

  it('shows "Teammitglied offen" for a team booking without a person', () => {
    expect(bookingPersonLine({ teamMode: true, staff: null })).toEqual({ kind: 'open' });
  });

  it('treats a person with a null name as "offen" in team mode', () => {
    expect(bookingPersonLine({ teamMode: true, staff: { displayName: null } })).toEqual({
      kind: 'open',
    });
  });

  it('shows nothing for a classic booking without a person', () => {
    expect(bookingPersonLine({ teamMode: false, staff: null })).toEqual({ kind: 'none' });
  });

  it('shows nothing for a classic booking even if a person is set (team UI is off)', () => {
    expect(bookingPersonLine({ teamMode: false, staff: { displayName: 'Amaka' } })).toEqual({
      kind: 'none',
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Eligible people for a booking (screens 10 + 12)
// ─────────────────────────────────────────────────────────────────────────────
describe('T28 eligibleStaffForBooking', () => {
  const staff: StaffLike[] = [
    { id: 'st-amaka', isBookable: true, services: [{ id: 's-braids' }, { id: 's-cut' }] },
    { id: 'st-nala', isBookable: true, services: [{ id: 's-cut' }] },
    { id: 'st-fatou', isBookable: false, services: [{ id: 's-braids' }, { id: 's-cut' }] },
    { id: 'st-kofi', isBookable: true, services: [{ id: 's-braids' }] },
  ];

  it('keeps only bookable members who offer every booked service', () => {
    const booking: BookingLike = { id: 'b1', services: [{ id: 's-braids' }, { id: 's-cut' }] };
    expect(eligibleStaffForBooking(booking, staff).map((s) => s.id)).toEqual(['st-amaka']);
  });

  it('keeps every bookable member when the booking needs only one service', () => {
    const booking: BookingLike = { id: 'b1', services: [{ id: 's-cut' }] };
    expect(eligibleStaffForBooking(booking, staff).map((s) => s.id)).toEqual(['st-amaka', 'st-nala']);
  });

  it('offers every bookable member when the booking carries no service ids', () => {
    const booking: BookingLike = { id: 'b1', services: [] };
    expect(eligibleStaffForBooking(booking, staff).map((s) => s.id)).toEqual([
      'st-amaka',
      'st-nala',
      'st-kofi',
    ]);
  });

  it('returns nothing when nobody offers the booked services', () => {
    const booking: BookingLike = { id: 'b1', services: [{ id: 's-braids' }, { id: 's-nails' }] };
    expect(eligibleStaffForBooking(booking, staff)).toEqual([]);
  });

  it('keeps the input order', () => {
    const booking: BookingLike = { id: 'b1', services: [{ id: 's-braids' }] };
    expect(eligibleStaffForBooking(booking, staff).map((s) => s.id)).toEqual(['st-amaka', 'st-kofi']);
  });
});

describe('T28 staffMissingBookedServices', () => {
  const staff: StaffLike[] = [
    { id: 'st-amaka', isBookable: true, services: [{ id: 's-braids' }, { id: 's-cut' }] },
    { id: 'st-nala', isBookable: true, services: [{ id: 's-cut' }] },
    { id: 'st-fatou', isBookable: false, services: [{ id: 's-braids' }, { id: 's-cut' }] },
    { id: 'st-kofi', isBookable: true, services: [{ id: 's-braids' }] },
  ];

  it('lists members who do not offer every booked service', () => {
    const booking: BookingLike = { id: 'b1', services: [{ id: 's-braids' }, { id: 's-cut' }] };
    expect(staffMissingBookedServices(booking, staff).map((s) => s.id)).toEqual(['st-nala', 'st-kofi']);
  });

  it('leaves out a not-bookable member who does offer the services', () => {
    const booking: BookingLike = { id: 'b1', services: [{ id: 's-braids' }] };
    expect(staffMissingBookedServices(booking, staff).map((s) => s.id)).toEqual(['st-nala']);
  });

  it('lists every member when the booking needs a service nobody offers', () => {
    const booking: BookingLike = { id: 'b1', services: [{ id: 's-nails' }] };
    expect(staffMissingBookedServices(booking, staff).map((s) => s.id)).toEqual([
      'st-amaka',
      'st-nala',
      'st-fatou',
      'st-kofi',
    ]);
  });

  it('is empty when the booking carries no service ids', () => {
    const booking: BookingLike = { id: 'b1', services: [] };
    expect(staffMissingBookedServices(booking, staff)).toEqual([]);
  });

  it('keeps the input order', () => {
    const booking: BookingLike = { id: 'b1', services: [{ id: 's-cut' }, { id: 's-braids' }] };
    expect(staffMissingBookedServices(booking, staff).map((s) => s.id)).toEqual(['st-nala', 'st-kofi']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Preselection + "Wunsch" mark (screens 10 + 12)
// ─────────────────────────────────────────────────────────────────────────────
describe('T28 preselectStaffId', () => {
  it('prefers the current assignment', () => {
    const booking: BookingLike = { id: 'b1', staff: { id: 'st-amaka' }, requestedStaffId: 'st-nala' };
    expect(preselectStaffId(booking, ['st-amaka', 'st-nala'])).toBe('st-amaka');
  });

  it('ignores a current assignment that is not eligible', () => {
    const booking: BookingLike = { id: 'b1', staff: { id: 'st-fatou' }, requestedStaffId: null };
    expect(preselectStaffId(booking, ['st-amaka'])).toBeNull();
  });

  it('falls back to the eligible request when the current assignment is not eligible', () => {
    const booking: BookingLike = { id: 'b1', staff: { id: 'st-fatou' }, requestedStaffId: 'st-nala' };
    expect(preselectStaffId(booking, ['st-nala'])).toBe('st-nala');
  });

  it('falls back to the requested person when there is no assignment', () => {
    const booking: BookingLike = { id: 'b1', staff: null, requestedStaffId: 'st-nala' };
    expect(preselectStaffId(booking, ['st-amaka', 'st-nala'])).toBe('st-nala');
  });

  it('ignores a requested person who is not eligible', () => {
    const booking: BookingLike = { id: 'b1', staff: null, requestedStaffId: 'st-nala' };
    expect(preselectStaffId(booking, ['st-amaka'])).toBeNull();
  });

  it('returns null when there is neither an assignment nor a request', () => {
    const booking: BookingLike = { id: 'b1', staff: null, requestedStaffId: null };
    expect(preselectStaffId(booking, ['st-amaka'])).toBeNull();
  });
});

describe('T28 isRequestedWish', () => {
  it('marks the requested person', () => {
    const booking: BookingLike = { id: 'b1', requestedStaffId: 'st-nala' };
    expect(isRequestedWish(booking, 'st-nala')).toBe(true);
  });

  it('does not mark a different person', () => {
    const booking: BookingLike = { id: 'b1', requestedStaffId: 'st-nala' };
    expect(isRequestedWish(booking, 'st-amaka')).toBe(false);
  });

  it('does not mark anyone when the client gave no preference', () => {
    const booking: BookingLike = { id: 'b1', requestedStaffId: null };
    expect(isRequestedWish(booking, 'st-amaka')).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4b. Appointment-detail person row label (screen 11)
// ─────────────────────────────────────────────────────────────────────────────
describe('T28 personRowLabelKey', () => {
  it('uses the "chosen by" label when the client asked for the assigned person', () => {
    const booking: BookingLike = { id: 'b1', staff: { id: 'st-amaka' }, requestedStaffId: 'st-amaka' };
    expect(personRowLabelKey(booking)).toBe('ownerBookPersonChosenBy');
  });

  it('uses the neutral label for an automatic assignment (no request)', () => {
    const booking: BookingLike = { id: 'b1', staff: { id: 'st-amaka' }, requestedStaffId: null };
    expect(personRowLabelKey(booking)).toBe('ownerBookPersonLabel');
  });

  it('uses the neutral label when the request points at a different person', () => {
    const booking: BookingLike = { id: 'b1', staff: { id: 'st-amaka' }, requestedStaffId: 'st-nala' };
    expect(personRowLabelKey(booking)).toBe('ownerBookPersonLabel');
  });

  it('uses the neutral label when no person is assigned yet', () => {
    const booking: BookingLike = { id: 'b1', staff: null, requestedStaffId: 'st-nala' };
    expect(personRowLabelKey(booking)).toBe('ownerBookPersonLabel');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. "Open today" filter (screen 13)
// ─────────────────────────────────────────────────────────────────────────────
describe('T28 bookingDurationMinutes', () => {
  it('uses totalMinutes when present', () => {
    expect(bookingDurationMinutes({ id: 'b1', totalMinutes: 90 })).toBe(90);
  });

  it('sums the booked service durations otherwise', () => {
    expect(
      bookingDurationMinutes({
        id: 'b1',
        services: [{ durationMin: 30 }, { durationMin: 45 }],
      }),
    ).toBe(75);
  });

  it('floors an empty service list at 30 minutes (matches the backend)', () => {
    expect(bookingDurationMinutes({ id: 'b1', services: [] })).toBe(30);
  });

  it('floors a short 15-minute service at 30 minutes', () => {
    expect(bookingDurationMinutes({ id: 'b1', services: [{ durationMin: 15 }] })).toBe(30);
  });
});

describe('T28 bookingEndMinutes', () => {
  it('adds the duration to the start time', () => {
    expect(bookingEndMinutes({ id: 'b1', scheduledTime: '14:00', totalMinutes: 60 })).toBe(900);
  });

  it('accepts a serialized "HH:MM:SS" start time', () => {
    expect(bookingEndMinutes({ id: 'b1', scheduledTime: '09:00:00', totalMinutes: 30 })).toBe(570);
  });

  it('sums service durations when totalMinutes is absent', () => {
    expect(
      bookingEndMinutes({
        id: 'b1',
        scheduledTime: '09:00',
        services: [{ durationMin: 30 }, { durationMin: 45 }],
      }),
    ).toBe(615);
  });
});

describe('T28 openTodayBookings', () => {
  const opts = { today: '2026-12-17', now: '15:00' };

  const bookings: BookingLike[] = [
    { id: 'open-1', status: 'CONFIRMED', scheduledDate: '2026-12-17', scheduledTime: '14:00', totalMinutes: 60 },
    { id: 'open-2', status: 'IN_PROGRESS', scheduledDate: '2026-12-17', scheduledTime: '13:00', totalMinutes: 30 },
    { id: 'future-end', status: 'CONFIRMED', scheduledDate: '2026-12-17', scheduledTime: '16:00', totalMinutes: 60 },
    { id: 'pending', status: 'PENDING', scheduledDate: '2026-12-17', scheduledTime: '12:00', totalMinutes: 60 },
    { id: 'completed', status: 'COMPLETED', scheduledDate: '2026-12-17', scheduledTime: '11:00', totalMinutes: 60 },
    { id: 'tomorrow', status: 'CONFIRMED', scheduledDate: '2026-12-18', scheduledTime: '10:00', totalMinutes: 60 },
  ];

  it('keeps today’s confirmed / in-progress bookings whose end time has passed', () => {
    expect(openTodayBookings(bookings, opts).map((b) => b.id)).toEqual(['open-1', 'open-2']);
  });

  it('counts the open bookings for the banner', () => {
    expect(openTodayCount(bookings, opts)).toBe(2);
  });

  it('is 0 when nothing is open (banner hidden)', () => {
    expect(openTodayCount([{ id: 'completed', status: 'COMPLETED', scheduledDate: '2026-12-17', scheduledTime: '11:00' }], opts)).toBe(0);
  });
});

describe('T28 rowsNeedingStart', () => {
  it('returns only the still-confirmed rows', () => {
    const rows: BookingLike[] = [
      { id: 'a', status: 'CONFIRMED' },
      { id: 'b', status: 'IN_PROGRESS' },
      { id: 'c', status: 'CONFIRMED' },
    ];
    expect(rowsNeedingStart(rows).map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('needs no start for an in-progress row', () => {
    expect(rowsNeedingStart([{ id: 'a', status: 'IN_PROGRESS' }])).toEqual([]);
  });

  it('needs no start for a completed row', () => {
    expect(rowsNeedingStart([{ id: 'a', status: 'COMPLETED' }])).toEqual([]);
  });

  it('keeps the input order', () => {
    const rows: BookingLike[] = [
      { id: 'a', status: 'IN_PROGRESS' },
      { id: 'b', status: 'CONFIRMED' },
      { id: 'c', status: 'CONFIRMED' },
    ];
    expect(rowsNeedingStart(rows).map((r) => r.id)).toEqual(['b', 'c']);
  });

  it('is empty for an empty list', () => {
    expect(rowsNeedingStart([])).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Bulk-complete result → per-row state (screen 13)
// ─────────────────────────────────────────────────────────────────────────────
describe('T28 bulkCompleteOutcome', () => {
  it('maps a completed entry', () => {
    expect(bulkCompleteOutcome({ bookingId: 'a', result: 'completed' })).toBe('completed');
  });

  it('maps the three error codes', () => {
    expect(bulkCompleteOutcome({ bookingId: 'a', error: 'NOT_FOUND' })).toBe('notFound');
    expect(bulkCompleteOutcome({ bookingId: 'a', error: 'INVALID_STATUS' })).toBe('invalidStatus');
    expect(bulkCompleteOutcome({ bookingId: 'a', error: 'ERROR' })).toBe('error');
  });
});

describe('T28 mapBulkCompleteResults', () => {
  it('maps each booking id to its row state', () => {
    const state = mapBulkCompleteResults({
      results: [
        { bookingId: 'a', result: 'completed' },
        { bookingId: 'b', error: 'NOT_FOUND' },
        { bookingId: 'c', error: 'INVALID_STATUS' },
        { bookingId: 'd', error: 'ERROR' },
      ],
    });
    expect(state).toEqual({
      a: 'completed',
      b: 'notFound',
      c: 'invalidStatus',
      d: 'error',
    });
  });

  it('returns an empty map for an empty result', () => {
    expect(mapBulkCompleteResults({ results: [] })).toEqual({});
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6b. Berlin "today"/"now" (screens 13 + Home banner) — matches the backend
// ─────────────────────────────────────────────────────────────────────────────
describe('T28 berlinNow', () => {
  it('formats a winter instant in Europe/Berlin (UTC+1)', () => {
    // 13:00 UTC on 17 Dec = 14:00 in Berlin.
    expect(berlinNow(new Date('2026-12-17T13:00:00Z'))).toEqual({
      today: '2026-12-17',
      now: '14:00',
    });
  });

  it('formats a summer instant in Europe/Berlin (UTC+2)', () => {
    // 22:30 UTC on 1 Jul = 00:30 on 2 Jul in Berlin (day rolls over).
    expect(berlinNow(new Date('2026-07-01T22:30:00Z'))).toEqual({
      today: '2026-07-02',
      now: '00:30',
    });
  });

  it('uses the Berlin day even when the host clock is a different day', () => {
    // 23:30 UTC on 31 Dec = 00:30 on 1 Jan in Berlin.
    expect(berlinNow(new Date('2026-12-31T23:30:00Z')).today).toBe('2027-01-01');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6c. Pagination + bulk-complete chunking (screens 13 + Home banner)
// ─────────────────────────────────────────────────────────────────────────────
describe('T28 chunkBookingIds', () => {
  it('keeps every id in a single chunk when there are at most 50', () => {
    const ids = Array.from({ length: 50 }, (_, i) => `b${i}`);
    expect(chunkBookingIds(ids)).toEqual([ids]);
  });

  it('splits ids into backend-sized chunks of at most 50', () => {
    const ids = Array.from({ length: 120 }, (_, i) => `b${i}`);
    const chunks = chunkBookingIds(ids);
    expect(chunks.map((c) => c.length)).toEqual([50, 50, 20]);
    expect(chunks.flat()).toEqual(ids);
  });

  it('returns no chunk for an empty list', () => {
    expect(chunkBookingIds([])).toEqual([]);
  });
});

describe('T28 hasMoreBookings', () => {
  it('is true while pages remain', () => {
    expect(hasMoreBookings({ page: 1, limit: 50, total: 120 })).toBe(true);
    expect(hasMoreBookings({ page: 2, limit: 50, total: 120 })).toBe(true);
  });

  it('is false on the last page', () => {
    expect(hasMoreBookings({ page: 3, limit: 50, total: 120 })).toBe(false);
    expect(hasMoreBookings({ page: 1, limit: 50, total: 50 })).toBe(false);
  });

  it('is false when there is nothing to load', () => {
    expect(hasMoreBookings({ page: 1, limit: 50, total: 0 })).toBe(false);
  });
});

describe('T28 readBookingsPage', () => {
  it('reads rows and total from the flat paginated body', () => {
    const res = { data: [{ id: 'a' }, { id: 'b' }], total: 120, page: 1, limit: 50 };
    expect(readBookingsPage<{ id: string }>(res)).toEqual({
      rows: [{ id: 'a' }, { id: 'b' }],
      total: 120,
    });
  });

  it('reads rows and total from the wrapped body', () => {
    const res = { data: { data: [{ id: 'a' }], total: 51, page: 1, limit: 50 } };
    expect(readBookingsPage<{ id: string }>(res)).toEqual({ rows: [{ id: 'a' }], total: 51 });
  });

  it('reads a bare array body without a total', () => {
    expect(readBookingsPage<{ id: string }>([{ id: 'a' }])).toEqual({
      rows: [{ id: 'a' }],
      total: null,
    });
  });

  it('returns an empty page for an unexpected body', () => {
    expect(readBookingsPage(null)).toEqual({ rows: [], total: null });
  });

  it('uses the backend max page size', () => {
    expect(BOOKINGS_PAGE_LIMIT).toBe(50);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. teamOwnerBookings translation copy is wired, complete and non-overlapping
// ─────────────────────────────────────────────────────────────────────────────
describe('T28 teamOwnerBookings translations', () => {
  const requiredKeys = [
    'ownerBookFilterAll',
    'ownerBookPersonWith',
    'ownerBookPersonOpen',
    'ownerBookPersonLabel',
    'ownerBookNoPreference',
    'ownerBookWishBadge',
    'ownerBookChangePerson',
    'ownerBookEmailOwner',
    'ownerBookEmailOther',
    'ownerBookClientSeesName',
    'ownerBookPersonChosenBy',
    'ownerBookSheetTitle',
    'ownerBookSheetHint',
    'ownerBookSheetClientWish',
    'ownerBookCurrentNote',
    'ownerBookFreeNote',
    'ownerBookApply',
    'ownerBookFooterChoose',
    'ownerBookFooterExcluded',
    'ownerBookNotifyClient',
    'ownerBookNotifyPrevious',
    'ownerBookNotifySelfNone',
    'ownerBookOpenTitle',
    'ownerBookOpenBanner',
    'ownerBookOpenSubtitle',
    'ownerBookComplete',
    'ownerBookNoShow',
    'ownerBookDone',
    'ownerBookMarkedNoShow',
    'ownerBookConfirmTitle',
    'ownerBookConfirmBody',
    'ownerBookConfirmYes',
    'ownerBookCompleteAll',
    'ownerBookClose',
  ] as const;

  it('defines every M2 key with a German and an English string', () => {
    for (const key of requiredKeys) {
      const entry = TEAM_OWNER_BOOKINGS_TRANSLATIONS[key as keyof typeof TEAM_OWNER_BOOKINGS_TRANSLATIONS];
      expect(entry).toBeDefined();
      expect(entry.de.length).toBeGreaterThan(0);
      expect(entry.en.length).toBeGreaterThan(0);
    }
  });

  it('carries the exact design copy for the key strings', () => {
    expect(TEAM_OWNER_BOOKINGS_TRANSLATIONS.ownerBookFilterAll.de).toBe('Alle');
    expect(TEAM_OWNER_BOOKINGS_TRANSLATIONS.ownerBookPersonWith.de).toBe('mit {name}');
    expect(TEAM_OWNER_BOOKINGS_TRANSLATIONS.ownerBookPersonOpen.de).toBe('Teammitglied offen');
    expect(TEAM_OWNER_BOOKINGS_TRANSLATIONS.ownerBookWishBadge.de).toBe('Wunsch der Kund:in');
    expect(TEAM_OWNER_BOOKINGS_TRANSLATIONS.ownerBookSheetTitle.de).toBe('Teammitglied ändern');
    expect(TEAM_OWNER_BOOKINGS_TRANSLATIONS.ownerBookApply.de).toBe('Übernehmen');
    expect(TEAM_OWNER_BOOKINGS_TRANSLATIONS.ownerBookComplete.de).toBe('Abschließen');
    expect(TEAM_OWNER_BOOKINGS_TRANSLATIONS.ownerBookNoShow.de).toBe('Nicht erschienen');
    expect(TEAM_OWNER_BOOKINGS_TRANSLATIONS.ownerBookOpenTitle.de).toBe('Noch offen von heute');
    expect(TEAM_OWNER_BOOKINGS_TRANSLATIONS.ownerBookConfirmYes.de).toBe('Ja, abschließen');
  });

  it('does not overlap with the base dictionary or the other team dictionaries', () => {
    const keys = Object.keys(TEAM_OWNER_BOOKINGS_TRANSLATIONS);
    const base = Object.keys(BASE_TRANSLATIONS);
    const owner = Object.keys(TEAM_OWNER_TRANSLATIONS);
    const client = Object.keys(TEAM_CLIENT_TRANSLATIONS);
    const intersect = (a: string[], b: string[]) => a.filter((k) => b.includes(k));
    expect(intersect(keys, base)).toEqual([]);
    expect(intersect(keys, owner)).toEqual([]);
    expect(intersect(keys, client)).toEqual([]);
  });
});
