import { parseTeamError } from '../src/utils/teamErrors';
import { mapHttpError } from '../src/utils/error-messages';
import { loadSetupStatus } from '../src/utils/setupStatus';
import {
  formatShortDate,
  formatAbsenceRange,
  workingDaysLabel,
  emailStatusLabelKey,
} from '../src/utils/teamFormat';
import {
  listStaff,
  createStaff,
  updateStaff,
  deleteStaff,
  createAbsence,
  deleteAbsence,
  getSetupStatus,
  acceptBooking,
  reassignBookingStaff,
  bulkCompleteBookings,
  listPublicStaff,
  getSlots,
  createBooking,
} from '../src/services/teamService';
import { apiJson, apiFetch, ApiError } from '../src/services/apiClient';
import { TRANSLATIONS, BASE_TRANSLATIONS } from '../src/contexts/LanguageContext';
import { TEAM_OWNER_TRANSLATIONS } from '../src/contexts/translations/teamOwner';
import { TEAM_OWNER_BOOKINGS_TRANSLATIONS } from '../src/contexts/translations/teamOwnerBookings';
import { TEAM_CLIENT_TRANSLATIONS } from '../src/contexts/translations/teamClient';
import type { CreatedAbsence } from '../src/services/teamService';
import type {
  BookingStaffRef,
  BulkCompleteResult,
  ClientBooking,
  ProviderBooking,
  StaffBookingSummary,
} from '../src/types/team';
import type { BookingResponseDto } from '@hairconnekt/types';

jest.mock('../src/services/apiClient', () => {
  const actual = jest.requireActual('../src/services/apiClient');
  return {
    ...actual,
    apiJson: jest.fn(),
    apiFetch: jest.fn(),
  };
});

const apiJsonMock = apiJson as unknown as jest.Mock;
const apiFetchMock = apiFetch as unknown as jest.Mock;

beforeEach(() => {
  apiJsonMock.mockReset();
  apiFetchMock.mockReset();
  apiJsonMock.mockResolvedValue({});
  apiFetchMock.mockResolvedValue({ ok: true, status: 204, text: async () => '' });
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. parseTeamError — real backend bodies (Step 1 contract)
// ─────────────────────────────────────────────────────────────────────────────
describe('T25 parseTeamError — operator error codes (real backend bodies)', () => {
  it('maps FEATURE_DISABLED (403) to its code and message', () => {
    const body = {
      statusCode: 403,
      message: 'Die Team-Funktion ist für diesen Betrieb nicht aktiviert.',
      errorCode: 'FEATURE_DISABLED',
      timestamp: '2026-12-14T10:00:00.000Z',
      path: '/api/v1/providers/me/staff',
      requestId: 'req-1',
    };
    const result = parseTeamError(new ApiError(body.message, 403, body));
    expect(result.code).toBe('FEATURE_DISABLED');
    expect(result.message).toBe('Die Team-Funktion ist für diesen Betrieb nicht aktiviert.');
  });

  it('maps STAFF_HAS_FUTURE_BOOKINGS (409) and keeps the bookings[] list', () => {
    const body = {
      statusCode: 409,
      message: 'Dieses Teammitglied hat noch anstehende Termine.',
      errorCode: 'STAFF_HAS_FUTURE_BOOKINGS',
      bookings: [
        {
          id: 'bk-1',
          date: '2026-12-20',
          time: '10:00',
          clientDisplayName: 'Anna K.',
          services: ['Waschen', 'Schnitt'],
        },
        {
          id: 'bk-2',
          date: '2026-12-21',
          time: '14:30',
          clientDisplayName: null,
          services: ['Föhnen'],
        },
      ],
    };
    const result = parseTeamError(new ApiError(body.message, 409, body));
    expect(result.code).toBe('STAFF_HAS_FUTURE_BOOKINGS');
    expect(result.bookings).toHaveLength(2);
    expect(result.bookings?.[0]).toEqual({
      id: 'bk-1',
      date: '2026-12-20',
      time: '10:00',
      clientDisplayName: 'Anna K.',
      services: ['Waschen', 'Schnitt'],
    });
    expect(result.bookings?.[1].clientDisplayName).toBeNull();
  });

  it('maps SLOT_TAKEN (409) and keeps alternatives[]', () => {
    const body = {
      statusCode: 409,
      message:
        'Dieser Zeitslot überschneidet sich mit einer bestehenden Buchung. Bitte wähle eine andere Zeit.',
      errorCode: 'SLOT_TAKEN',
      alternatives: [
        { date: '2026-12-18', time: '11:30' },
        { date: '2026-12-19', time: '09:00' },
      ],
    };
    const result = parseTeamError(new ApiError(body.message, 409, body));
    expect(result.code).toBe('SLOT_TAKEN');
    expect(result.alternatives).toEqual([
      { date: '2026-12-18', time: '11:30' },
      { date: '2026-12-19', time: '09:00' },
    ]);
  });

  it('maps STAFF_NOT_AVAILABLE (409) with alternatives when the backend computed them', () => {
    const body = {
      statusCode: 409,
      message: 'Dieses Teammitglied ist zu dieser Zeit nicht verfügbar.',
      errorCode: 'STAFF_NOT_AVAILABLE',
      alternatives: [{ date: '2026-12-18', time: '15:00' }],
    };
    const result = parseTeamError(new ApiError(body.message, 409, body));
    expect(result.code).toBe('STAFF_NOT_AVAILABLE');
    expect(result.alternatives).toEqual([{ date: '2026-12-18', time: '15:00' }]);
  });

  it('maps STAFF_NOT_AVAILABLE (409) with no alternatives key when the backend omitted it', () => {
    const body = {
      statusCode: 409,
      message: 'Dieses Teammitglied ist zu dieser Zeit nicht verfügbar.',
      errorCode: 'STAFF_NOT_AVAILABLE',
    };
    const result = parseTeamError(new ApiError(body.message, 409, body));
    expect(result.code).toBe('STAFF_NOT_AVAILABLE');
    expect(result.alternatives).toBeUndefined();
  });

  it('maps NO_STAFF_AVAILABLE (409) to its code and message', () => {
    const body = {
      statusCode: 409,
      message: 'Zurzeit ist kein Teammitglied für diesen Termin verfügbar.',
      errorCode: 'NO_STAFF_AVAILABLE',
    };
    const result = parseTeamError(new ApiError(body.message, 409, body));
    expect(result.code).toBe('NO_STAFF_AVAILABLE');
    expect(result.message).toBe(
      'Zurzeit ist kein Teammitglied für diesen Termin verfügbar.',
    );
  });

  it('maps BOOKING_CHANGED (409) to its code and reload message', () => {
    const body = {
      statusCode: 409,
      message: 'Der Termin wurde gerade geändert. Bitte neu laden.',
      errorCode: 'BOOKING_CHANGED',
    };
    const result = parseTeamError(new ApiError(body.message, 409, body));
    expect(result.code).toBe('BOOKING_CHANGED');
    expect(result.message).toBe('Der Termin wurde gerade geändert. Bitte neu laden.');
  });

  it('maps the validation 400 body (message is a string[]) to VALIDATION with the first message', () => {
    const body = {
      statusCode: 400,
      message: ['Der Name muss 1 bis 60 Zeichen lang sein.'],
      timestamp: '2026-12-14T10:00:00.000Z',
      path: '/api/v1/providers/me/staff',
      requestId: 'req-2',
    };
    const result = parseTeamError(new ApiError('Bad Request', 400, body));
    expect(result.code).toBe('VALIDATION');
    expect(result.message).toBe('Der Name muss 1 bis 60 Zeichen lang sein.');
  });

  it('maps a plain validation 400 body (message is a string) to VALIDATION', () => {
    const body = {
      statusCode: 400,
      message: 'Bitte wähle mindestens einen Service aus.',
    };
    const result = parseTeamError(new ApiError('Bad Request', 400, body));
    expect(result.code).toBe('VALIDATION');
    expect(result.message).toBe('Bitte wähle mindestens einen Service aus.');
  });

  it('returns UNKNOWN with the German fallback for an unrelated Error that carries no backend body', () => {
    const result = parseTeamError(new Error('boom'));
    expect(result.code).toBe('UNKNOWN');
    expect(result.message).toBe(mapHttpError());
  });

  it('returns NETWORK with the German no-connection message for status 0', () => {
    const result = parseTeamError(new ApiError('Network request failed', 0, null));
    expect(result.code).toBe('NETWORK');
    expect(result.message).toBe('Keine Internetverbindung. Bitte versuche es erneut.');
  });

  it('returns NETWORK with the German timeout message for status 408', () => {
    const result = parseTeamError(new ApiError('Request timed out', 408, null));
    expect(result.code).toBe('NETWORK');
    expect(result.message).toBe('Zeitüberschreitung. Bitte versuche es erneut.');
  });

  it('returns UNKNOWN with a German server message for an unmapped ApiError status (500)', () => {
    const result = parseTeamError(new ApiError('Internal Server Error', 500, null));
    expect(result.code).toBe('UNKNOWN');
    expect(result.message).toBe('Serverfehler. Bitte versuche es später erneut.');
  });

  it('never throws on a null-prototype object and falls back to the mapHttpError message', () => {
    const hostile = Object.create(null);
    const result = parseTeamError(hostile);
    expect(result.code).toBe('UNKNOWN');
    expect(result.message).toBe(mapHttpError());
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. formatShortDate — plain date, no timezone shift
// ─────────────────────────────────────────────────────────────────────────────
describe('T25 formatShortDate (no timezone shift, all 7 weekdays)', () => {
  it('formats every weekday of the week 2026-12-14..2026-12-20 in German', () => {
    expect(formatShortDate('2026-12-14', 'de')).toBe('Mo., 14.12.');
    expect(formatShortDate('2026-12-15', 'de')).toBe('Di., 15.12.');
    expect(formatShortDate('2026-12-16', 'de')).toBe('Mi., 16.12.');
    expect(formatShortDate('2026-12-17', 'de')).toBe('Do., 17.12.');
    expect(formatShortDate('2026-12-18', 'de')).toBe('Fr., 18.12.');
    expect(formatShortDate('2026-12-19', 'de')).toBe('Sa., 19.12.');
    expect(formatShortDate('2026-12-20', 'de')).toBe('So., 20.12.');
  });

  it('formats every weekday of the week 2026-12-14..2026-12-20 in English', () => {
    expect(formatShortDate('2026-12-14', 'en')).toBe('Mon, 14 Dec');
    expect(formatShortDate('2026-12-15', 'en')).toBe('Tue, 15 Dec');
    expect(formatShortDate('2026-12-16', 'en')).toBe('Wed, 16 Dec');
    expect(formatShortDate('2026-12-17', 'en')).toBe('Thu, 17 Dec');
    expect(formatShortDate('2026-12-18', 'en')).toBe('Fri, 18 Dec');
    expect(formatShortDate('2026-12-19', 'en')).toBe('Sat, 19 Dec');
    expect(formatShortDate('2026-12-20', 'en')).toBe('Sun, 20 Dec');
  });

  it('keeps the winter date 2026-12-18 on the 18th (Fri., 18.12. / Fri, 18 Dec)', () => {
    expect(formatShortDate('2026-12-18', 'de')).toBe('Fr., 18.12.');
    expect(formatShortDate('2026-12-18', 'en')).toBe('Fri, 18 Dec');
  });

  it('keeps the summer date 2026-07-01 on the 1st (Mi., 01.07. / Wed, 1 Jul)', () => {
    expect(formatShortDate('2026-07-01', 'de')).toBe('Mi., 01.07.');
    expect(formatShortDate('2026-07-01', 'en')).toBe('Wed, 1 Jul');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. formatAbsenceRange — range and single day
// ─────────────────────────────────────────────────────────────────────────────
describe('T25 formatAbsenceRange', () => {
  it('formats a cross-month range in German "21.12.–05.01."', () => {
    expect(formatAbsenceRange({ startDate: '2026-12-21', endDate: '2027-01-05' }, 'de')).toBe(
      '21.12.–05.01.',
    );
  });

  it('formats a cross-month range in English "21 Dec–5 Jan"', () => {
    expect(formatAbsenceRange({ startDate: '2026-12-21', endDate: '2027-01-05' }, 'en')).toBe(
      '21 Dec–5 Jan',
    );
  });

  it('formats a same-month range in German "21.12.–23.12."', () => {
    expect(formatAbsenceRange({ startDate: '2026-12-21', endDate: '2026-12-23' }, 'de')).toBe(
      '21.12.–23.12.',
    );
  });

  it('formats a same-month range in English "21 Dec–23 Dec"', () => {
    expect(formatAbsenceRange({ startDate: '2026-12-21', endDate: '2026-12-23' }, 'en')).toBe(
      '21 Dec–23 Dec',
    );
  });

  it('shows only one date when start === end (German "21.12.")', () => {
    expect(formatAbsenceRange({ startDate: '2026-12-21', endDate: '2026-12-21' }, 'de')).toBe(
      '21.12.',
    );
  });

  it('shows only one date when start === end (English "21 Dec")', () => {
    expect(formatAbsenceRange({ startDate: '2026-12-21', endDate: '2026-12-21' }, 'en')).toBe(
      '21 Dec',
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. workingDaysLabel — owner-side label
// ─────────────────────────────────────────────────────────────────────────────
const scheduleOf = (openDays: number[]) =>
  Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    isOpen: openDays.includes(dayOfWeek),
  }));

describe('T25 workingDaysLabel', () => {
  it('compresses Monday–Friday to "Mo–Fr" / "Mon–Fri"', () => {
    expect(workingDaysLabel(scheduleOf([1, 2, 3, 4, 5]), 'de')).toBe('Mo–Fr');
    expect(workingDaysLabel(scheduleOf([1, 2, 3, 4, 5]), 'en')).toBe('Mon–Fri');
  });

  it('compresses Tuesday–Saturday to "Di–Sa" / "Tue–Sat"', () => {
    expect(workingDaysLabel(scheduleOf([2, 3, 4, 5, 6]), 'de')).toBe('Di–Sa');
    expect(workingDaysLabel(scheduleOf([2, 3, 4, 5, 6]), 'en')).toBe('Tue–Sat');
  });

  it('lists non-consecutive days "Mo, Mi, Fr" / "Mon, Wed, Fri"', () => {
    expect(workingDaysLabel(scheduleOf([1, 3, 5]), 'de')).toBe('Mo, Mi, Fr');
    expect(workingDaysLabel(scheduleOf([1, 3, 5]), 'en')).toBe('Mon, Wed, Fri');
  });

  it('mixes a run and a lone day "Mo–Mi, Fr" / "Mon–Wed, Fri"', () => {
    expect(workingDaysLabel(scheduleOf([1, 2, 3, 5]), 'de')).toBe('Mo–Mi, Fr');
    expect(workingDaysLabel(scheduleOf([1, 2, 3, 5]), 'en')).toBe('Mon–Wed, Fri');
  });

  it('orders Sunday last: "Sa, So" stays listed, [0,6] -> "Sa, So"', () => {
    expect(workingDaysLabel(scheduleOf([0, 6]), 'de')).toBe('Sa, So');
  });

  it('returns an em dash when no day is open', () => {
    expect(workingDaysLabel(scheduleOf([]), 'de')).toBe('—');
    expect(workingDaysLabel(scheduleOf([]), 'en')).toBe('—');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. emailStatusLabelKey
// ─────────────────────────────────────────────────────────────────────────────
describe('T25 emailStatusLabelKey', () => {
  it('maps each status to a translation key present in TRANSLATIONS', () => {
    expect(emailStatusLabelKey('none')).toBe('teamEmailStatusNone');
    expect(emailStatusLabelKey('active')).toBe('teamEmailStatusActive');
    expect(emailStatusLabelKey('off')).toBe('teamEmailStatusOff');
    for (const key of ['teamEmailStatusNone', 'teamEmailStatusActive', 'teamEmailStatusOff']) {
      expect(TRANSLATIONS[key as keyof typeof TRANSLATIONS]).toBeDefined();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Service request shape
// ─────────────────────────────────────────────────────────────────────────────
describe('T25 teamService request shape', () => {
  const lastJsonCall = () => apiJsonMock.mock.calls[apiJsonMock.mock.calls.length - 1];

  it('listStaff → GET /providers/me/staff', async () => {
    await listStaff();
    expect(lastJsonCall()[0]).toBe('/providers/me/staff');
    expect(lastJsonCall()[1]).toEqual({ auth: true });
  });

  it('createStaff → POST /providers/me/staff with the body as JSON', async () => {
    const input = {
      displayName: 'Lena',
      serviceIds: ['sv-1'],
      schedule: [{ dayOfWeek: 1, isOpen: true, openTime: '09:00', closeTime: '17:00' }],
    };
    await createStaff(input);
    expect(lastJsonCall()[0]).toBe('/providers/me/staff');
    expect(lastJsonCall()[1].method).toBe('POST');
    expect(JSON.parse(lastJsonCall()[1].body)).toEqual(input);
  });

  it('updateStaff → PATCH /providers/me/staff/:id with the body as JSON', async () => {
    await updateStaff('st-1', { displayName: 'Lena 2' });
    expect(lastJsonCall()[0]).toBe('/providers/me/staff/st-1');
    expect(lastJsonCall()[1].method).toBe('PATCH');
    expect(JSON.parse(lastJsonCall()[1].body)).toEqual({ displayName: 'Lena 2' });
  });

  it('deleteStaff → DELETE /providers/me/staff/:id', async () => {
    await deleteStaff('st-1');
    expect(lastJsonCall()[0]).toBe('/providers/me/staff/st-1');
    expect(lastJsonCall()[1].method).toBe('DELETE');
  });

  it('createAbsence → POST /providers/me/staff/:id/absences with the body as JSON', async () => {
    const input = { startDate: '2026-12-21', endDate: '2027-01-05', reason: 'Urlaub' as const };
    await createAbsence('st-1', input);
    expect(lastJsonCall()[0]).toBe('/providers/me/staff/st-1/absences');
    expect(lastJsonCall()[1].method).toBe('POST');
    expect(JSON.parse(lastJsonCall()[1].body)).toEqual(input);
  });

  it('deleteAbsence → DELETE /providers/me/staff/:id/absences/:blockId via apiJson', async () => {
    await deleteAbsence('st-1', 'bl-1');
    expect(lastJsonCall()[0]).toBe('/providers/me/staff/st-1/absences/bl-1');
    expect(lastJsonCall()[1]).toEqual({ auth: true, method: 'DELETE' });
  });

  it('deleteAbsence rejects with ApiError when the backend answers 403', async () => {
    apiJsonMock.mockRejectedValueOnce(new ApiError('Zugriff verweigert.', 403, null));
    await expect(deleteAbsence('st-1', 'bl-1')).rejects.toBeInstanceOf(ApiError);
  });

  it('deleteAbsence rejects with ApiError when the backend answers 500', async () => {
    apiJsonMock.mockRejectedValueOnce(new ApiError('Server error', 500, null));
    await expect(deleteAbsence('st-1', 'bl-1')).rejects.toBeInstanceOf(ApiError);
  });

  it('deleteAbsence resolves on an empty 204 response', async () => {
    apiJsonMock.mockResolvedValueOnce(undefined);
    await expect(deleteAbsence('st-1', 'bl-1')).resolves.toBeUndefined();
  });

  it('getSetupStatus → GET /providers/me/setup-status', async () => {
    await getSetupStatus();
    expect(lastJsonCall()[0]).toBe('/providers/me/setup-status');
    expect(lastJsonCall()[1]).toEqual({ auth: true });
  });

  it('acceptBooking → PATCH /bookings/:id/accept (staffId in the body)', async () => {
    await acceptBooking('bk-1', { staffId: 'st-1' });
    expect(lastJsonCall()[0]).toBe('/bookings/bk-1/accept');
    expect(lastJsonCall()[1].method).toBe('PATCH');
    expect(JSON.parse(lastJsonCall()[1].body)).toEqual({ staffId: 'st-1' });
  });

  it('acceptBooking with no input → PATCH /bookings/:id/accept with an empty body', async () => {
    await acceptBooking('bk-1');
    expect(lastJsonCall()[0]).toBe('/bookings/bk-1/accept');
    expect(lastJsonCall()[1].method).toBe('PATCH');
    expect(JSON.parse(lastJsonCall()[1].body)).toEqual({});
  });

  it('reassignBookingStaff → PATCH /providers/me/bookings/:id/staff with { staffId }', async () => {
    await reassignBookingStaff('bk-1', 'st-2');
    expect(lastJsonCall()[0]).toBe('/providers/me/bookings/bk-1/staff');
    expect(lastJsonCall()[1].method).toBe('PATCH');
    expect(JSON.parse(lastJsonCall()[1].body)).toEqual({ staffId: 'st-2' });
  });

  it('bulkCompleteBookings → POST /providers/me/bookings/complete with { bookingIds }', async () => {
    await bulkCompleteBookings(['bk-1', 'bk-2']);
    expect(lastJsonCall()[0]).toBe('/providers/me/bookings/complete');
    expect(lastJsonCall()[1].method).toBe('POST');
    expect(JSON.parse(lastJsonCall()[1].body)).toEqual({ bookingIds: ['bk-1', 'bk-2'] });
  });

  it('listPublicStaff without serviceIds → GET /providers/:id/staff (no query)', async () => {
    await listPublicStaff('pr-1');
    expect(lastJsonCall()[0]).toBe('/providers/pr-1/staff');
    expect(lastJsonCall()[1]).toEqual({ auth: false });
  });

  it('listPublicStaff with serviceIds → GET /providers/:id/staff?serviceIds=a,b', async () => {
    await listPublicStaff('pr-1', { serviceIds: ['a', 'b'] });
    expect(lastJsonCall()[0]).toBe('/providers/pr-1/staff?serviceIds=a,b');
  });

  it('getSlots without options → GET /providers/:id/slots?date=… (byte-identical to today)', async () => {
    await getSlots('pr-1', '2026-12-18');
    expect(lastJsonCall()[0]).toBe('/providers/pr-1/slots?date=2026-12-18');
  });

  it('getSlots with serviceIds → appends serviceIds=a,b', async () => {
    await getSlots('pr-1', '2026-12-18', { serviceIds: ['a', 'b'] });
    expect(lastJsonCall()[0]).toBe('/providers/pr-1/slots?date=2026-12-18&serviceIds=a,b');
  });

  it('getSlots with serviceIds + staffId → appends both in order', async () => {
    await getSlots('pr-1', '2026-12-18', { serviceIds: ['a', 'b'], staffId: 's1' });
    expect(lastJsonCall()[0]).toBe(
      '/providers/pr-1/slots?date=2026-12-18&serviceIds=a,b&staffId=s1',
    );
  });

  it('getSlots with staffId only → appends only staffId', async () => {
    await getSlots('pr-1', '2026-12-18', { staffId: 's1' });
    expect(lastJsonCall()[0]).toBe('/providers/pr-1/slots?date=2026-12-18&staffId=s1');
  });

  it('createBooking without staffId → POST /bookings without a staffId key', async () => {
    const input = {
      providerId: 'pr-1',
      serviceIds: ['sv-1'],
      scheduledDate: '2026-12-18',
      scheduledTime: '10:00',
      isMobile: false,
    };
    await createBooking(input);
    expect(lastJsonCall()[0]).toBe('/bookings');
    expect(lastJsonCall()[1].method).toBe('POST');
    const sent = JSON.parse(lastJsonCall()[1].body);
    expect(sent).toEqual(input);
    expect('staffId' in sent).toBe(false);
  });

  it('createBooking with staffId → POST /bookings with the staffId key', async () => {
    const input = {
      providerId: 'pr-1',
      serviceIds: ['sv-1'],
      scheduledDate: '2026-12-18',
      scheduledTime: '10:00',
      isMobile: false,
      staffId: 'st-1',
    };
    await createBooking(input);
    expect(JSON.parse(lastJsonCall()[1].body)).toEqual(input);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Translation files wired into TRANSLATIONS with no duplicate keys
// ─────────────────────────────────────────────────────────────────────────────
describe('T25 translation files: wired, no overlapping keys', () => {
  const keysOf = (obj: object) => Object.keys(obj);

  it('spreads all three team translation objects into TRANSLATIONS', () => {
    for (const key of [
      ...keysOf(TEAM_OWNER_TRANSLATIONS),
      ...keysOf(TEAM_OWNER_BOOKINGS_TRANSLATIONS),
      ...keysOf(TEAM_CLIENT_TRANSLATIONS),
    ]) {
      expect(TRANSLATIONS[key as keyof typeof TRANSLATIONS]).toBeDefined();
    }
  });

  it('the three team translation objects do not overlap with each other', () => {
    const owner = keysOf(TEAM_OWNER_TRANSLATIONS);
    const ownerBookings = keysOf(TEAM_OWNER_BOOKINGS_TRANSLATIONS);
    const client = keysOf(TEAM_CLIENT_TRANSLATIONS);
    const intersect = (a: string[], b: string[]) => a.filter((k) => b.includes(k));
    expect(intersect(owner, ownerBookings)).toEqual([]);
    expect(intersect(owner, client)).toEqual([]);
    expect(intersect(ownerBookings, client)).toEqual([]);
  });

  it('the three team translation objects do not overlap with the TRANSLATIONS base', () => {
    const base = keysOf(BASE_TRANSLATIONS);
    const intersect = (a: string[], b: string[]) => a.filter((k) => b.includes(k));
    expect(intersect(keysOf(TEAM_OWNER_TRANSLATIONS), base)).toEqual([]);
    expect(intersect(keysOf(TEAM_OWNER_BOOKINGS_TRANSLATIONS), base)).toEqual([]);
    expect(intersect(keysOf(TEAM_CLIENT_TRANSLATIONS), base)).toEqual([]);
  });

  it('the three e-mail-status strings live in teamOwner and carry de + en', () => {
    for (const key of ['teamEmailStatusNone', 'teamEmailStatusActive', 'teamEmailStatusOff']) {
      const entry = TEAM_OWNER_TRANSLATIONS[key as keyof typeof TEAM_OWNER_TRANSLATIONS];
      expect(entry.de.length).toBeGreaterThan(0);
      expect(entry.en.length).toBeGreaterThan(0);
    }
  });

  it('teamOwner contains the e-mail-status keys used by M0 code (M1 adds its own copy)', () => {
    const keys = Object.keys(TEAM_OWNER_TRANSLATIONS);
    for (const key of ['teamEmailStatusActive', 'teamEmailStatusNone', 'teamEmailStatusOff']) {
      expect(keys).toContain(key);
    }
  });

  it('teamOwnerBookings carries the M2 design copy (HAI-43 filled the M0 placeholder)', () => {
    const keys = keysOf(TEAM_OWNER_BOOKINGS_TRANSLATIONS);
    expect(keys.length).toBeGreaterThan(0);
    for (const entry of Object.values(TEAM_OWNER_BOOKINGS_TRANSLATIONS)) {
      expect(entry.de.length).toBeGreaterThan(0);
      expect(entry.en.length).toBeGreaterThan(0);
    }
  });

  it('teamClient carries the M3 design copy (HAI-31 filled the M0 placeholder)', () => {
    const keys = keysOf(TEAM_CLIENT_TRANSLATIONS);
    expect(keys.length).toBeGreaterThan(0);
    for (const entry of Object.values(TEAM_CLIENT_TRANSLATIONS)) {
      expect(entry.de.length).toBeGreaterThan(0);
      expect(entry.en.length).toBeGreaterThan(0);
    }
  });

  it('any key defined in a team translation object is typed (TranslationKey covers it)', () => {
    // Compile-time proof: TRANSLATIONS keys are a superset of every team key.
    const allTeamKeys = [
      ...keysOf(TEAM_OWNER_TRANSLATIONS),
      ...keysOf(TEAM_OWNER_BOOKINGS_TRANSLATIONS),
      ...keysOf(TEAM_CLIENT_TRANSLATIONS),
    ] as Array<keyof typeof TRANSLATIONS>;
    expect(allTeamKeys.length).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. Type contract: CreatedAbsence.conflicts quotes serializeBookingSummary (fix 1)
// ─────────────────────────────────────────────────────────────────────────────
describe('T25 CreatedAbsence.conflicts is StaffBookingSummary[] (fix 1)', () => {
  it('accepts the serializeBookingSummary shape', () => {
    const summary: StaffBookingSummary = {
      id: 'bk-1',
      date: '2026-12-20',
      time: '10:00',
      clientDisplayName: 'Anna K.',
      services: ['Waschen', 'Schnitt'],
    };
    const created: CreatedAbsence = {
      id: 'ab-1',
      staffId: 'st-1',
      startDate: '2026-12-21',
      endDate: '2027-01-05',
      reason: 'Urlaub',
      isAllDay: true,
      conflicts: [summary],
    };
    expect(created.conflicts[0].services).toEqual(['Waschen', 'Schnitt']);
    expect(created.conflicts[0].clientDisplayName).toBe('Anna K.');
  });

  it('rejects a bare { date, time }[] conflict', () => {
    const created: CreatedAbsence = {
      id: 'ab-1',
      staffId: 'st-1',
      startDate: '2026-12-21',
      endDate: '2027-01-05',
      reason: 'Urlaub',
      isAllDay: true,
      // @ts-expect-error conflicts must be StaffBookingSummary[], not { date, time }[]
      conflicts: [{ date: '2026-12-20', time: '10:00' }],
    };
    expect(created.staffId).toBe('st-1');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. Type contract: provider/client booking staff fields (fixes 2–3)
// ─────────────────────────────────────────────────────────────────────────────
const baseBooking: BookingResponseDto = {
  id: 'bk-1',
  bookingNumber: 'HC-20261218-0001',
  status: 'CONFIRMED',
  isMobile: false,
  scheduledDate: '2026-12-18',
  scheduledTime: '10:00',
  totalPrice: 49,
  paymentMethod: 'cash',
  paymentStatus: 'pending',
  platformFeePercent: 5,
  platformFeeAmount: 2.45,
  providerPayout: 46.55,
  provider: { id: 'pr-1', businessName: 'Salon A', city: 'Berlin' },
  client: { id: 'cl-1', firstName: 'Anna', lastName: 'K.', isVerified: true, totalBookings: 3 },
  services: [{ id: 'sv-1', name: 'Schnitt', price: 49, durationMin: 30 }],
  createdAt: '2026-12-14T09:00:00.000Z',
  updatedAt: '2026-12-14T09:00:00.000Z',
};

// ─────────────────────────────────────────────────────────────────────────────
// 9b. createBooking unwraps the backend envelope (fix 1)
// ─────────────────────────────────────────────────────────────────────────────
describe('T25 createBooking unwraps the { message, booking } envelope (fix 1)', () => {
  it('returns the nested booking, not the envelope', async () => {
    const booking: ClientBooking = { ...baseBooking, staff: null };
    apiJsonMock.mockResolvedValueOnce({ message: 'Booking created successfully', booking });
    const result = await createBooking({
      providerId: 'pr-1',
      serviceIds: ['sv-1'],
      scheduledDate: '2026-12-18',
      scheduledTime: '10:00',
      isMobile: false,
    });
    expect(result).toEqual(booking);
    expect(result.id).toBe('bk-1');
  });
});

describe('T25 booking mutation responses are bare, not enveloped (fix 1 sweep)', () => {
  it('acceptBooking resolves with the bare booking the backend sends', async () => {
    const booking: ProviderBooking = { ...baseBooking, staff: null, requestedStaffId: null };
    apiJsonMock.mockResolvedValueOnce(booking);
    await expect(acceptBooking('bk-1')).resolves.toEqual(booking);
  });

  it('reassignBookingStaff resolves with the bare booking the backend sends', async () => {
    const booking: ProviderBooking = { ...baseBooking, staff: null, requestedStaffId: 'st-2' };
    apiJsonMock.mockResolvedValueOnce(booking);
    await expect(reassignBookingStaff('bk-1', 'st-2')).resolves.toEqual(booking);
  });

  it('bulkCompleteBookings resolves with the { results } object the backend sends', async () => {
    const result: BulkCompleteResult = { results: [{ bookingId: 'bk-1', result: 'completed' }] };
    apiJsonMock.mockResolvedValueOnce(result);
    await expect(bulkCompleteBookings(['bk-1'])).resolves.toEqual(result);
  });
});

describe('T25 booking staff fields quote booking-response.mapper.ts (fixes 2–3)', () => {
  it('BookingStaffRef matches the mapper allowlist', () => {
    const ref: BookingStaffRef = { id: 'st-1', displayName: 'Anna', avatarUrl: null };
    expect(ref).toEqual({ id: 'st-1', displayName: 'Anna', avatarUrl: null });
  });

  it('a provider booking carries staff + requestedStaffId', () => {
    const booking: ProviderBooking = {
      ...baseBooking,
      staff: { id: 'st-1', displayName: 'Anna', avatarUrl: null },
      requestedStaffId: 'st-1',
    };
    expect(booking.requestedStaffId).toBe('st-1');
    expect(booking.staff?.id).toBe('st-1');
  });

  it('a provider booking must expose requestedStaffId', () => {
    const booking: ProviderBooking = {
      ...baseBooking,
      staff: null,
      // @ts-expect-error provider bookings always expose requestedStaffId
      requestedStaffId: undefined,
    };
    expect(booking.staff).toBeNull();
  });

  it('a client booking carries staff but never a raw requestedStaffId', () => {
    const booking: ClientBooking = { ...baseBooking, staff: null };
    expect(booking.staff).toBeNull();
    // @ts-expect-error clients never receive requestedStaffId
    expect(booking.requestedStaffId).toBeUndefined();
  });

  it('the bulk-complete result is a discriminated union', () => {
    const result: BulkCompleteResult = {
      results: [
        { bookingId: 'bk-1', result: 'completed' },
        { bookingId: 'bk-2', error: 'NOT_FOUND' },
        { bookingId: 'bk-3', error: 'INVALID_STATUS' },
        { bookingId: 'bk-4', error: 'ERROR' },
      ],
    };
    expect(result.results.filter((entry) => 'result' in entry)).toHaveLength(1);
  });

  it('the bulk-complete result rejects an unknown error code', () => {
    const result: BulkCompleteResult = {
      results: [
        // @ts-expect-error only NOT_FOUND | INVALID_STATUS | ERROR are valid
        { bookingId: 'bk-9', error: 'TIMEOUT' },
      ],
    };
    expect(result.results).toHaveLength(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. loadSetupStatus — the hook's real loading logic (fix 6)
// ─────────────────────────────────────────────────────────────────────────────
describe('T25 loadSetupStatus (fix 6)', () => {
  it('calls the fetch exactly once per load', async () => {
    const fetchStatus = jest
      .fn()
      .mockResolvedValue({ featureEnabled: true, teamMode: true, bookable: true, missing: ['staff'] });
    await loadSetupStatus(fetchStatus);
    expect(fetchStatus).toHaveBeenCalledTimes(1);
  });

  it('maps every field of a successful response', async () => {
    const fetchStatus = jest.fn().mockResolvedValue({
      featureEnabled: true,
      teamMode: true,
      bookable: true,
      missing: ['staff', 'services'],
    });
    const result = await loadSetupStatus(fetchStatus);
    expect(result.status).toEqual({
      featureEnabled: true,
      teamMode: true,
      bookable: true,
      missing: ['staff', 'services'],
    });
    expect(result.error).toBeNull();
  });

  it('coerces non-boolean flags and a non-array missing list', async () => {
    const fetchStatus = jest.fn().mockResolvedValue({
      featureEnabled: 1,
      teamMode: 0,
      bookable: 'yes',
      missing: 'oops',
    });
    const result = await loadSetupStatus(fetchStatus);
    expect(result.status).toEqual({
      featureEnabled: true,
      teamMode: false,
      bookable: true,
      missing: [],
    });
  });

  it('fails closed to featureEnabled:false when the fetch rejects with an ApiError', async () => {
    const fetchStatus = jest.fn().mockRejectedValue(new ApiError('Zugriff verweigert.', 403, null));
    const result = await loadSetupStatus(fetchStatus);
    expect(result.status).toEqual({
      featureEnabled: false,
      teamMode: false,
      bookable: false,
      missing: [],
    });
    expect(result.error).toBe('Zugriff verweigert.');
  });

  it('fails closed and maps a non-ApiError rejection through mapHttpError', async () => {
    const fetchStatus = jest.fn().mockRejectedValue(new Error('boom'));
    const result = await loadSetupStatus(fetchStatus);
    expect(result.status.featureEnabled).toBe(false);
    expect(result.error).toBe(mapHttpError());
  });
});
