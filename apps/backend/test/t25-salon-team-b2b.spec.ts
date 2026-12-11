import request from 'supertest';
import {
  createTestApp,
  closeTestApp,
  truncateAllTables,
  isDatabaseAvailable,
  TestAppContext,
} from './test-bootstrap';
import {
  createTestProvider,
  createTestClient,
  futureDateOnWeekday,
} from './test-factories';
import { Provider, ProviderType } from '../src/entities/provider.entity';
import { AvailabilitySchedule } from '../src/entities/availability-schedule.entity';
import { Service } from '../src/entities/service.entity';
import { Staff } from '../src/entities/staff.entity';
import { StaffSchedule } from '../src/entities/staff-schedule.entity';
import { TimeBlock } from '../src/entities/time-block.entity';
import { Booking, BookingStatus, CancelledBy } from '../src/entities/booking.entity';
import { Notification } from '../src/entities/notification.entity';
import { BookingsService } from '../src/bookings/bookings.service';
import { AppointmentSchedulerService } from '../src/bookings/appointment-scheduler.service';
import { StaffService } from '../src/providers/staff.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { getBerlinToday, getBerlinNowMinutes } from '../src/common/utils/berlin-time.util';

/** Deterministic, collision-free booking numbers (same pattern as t24). */
let directBookingSeq = 0;

/**
 * HAI-16 §C.10: the two owner routes now use a 60 s throttle window, so the global
 * IP-based guard would accumulate across the whole suite from one localhost IP. Every
 * throttled call gets its own client IP so only the per-user guard is under test.
 */
let throttleIpSeq = 0;
const nextClientIp = () => `203.0.113.${(throttleIpSeq++ % 250) + 1}`;

/** Seven-day weekly hours (0 = Sunday). `openDays` are open `open`–`close`. */
function weekly(openDays: number[], open = '10:00', close = '18:00') {
  return Array.from({ length: 7 }, (_, day) => {
    const isOpen = openDays.includes(day);
    return {
      dayOfWeek: day,
      isOpen,
      openTime: isOpen ? open : null,
      closeTime: isOpen ? close : null,
    };
  });
}

/** Adds `days` to an ISO date string (UTC-safe) and returns the new ISO date. */
function addDaysLocal(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const MON_SAT = [1, 2, 3, 4, 5, 6];
const WED = () => futureDateOnWeekday(3, 7);
const THU = () => futureDateOnWeekday(4, 8);
const FRI = () => futureDateOnWeekday(5, 9);

/**
 * Existing top-level keys of a booking response for a provider caller.
 * Used as the "key snapshot": every key must still be there and the only
 * added key may be `staff` (spec 1.0.7 §3.2 / golden rule).
 */
const PROVIDER_BOOKING_KEYS = [
  'id',
  'bookingNumber',
  'clientId',
  'client',
  'providerId',
  'provider',
  'services',
  'status',
  'scheduledDate',
  'scheduledTime',
  'isMobile',
  'staffId',
  'requestedStaffId',
  'clientNotes',
  'totalPrice',
  'paymentMethod',
  'paymentStatus',
  'platformFeePercent',
  'platformFeeAmount',
  'providerPayout',
  'cancelledBy',
  'cancellationReason',
  'cancelledAt',
  'notificationsPending',
  'notificationsError',
  'address',
  'createdAt',
  'updatedAt',
];

/**
 * Client callers must not see the raw `staffId` / `requestedStaffId`
 * unless `staff` is shown (spec 1.0.7 §3.3 / HAI-14 test 21).
 */
const CLIENT_BOOKING_KEYS = PROVIDER_BOOKING_KEYS.filter(
  (k) => k !== 'staffId' && k !== 'requestedStaffId',
);

const extraKeys = (obj: Record<string, unknown>, known: string[]) =>
  Object.keys(obj).filter((k) => !known.includes(k));

describe('T25: Salon & Barbershop B2b — accept, reassign, staff-aware reschedule, bulk complete, expiry, staff in booking responses', () => {
  let ctx: TestAppContext;
  let dbReady = false;

  const PREV_MODE = process.env.SALON_TEAM_MODE;
  const PREV_IDS = process.env.SALON_TEAM_MODE_PROVIDER_IDS;

  beforeAll(async () => {
    dbReady = await isDatabaseAvailable();
    if (dbReady) {
      ctx = await createTestApp();
    }
  });

  afterAll(async () => {
    await closeTestApp();
  });

  beforeEach(async () => {
    process.env.SALON_TEAM_MODE = 'off';
    process.env.SALON_TEAM_MODE_PROVIDER_IDS = '';
    if (dbReady && ctx) {
      await truncateAllTables(ctx.dataSource);
    }
  });

  afterEach(() => {
    if (PREV_MODE === undefined) delete process.env.SALON_TEAM_MODE;
    else process.env.SALON_TEAM_MODE = PREV_MODE;
    if (PREV_IDS === undefined) delete process.env.SALON_TEAM_MODE_PROVIDER_IDS;
    else process.env.SALON_TEAM_MODE_PROVIDER_IDS = PREV_IDS;
  });

  const setMode = (mode: string | undefined, ids?: string) => {
    if (mode === undefined) delete process.env.SALON_TEAM_MODE;
    else process.env.SALON_TEAM_MODE = mode;
    if (ids === undefined) delete process.env.SALON_TEAM_MODE_PROVIDER_IDS;
    else process.env.SALON_TEAM_MODE_PROVIDER_IDS = ids;
  };

  const runTest = (testFn: () => Promise<void>) => {
    return async () => {
      if (!dbReady) {
        console.warn('Skipping test: Database not available locally (runs in CI container)');
        return;
      }
      await testFn();
    };
  };

  // ── fixtures (same helpers as t24) ────────────────────────────────────────

  const setSalonHours = async (providerId: string, openDays: number[], open = '10:00', close = '18:00') => {
    const repo = ctx.dataSource.getRepository(AvailabilitySchedule);
    for (const day of weekly(openDays, open, close)) {
      const row = await repo.findOne({ where: { providerId, dayOfWeek: day.dayOfWeek } });
      if (!row) continue;
      row.isOpen = day.isOpen;
      row.openTime = day.openTime as string;
      row.closeTime = day.closeTime as string;
      await repo.save(row);
    }
  };

  const setBuffer = (providerId: string, bufferMinutes: number) =>
    ctx.dataSource.getRepository(Provider).update(providerId, { bufferMinutes });

  const addService = async (providerId: string, categoryId: string, name: string, durationMin: number) => {
    const repo = ctx.dataSource.getRepository(Service);
    return repo.save(repo.create({ providerId, categoryId, name, durationMin, price: 50 }));
  };

  const makeStaff = async (
    provider: Provider,
    opts: {
      displayName: string;
      services?: Service[];
      openDays?: number[];
      open?: string;
      close?: string;
      isBookable?: boolean;
      isOwner?: boolean;
      sortOrder?: number;
    },
  ) => {
    const staffRepo = ctx.dataSource.getRepository(Staff);
    const schedRepo = ctx.dataSource.getRepository(StaffSchedule);
    const staff = await staffRepo.save(
      staffRepo.create({
        providerId: provider.id,
        userId: opts.isOwner ? provider.userId : null,
        isOwner: opts.isOwner ?? false,
        displayName: opts.displayName,
        avatarUrl: null,
        isBookable: opts.isBookable ?? true,
        sortOrder: opts.sortOrder ?? 0,
        services: opts.services ?? [],
      }),
    );
    const days = weekly(opts.openDays ?? MON_SAT, opts.open ?? '10:00', opts.close ?? '18:00');
    await schedRepo.save(
      days.map((d) =>
        schedRepo.create({
          staffId: staff.id,
          dayOfWeek: d.dayOfWeek,
          isOpen: d.isOpen,
          openTime: d.openTime,
          closeTime: d.closeTime,
        }),
      ),
    );
    return staff;
  };

  const addAbsence = async (providerId: string, staffId: string, date: string, reason = 'Urlaub') => {
    const repo = ctx.dataSource.getRepository(TimeBlock);
    return repo.save(
      repo.create({ providerId, staffId, startDate: date, endDate: date, isAllDay: true, reason }),
    );
  };

  const directBooking = async (opts: {
    providerId: string;
    clientId: string;
    services: Service[];
    scheduledDate: string;
    scheduledTime: string;
    status?: BookingStatus;
    staffId?: string | null;
    requestedStaffId?: string | null;
  }) => {
    const repo = ctx.dataSource.getRepository(Booking);
    const total = opts.services.reduce((sum, s) => sum + Number(s.price), 0);
    return repo.save(
      repo.create({
        bookingNumber: `TST-${(++directBookingSeq).toString().padStart(6, '0')}`,
        clientId: opts.clientId,
        providerId: opts.providerId,
        status: opts.status ?? BookingStatus.PENDING,
        scheduledDate: opts.scheduledDate,
        scheduledTime: opts.scheduledTime,
        totalPrice: total,
        services: opts.services,
        isMobile: false,
        staffId: opts.staffId ?? null,
        requestedStaffId: opts.requestedStaffId ?? null,
      }),
    );
  };

  /** Forces `createdAt` on a booking row (expiry tests). */
  const setCreatedAt = (bookingId: string, when: Date) =>
    ctx.dataSource.query('UPDATE bookings SET "createdAt" = $1 WHERE id = $2', [
      when.toISOString(),
      bookingId,
    ]);

  /** HAI-16 §B.7: forces `pendingSince` on a booking row (expiry-clock tests). */
  const setPendingSince = (bookingId: string, when: Date) =>
    ctx.dataSource.query('UPDATE bookings SET "pendingSince" = $1 WHERE id = $2', [
      when.toISOString(),
      bookingId,
    ]);

  /**
   * HAI-16 §B.7: sets both halves of the team expiry clock in one instant, so a test
   * never depends on which of the two columns the scheduler prefers.
   */
  const setExpiryClock = async (bookingId: string, when: Date) => {
    await setCreatedAt(bookingId, when);
    await setPendingSince(bookingId, when);
  };

  /**
   * HAI-16 §D.14: a Berlin wall-clock slot `minutesAgo` from the current *instant*
   * (`Date.now() - minutesAgo`), formatted in Berlin time — never wall-clock subtraction
   * on the current minute.
   */
  const berlinSlotFromInstant = (minutesAgo: number) => {
    const t = new Date(Date.now() - minutesAgo * 60 * 1000);
    const mins = getBerlinNowMinutes(t);
    const h = Math.floor(mins / 60).toString().padStart(2, '0');
    const m = (mins % 60).toString().padStart(2, '0');
    return { date: getBerlinToday(t), time: `${h}:${m}` };
  };

  const clientNotifications = (userId: string) =>
    ctx.dataSource.getRepository(Notification).find({ where: { userId } });

  const bookingRow = (id: string) =>
    ctx.dataSource.getRepository(Booking).findOneByOrFail({ id });

  /**
   * HAI-16 §A: simulates a concurrent write that lands after the outer read but before
   * the provider-day lock — the gap the row lock (`SELECT … FOR UPDATE`) closes.
   * `before` runs exactly once, in front of the first lock attempt.
   *
   * HAI-17: the single-day helper now delegates to `runWithProviderDayLocks` (the core
   * that takes one or several day locks), so accept, reassign and reschedule are all
   * stubbed at the same seam.
   */
  const raceBeforeLock = (before: () => Promise<void>) => {
    const bookingsService = ctx.module.get(BookingsService) as any;
    const realLock = bookingsService.runWithProviderDayLocks.bind(bookingsService);
    let applied = false;
    return jest
      .spyOn(bookingsService, 'runWithProviderDayLocks')
      .mockImplementation(async (providerId: string, dates: string[], work: any) => {
        if (!applied) {
          applied = true;
          await before();
        }
        return realLock(providerId, dates, work);
      });
  };

  // ── HTTP helpers ──────────────────────────────────────────────────────────

  const accept = (token: string, id: string, body?: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/bookings/${id}/accept`)
      .set('Authorization', `Bearer ${token}`)
      .send(body ?? {});

  const reassign = (token: string, id: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/bookings/${id}/staff`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Forwarded-For', nextClientIp())
      .send(body);

  const bulkComplete = (token: string, bookingIds: string[]) =>
    request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/bookings/complete')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Forwarded-For', nextClientIp())
      .send({ bookingIds });

  const reschedule = (token: string, id: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/bookings/${id}/reschedule`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const getBooking = (token: string, id: string) =>
    request(ctx.app.getHttpServer())
      .get(`/api/v1/bookings/${id}`)
      .set('Authorization', `Bearer ${token}`);

  const listBookings = (token: string, qs = '') =>
    request(ctx.app.getHttpServer())
      .get(`/api/v1/bookings${qs}`)
      .set('Authorization', `Bearer ${token}`);

  /** Team salon with two staff (Anna + Nala) offering the default service. */
  const salonWithTeam = async (staffNames = ['Anna', 'Nala']) => {
    const { token, user, provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    await setBuffer(provider.id, 0);
    const staff = [];
    for (const name of staffNames) {
      staff.push(await makeStaff(provider, { displayName: name, services: [services[0]] }));
    }
    const { user: clientUser, token: clientToken } = await createTestClient(ctx.dataSource);
    return { token, user, provider, services, staff, clientUser, clientToken };
  };

  // ═════════════════════════════ ACCEPT ═══════════════════════════════════

  // 1
  it('1. accept without staffId keeps the assigned person when still free', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '11:00',
      staffId: staff[0].id,
    });

    const res = await accept(token, booking.id).expect(200);

    const row = await bookingRow(booking.id);
    expect(row.status).toBe(BookingStatus.CONFIRMED);
    expect(row.staffId).toBe(staff[0].id);
    expect(res.body.status).toBe(BookingStatus.CONFIRMED);
  }));

  // 2
  it('2. accept without staffId re-picks when the assigned person is not free, else 409 NO_STAFF_AVAILABLE', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const date = WED();

    const b1 = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '11:00',
      staffId: staff[0].id,
    });
    await addAbsence(provider.id, staff[0].id, date);

    await accept(token, b1.id).expect(200);
    const row1 = await bookingRow(b1.id);
    expect(row1.status).toBe(BookingStatus.CONFIRMED);
    expect(row1.staffId).toBe(staff[1].id);

    // Nobody free any more (both on absence) → 409 NO_STAFF_AVAILABLE, booking untouched.
    await addAbsence(provider.id, staff[1].id, date);
    const b2 = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '13:00',
      staffId: staff[0].id,
    });

    const noStaff = await accept(token, b2.id).expect(409);
    expect(noStaff.body.errorCode).toBe('NO_STAFF_AVAILABLE');
    const row2 = await bookingRow(b2.id);
    expect(row2.status).toBe(BookingStatus.PENDING);
    expect(row2.staffId).toBe(staff[0].id);
  }));

  // 3
  it('3. accept with staffId validates and assigns; invalid 400, not free 409 STAFF_NOT_AVAILABLE', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const bella = await makeStaff(provider, { displayName: 'Bella', services: [] });
    const date = WED();

    // Valid: Nala serves all services and is free at 11:00.
    const b1 = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '11:00',
      staffId: staff[0].id,
    });
    await accept(token, b1.id, { staffId: staff[1].id }).expect(200);
    const row1 = await bookingRow(b1.id);
    expect(row1.staffId).toBe(staff[1].id);
    expect(row1.requestedStaffId).toBeNull();

    // Invalid: Bella does not offer the booked service.
    const b2 = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '13:00',
      staffId: staff[0].id,
    });
    await accept(token, b2.id, { staffId: bella.id }).expect(400);

    // Not free: Nala already has another booking at 15:00.
    const b3 = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '15:00',
      staffId: staff[0].id,
    });
    await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '15:00',
      staffId: staff[1].id,
    });
    const notFree = await accept(token, b3.id, { staffId: staff[1].id }).expect(409);
    expect(notFree.body.errorCode).toBe('STAFF_NOT_AVAILABLE');
  }));

  // 4
  it('4. accept of a legacy team booking auto-picks rule 3; with nobody free it stays NULL and is still accepted', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const date = WED();

    const b1 = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '11:00',
      staffId: null,
    });
    await accept(token, b1.id).expect(200);
    const row1 = await bookingRow(b1.id);
    expect(row1.status).toBe(BookingStatus.CONFIRMED);
    expect([staff[0].id, staff[1].id]).toContain(row1.staffId);

    // Legacy booking, nobody free → stays NULL (legacy still blocks the owner by rule 2).
    await addAbsence(provider.id, staff[0].id, date);
    await addAbsence(provider.id, staff[1].id, date);
    const b2 = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '13:00',
      staffId: null,
    });
    await accept(token, b2.id).expect(200);
    const row2 = await bookingRow(b2.id);
    expect(row2.status).toBe(BookingStatus.CONFIRMED);
    expect(row2.staffId).toBeNull();
  }));

  // 5
  it('5. classic accept: response and stored row unchanged (key snapshot, staffId NULL)', runTest(async () => {
    setMode('off');
    const { token, provider, services } = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER, bufferMinutes: 0 },
    });
    const { user: clientUser } = await createTestClient(ctx.dataSource);
    const booking = await directBooking({
      providerId: provider.id,
      clientId: clientUser.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      staffId: null,
    });

    const res = await accept(token, booking.id).expect(200);

    const row = await bookingRow(booking.id);
    expect(row.status).toBe(BookingStatus.CONFIRMED);
    expect(row.staffId).toBeNull();
    expect(row.requestedStaffId).toBeNull();

    for (const key of PROVIDER_BOOKING_KEYS) expect(res.body).toHaveProperty(key);
    expect(extraKeys(res.body, PROVIDER_BOOKING_KEYS)).toEqual(['staff']);
    expect(res.body.staff).toBeNull();
  }));

  // ════════════════════════════ REASSIGN ══════════════════════════════════

  // 6
  it('6. reassign works for PENDING and CONFIRMED of the owner, 409 for other statuses, 403 for another provider', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const date = WED();

    const b1 = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });
    await reassign(token, b1.id, { staffId: staff[1].id }).expect(200);
    expect((await bookingRow(b1.id)).staffId).toBe(staff[1].id);

    const b2 = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '13:00', status: BookingStatus.CONFIRMED, staffId: staff[0].id,
    });
    await reassign(token, b2.id, { staffId: staff[1].id }).expect(200);
    expect((await bookingRow(b2.id)).staffId).toBe(staff[1].id);

    for (const [status, time] of [
      [BookingStatus.IN_PROGRESS, '15:00'],
      [BookingStatus.COMPLETED, '16:00'],
      [BookingStatus.CANCELLED, '17:00'],
    ] as Array<[BookingStatus, string]>) {
      const b = await directBooking({
        providerId: provider.id, clientId: clientUser.id, services: [services[0]],
        scheduledDate: date, scheduledTime: time, status, staffId: staff[0].id,
      });
      await reassign(token, b.id, { staffId: staff[1].id }).expect(409);
    }

    // Another provider's booking → 403 (same rule the codebase uses for bookings).
    const other = await createTestProvider(ctx.dataSource);
    const foreign = await directBooking({
      providerId: other.provider.id, clientId: clientUser.id, services: [other.services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: null,
    });
    await reassign(token, foreign.id, { staffId: staff[0].id }).expect(403);
  }));

  // 7
  it('7. reassign validates like accept and the booking itself does not block the move', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const bella = await makeStaff(provider, { displayName: 'Bella', services: [] });
    const date = WED();

    // Same time, different person: the booking's own slot must not block it.
    const b1 = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });
    await reassign(token, b1.id, { staffId: staff[1].id }).expect(200);
    expect((await bookingRow(b1.id)).staffId).toBe(staff[1].id);

    // Invalid: person does not offer the booked service.
    const b2 = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '13:00', staffId: staff[0].id,
    });
    await reassign(token, b2.id, { staffId: bella.id }).expect(400);

    // Not free: Nala has another booking at the same time.
    const b3 = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '15:00', staffId: staff[0].id,
    });
    await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '15:00', staffId: staff[1].id,
    });
    const notFree = await reassign(token, b3.id, { staffId: staff[1].id }).expect(409);
    expect(notFree.body.errorCode).toBe('STAFF_NOT_AVAILABLE');
  }));

  // 8
  it('8. reassign does not change requestedStaffId', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00',
      staffId: staff[0].id, requestedStaffId: staff[0].id,
    });

    await reassign(token, booking.id, { staffId: staff[1].id }).expect(200);
    const row = await bookingRow(booking.id);
    expect(row.staffId).toBe(staff[1].id);
    expect(row.requestedStaffId).toBe(staff[0].id);
  }));

  // 9
  it('9. reassign pushes the client when CONFIRMED or when the client had chosen, otherwise not', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna', 'Nala', 'Zoe']);
    const date = WED();

    // A: PENDING, no client choice → no push.
    const a = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });
    const beforeA = (await clientNotifications(clientUser.id)).length;
    await reassign(token, a.id, { staffId: staff[1].id }).expect(200);
    expect((await clientNotifications(clientUser.id)).length).toBe(beforeA);

    // B: CONFIRMED → push with the new person's name.
    const b = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '13:00', status: BookingStatus.CONFIRMED, staffId: staff[1].id,
    });
    const beforeB = (await clientNotifications(clientUser.id)).length;
    await reassign(token, b.id, { staffId: staff[2].id }).expect(200);
    const afterB = await clientNotifications(clientUser.id);
    expect(afterB.length).toBe(beforeB + 1);
    expect(afterB.some((n) => n.bodyDe.includes('Zoe'))).toBe(true);

    // C: PENDING but the client had chosen someone → push.
    const c = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '15:00',
      staffId: staff[0].id, requestedStaffId: staff[0].id,
    });
    const beforeC = (await clientNotifications(clientUser.id)).length;
    await reassign(token, c.id, { staffId: staff[2].id }).expect(200);
    const afterC = await clientNotifications(clientUser.id);
    expect(afterC.length).toBe(beforeC + 1);
    // HAI-16 §D.15: pin the push to THIS booking before checking the name.
    const pushC = afterC.find(
      (n) => n.type === 'booking_staff_changed' && n.data?.bookingId === c.id,
    );
    expect(pushC).toBeDefined();
    expect(pushC?.bodyDe).toContain('Zoe');
  }));

  // 10
  it('10. reassign with the switch off or for a classic provider gives 403 FEATURE_DISABLED', runTest(async () => {
    const date = WED();

    // Switch off (team provider would otherwise be eligible).
    setMode('off');
    const { token, provider, services, staff, clientUser } = await salonWithTeam();
    const offBooking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });
    const offRes = await reassign(token, offBooking.id, { staffId: staff[1].id }).expect(403);
    expect(offRes.body.errorCode).toBe('FEATURE_DISABLED');

    // Switch on, but a classic provider type → FEATURE_DISABLED too.
    setMode('on');
    const classic = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER },
    });
    const classicStaff = await makeStaff(classic.provider, {
      displayName: 'Anna',
      services: [classic.services[0]],
    });
    const classicBooking = await directBooking({
      providerId: classic.provider.id, clientId: clientUser.id, services: [classic.services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: classicStaff.id,
    });
    const classicRes = await reassign(classic.token, classicBooking.id, {
      staffId: classicStaff.id,
    }).expect(403);
    expect(classicRes.body.errorCode).toBe('FEATURE_DISABLED');
  }));

  // ═══════════════════════════ RESCHEDULE ═════════════════════════════════

  // 11
  it('11. team reschedule keeps staffId, allows its own slot, and blocks when the person is not free', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam();
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });

    await reschedule(clientToken, booking.id, { scheduledDate: date, scheduledTime: '14:00' }).expect(200);
    const moved = await bookingRow(booking.id);
    expect(moved.staffId).toBe(staff[0].id);
    expect(moved.status).toBe(BookingStatus.PENDING);
    expect(moved.scheduledTime.startsWith('14:00')).toBe(true);

    // Moving onto its own current slot must be allowed (exclude the booking itself).
    await reschedule(clientToken, booking.id, { scheduledDate: date, scheduledTime: '14:00' }).expect(200);

    // Anna gets another booking at 15:00 → the new start is not free for her.
    await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '15:00', staffId: staff[0].id,
    });
    const blocked = await reschedule(clientToken, booking.id, {
      scheduledDate: date,
      scheduledTime: '15:00',
    }).expect(409);
    expect(blocked.body.errorCode).toBe('STAFF_NOT_AVAILABLE');
    expect(Array.isArray(blocked.body.alternatives)).toBe(true);
    expect((await bookingRow(booking.id)).scheduledTime.startsWith('14:00')).toBe(true);
  }));

  // 12
  it('12. another person booking at the new time does not block the reschedule', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam();
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });
    await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '14:00', staffId: staff[1].id,
    });

    await reschedule(clientToken, booking.id, { scheduledDate: date, scheduledTime: '14:00' }).expect(200);
    const moved = await bookingRow(booking.id);
    expect(moved.staffId).toBe(staff[0].id);
    expect(moved.scheduledTime.startsWith('14:00')).toBe(true);
  }));

  // 13
  it('13. a person absence on the new day blocks the team reschedule with 409', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: WED(), scheduledTime: '11:00', staffId: staff[0].id,
    });
    await addAbsence(provider.id, staff[0].id, THU());

    const blocked = await reschedule(clientToken, booking.id, {
      scheduledDate: THU(),
      scheduledTime: '11:00',
    }).expect(409);
    expect(blocked.body.errorCode).toBe('STAFF_NOT_AVAILABLE');
    const row = await bookingRow(booking.id);
    expect(row.scheduledDate).toBe(WED());
  }));

  // 14
  it('14. reschedule takes the same provider-day lock for the new date as create', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: WED(), scheduledTime: '11:00', staffId: staff[0].id,
    });

    const staffConstants = require('../src/providers/staff-constants') as {
      providerDayLockKey: (providerId: string, date: string) => string;
    };
    const spy = jest.spyOn(staffConstants, 'providerDayLockKey');
    try {
      await reschedule(clientToken, booking.id, {
        scheduledDate: THU(),
        scheduledTime: '12:00',
      }).expect(200);

      const keys = spy.mock.results.map((r) => r.value as string);
      expect(keys).toContain(`${provider.id}|${THU()}`);
      for (const key of keys) expect(key).toBe(key.toLowerCase());
    } finally {
      spy.mockRestore();
    }
  }));

  // 15
  it('15. classic reschedule is unchanged (snapshot, staff NULL)', runTest(async () => {
    setMode('off');
    const { provider, services } = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER, bufferMinutes: 0 },
    });
    const { user: clientUser, token: clientToken } = await createTestClient(ctx.dataSource);
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: null,
    });

    const res = await reschedule(clientToken, booking.id, {
      scheduledDate: date,
      scheduledTime: '14:00',
    }).expect(200);

    const row = await bookingRow(booking.id);
    expect(row.status).toBe(BookingStatus.PENDING);
    expect(row.staffId).toBeNull();
    expect(row.requestedStaffId).toBeNull();
    expect(row.scheduledTime.startsWith('14:00')).toBe(true);

    for (const key of CLIENT_BOOKING_KEYS) expect(res.body).toHaveProperty(key);
    expect(extraKeys(res.body, CLIENT_BOOKING_KEYS)).toEqual(['staff']);
    expect(res.body.staff).toBeNull();
  }));

  // ═══════════════════════════ BULK COMPLETE ══════════════════════════════

  // 16
  it('16. bulk complete returns a per-id result, one bad id does not stop the others, classic may use it', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna', 'Nala']);
    const date = WED();

    const b1 = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', status: BookingStatus.IN_PROGRESS, staffId: staff[0].id,
    });
    const b2 = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '13:00', status: BookingStatus.PENDING, staffId: staff[0].id,
    });
    const other = await createTestProvider(ctx.dataSource);
    const foreign = await directBooking({
      providerId: other.provider.id, clientId: clientUser.id, services: [other.services[0]],
      scheduledDate: date, scheduledTime: '15:00', status: BookingStatus.IN_PROGRESS, staffId: null,
    });

    const res = await bulkComplete(token, [b1.id, b2.id, foreign.id]).expect(200);
    const results = res.body.results as Array<Record<string, unknown>>;
    expect(results.length).toBe(3);

    const byId = (id: string) => results.find((r) => r.bookingId === id);
    expect(byId(b1.id)?.result).toBe('completed');
    expect(byId(b2.id)?.error).toBe('INVALID_STATUS');
    expect(byId(foreign.id)?.error).toBe('NOT_FOUND');

    expect((await bookingRow(b1.id)).status).toBe(BookingStatus.COMPLETED);
    expect((await bookingRow(b2.id)).status).toBe(BookingStatus.PENDING);
    expect((await bookingRow(foreign.id)).status).toBe(BookingStatus.IN_PROGRESS);

    // Classic provider may use it too (same rules as the single complete).
    setMode('off');
    const classic = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER },
    });
    const cb = await directBooking({
      providerId: classic.provider.id, clientId: clientUser.id, services: [classic.services[0]],
      scheduledDate: date, scheduledTime: '11:00', status: BookingStatus.IN_PROGRESS, staffId: null,
    });
    const classicRes = await bulkComplete(classic.token, [cb.id]).expect(200);
    expect((classicRes.body.results as Array<Record<string, unknown>>)[0].result).toBe('completed');
    expect((await bookingRow(cb.id)).status).toBe(BookingStatus.COMPLETED);
  }));

  // ══════════════════════════════ EXPIRY ══════════════════════════════════

  // 17
  it('17. team mode: a PENDING booking expires 24 h after creation with reason abgelaufen and a client push', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const created = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: addDaysLocal(getBerlinToday(), 3), scheduledTime: '11:00', staffId: staff[0].id,
    });
    await setCreatedAt(created.id, new Date(Date.now() - 25 * 60 * 60 * 1000));

    const scheduler = ctx.module.get(AppointmentSchedulerService);
    await scheduler.autoCancelOverduePendingAppointments();

    const row = await bookingRow(created.id);
    expect(row.status).toBe(BookingStatus.CANCELLED);
    expect(row.cancelledBy).toBe('system');
    expect(row.cancellationReason).toContain('abgelaufen');

    const notifs = await clientNotifications(clientUser.id);
    expect(notifs.some((n) => n.bodyDe.includes('abgelaufen'))).toBe(true);
  }));

  // 18
  it('18. classic keeps the 30-minute rule without a push while a team booking expires in the same run', runTest(async () => {
    const overdue = berlinSlotFromInstant(45);

    // Classic booking, start 45 min in the past → old rule, no push.
    setMode('off');
    const classic = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER },
    });
    const { user: classicClient } = await createTestClient(ctx.dataSource);
    const classicBooking = await directBooking({
      providerId: classic.provider.id, clientId: classicClient.id, services: [classic.services[0]],
      scheduledDate: overdue.date, scheduledTime: overdue.time, staffId: null,
    });

    // Team booking, appointment in the future but created 25 h ago → team rule.
    setMode('on');
    const { provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const teamBooking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: addDaysLocal(getBerlinToday(), 3), scheduledTime: '11:00', staffId: staff[0].id,
    });
    await setCreatedAt(teamBooking.id, new Date(Date.now() - 25 * 60 * 60 * 1000));

    const scheduler = ctx.module.get(AppointmentSchedulerService);
    await scheduler.autoCancelOverduePendingAppointments();

    const classicRow = await bookingRow(classicBooking.id);
    expect(classicRow.status).toBe(BookingStatus.CANCELLED);
    expect(classicRow.cancelledBy).toBe('system');
    expect(classicRow.cancellationReason).toContain('Automatisch storniert');
    expect((await clientNotifications(classicClient.id)).length).toBe(0);

    const teamRow = await bookingRow(teamBooking.id);
    expect(teamRow.status).toBe(BookingStatus.CANCELLED);
    expect(teamRow.cancelledBy).toBe('system');
    expect(teamRow.cancellationReason).toContain('abgelaufen');
    expect((await clientNotifications(clientUser.id)).some((n) => n.bodyDe.includes('abgelaufen'))).toBe(true);
  }));

  // 19
  it('19. the expiry job is idempotent: a second run changes nothing and sends no second push', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const created = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: addDaysLocal(getBerlinToday(), 3), scheduledTime: '11:00', staffId: staff[0].id,
    });
    await setCreatedAt(created.id, new Date(Date.now() - 25 * 60 * 60 * 1000));

    const scheduler = ctx.module.get(AppointmentSchedulerService);
    await scheduler.autoCancelOverduePendingAppointments();
    const afterFirst = await clientNotifications(clientUser.id);
    expect(afterFirst.length).toBe(1);

    await scheduler.autoCancelOverduePendingAppointments();
    const afterSecond = await clientNotifications(clientUser.id);
    expect(afterSecond.length).toBe(1);
    expect((await bookingRow(created.id)).status).toBe(BookingStatus.CANCELLED);
  }));

  // ═══════════════════════ BOOKING RESPONSES ══════════════════════════════

  // 20
  it('20. provider callers get staff {id, displayName, avatarUrl} and requestedStaffId (list + detail)', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna', 'Nala']);
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });

    const expectedStaff = { id: staff[0].id, displayName: 'Anna', avatarUrl: null };

    const detail = await getBooking(token, booking.id).expect(200);
    expect(detail.body.staff).toEqual(expectedStaff);
    expect(detail.body.requestedStaffId).toBeNull();

    const list = await listBookings(token, `?status=${BookingStatus.PENDING}`).expect(200);
    const row = (list.body.data as Array<Record<string, unknown>>).find(
      (b) => b.id === booking.id,
    ) as Record<string, unknown>;
    expect(row.staff).toEqual(expectedStaff);
    expect(row.requestedStaffId).toBeNull();
  }));

  // 21
  it('21. client sees staff only when chosen or confirmed; raw staffId is hidden otherwise', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna', 'Nala']);
    const date = WED();

    // A: PENDING, no choice → staff null and no raw ids.
    const a = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });
    const aRes = await getBooking(clientToken, a.id).expect(200);
    expect(aRes.body.staff).toBeNull();
    expect('staffId' in aRes.body).toBe(false);
    expect('requestedStaffId' in aRes.body).toBe(false);

    // B: PENDING but the client chose someone → staff is shown.
    const b = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '13:00',
      staffId: staff[0].id, requestedStaffId: staff[0].id,
    });
    const bRes = await getBooking(clientToken, b.id).expect(200);
    expect(bRes.body.staff).toEqual({ id: staff[0].id, displayName: 'Anna', avatarUrl: null });

    // C: CONFIRMED → staff is shown even without a client choice.
    const c = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '15:00', status: BookingStatus.CONFIRMED, staffId: staff[1].id,
    });
    const cRes = await getBooking(clientToken, c.id).expect(200);
    expect(cRes.body.staff).toEqual({ id: staff[1].id, displayName: 'Nala', avatarUrl: null });
  }));

  // 22
  it('22. existing keys stay unchanged for both callers and classic staff is null', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna']);
    const date = WED();
    const teamBooking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });

    const providerRes = await getBooking(token, teamBooking.id).expect(200);
    for (const key of PROVIDER_BOOKING_KEYS) expect(providerRes.body).toHaveProperty(key);
    expect(extraKeys(providerRes.body, PROVIDER_BOOKING_KEYS)).toEqual(['staff']);

    const providerList = await listBookings(token).expect(200);
    const listRow = (providerList.body.data as Array<Record<string, unknown>>)[0];
    for (const key of PROVIDER_BOOKING_KEYS) expect(listRow).toHaveProperty(key);
    expect(extraKeys(listRow, PROVIDER_BOOKING_KEYS)).toEqual(['staff']);

    const clientRes = await getBooking(clientToken, teamBooking.id).expect(200);
    for (const key of CLIENT_BOOKING_KEYS) expect(clientRes.body).toHaveProperty(key);
    expect(extraKeys(clientRes.body, CLIENT_BOOKING_KEYS)).toEqual(['staff']);
    expect(clientRes.body.staff).toBeNull();

    // Classic provider: staff is null for both callers.
    setMode('off');
    const classic = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER },
    });
    const { user: classicClient, token: classicClientToken } = await createTestClient(ctx.dataSource);
    const classicBooking = await directBooking({
      providerId: classic.provider.id, clientId: classicClient.id, services: [classic.services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: null,
    });
    const classicProviderRes = await getBooking(classic.token, classicBooking.id).expect(200);
    expect(classicProviderRes.body.staff).toBeNull();
    expect(extraKeys(classicProviderRes.body, PROVIDER_BOOKING_KEYS)).toEqual(['staff']);

    const classicClientRes = await getBooking(classicClientToken, classicBooking.id).expect(200);
    expect(classicClientRes.body.staff).toBeNull();
    expect(extraKeys(classicClientRes.body, CLIENT_BOOKING_KEYS)).toEqual(['staff']);
  }));

  // ═══════════════════════ CODERABBIT LEFTOVERS ═══════════════════════════

  // 23
  it('23. providerDayLockKey lower-cases the provider id (unit + HTTP with an upper-case providerId)', runTest(async () => {
    const staffConstants = require('../src/providers/staff-constants') as {
      providerDayLockKey: (providerId: string, date: string) => string;
    };
    expect(staffConstants.providerDayLockKey('ABC-DEF-123', '2026-05-04')).toBe(
      'abc-def-123|2026-05-04',
    );

    setMode('on');
    const { provider, services, staff } = await salonWithTeam(['Anna']);
    const { token } = await createTestClient(ctx.dataSource);
    const date = WED();

    const spy = jest.spyOn(staffConstants, 'providerDayLockKey');
    try {
      await request(ctx.app.getHttpServer())
        .post('/api/v1/bookings')
        .set('Authorization', `Bearer ${token}`)
        .send({
          providerId: provider.id.toUpperCase(),
          serviceIds: [services[0].id],
          scheduledDate: date,
          scheduledTime: '12:00',
          isMobile: false,
          staffId: staff[0].id,
        })
        .expect(201);

      const keys = spy.mock.results.map((r) => r.value as string);
      expect(keys.length).toBeGreaterThanOrEqual(1);
      expect(new Set(keys)).toEqual(new Set([`${provider.id}|${date}`]));
    } finally {
      spy.mockRestore();
    }
  }));

  // 24
  it('24. createBooking releases the QueryRunner before it builds the 409 alternatives (both write paths)', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const { token } = await createTestClient(ctx.dataSource);
    const staffService = ctx.module.get(StaffService);
    const bookingsService = ctx.module.get(BookingsService) as any;
    const originalDataSource = bookingsService.dataSource;

    const runOrderingCheck = async (useFallback: boolean, date: string) => {
      await directBooking({
        providerId: provider.id, clientId: clientUser.id, services: [services[0]],
        scheduledDate: date, scheduledTime: '12:00', status: BookingStatus.COMPLETED, staffId: staff[0].id,
      });

      const events: string[] = [];
      const altSpy = jest
        .spyOn(staffService, 'alternativesForTakenSlot')
        .mockImplementation(async () => {
          events.push('alternatives');
          return [];
        });

      const connection = useFallback ? bookingsService.bookingRepo.manager.connection : originalDataSource;
      const realCreate = connection.createQueryRunner.bind(connection);
      const qrSpy = jest
        .spyOn(connection, 'createQueryRunner')
        .mockImplementation((...args: any[]) => {
          const qr = realCreate(...args);
          const realStart = qr.startTransaction.bind(qr);
          const realRelease = qr.release.bind(qr);
          // HAI-16 §D.16: record `release` only for the runner that started the write
          // transaction, and only after its real release settled.
          let startedWriteTx = false;
          qr.startTransaction = async (...startArgs: any[]) => {
            const result = await realStart(...startArgs);
            startedWriteTx = true;
            return result;
          };
          qr.release = async () => {
            await realRelease();
            if (startedWriteTx) events.push('release');
          };
          return qr;
        });

      try {
        const res = await request(ctx.app.getHttpServer())
          .post('/api/v1/bookings')
          .set('Authorization', `Bearer ${token}`)
          .send({
            providerId: provider.id,
            serviceIds: [services[0].id],
            scheduledDate: date,
            scheduledTime: '12:00',
            isMobile: false,
            staffId: staff[0].id,
          })
          .expect(409);

        expect(res.body.errorCode).toBe('SLOT_TAKEN');
        expect(Array.isArray(res.body.alternatives)).toBe(true);

        const releaseIdx = events.indexOf('release');
        const alternativesIdx = events.indexOf('alternatives');
        expect(releaseIdx).toBeGreaterThanOrEqual(0);
        expect(alternativesIdx).toBeGreaterThanOrEqual(0);
        expect(releaseIdx).toBeLessThan(alternativesIdx);
      } finally {
        altSpy.mockRestore();
        qrSpy.mockRestore();
      }
    };

    try {
      // Transactional write path.
      await runOrderingCheck(false, WED());

      // Fallback write path (no DataSource): a second date so the slots do not clash.
      bookingsService.dataSource = undefined;
      await runOrderingCheck(true, THU());
    } finally {
      bookingsService.dataSource = originalDataSource;
    }
  }));

  // ══════════════════ HAI-15 REVIEW FIXES (added in t25) ═══════════════════

  // 25 — Fix 1: expiry must never overwrite an acceptance.
  it('25. HAI-15 fix 1: the expiry job never overwrites a booking accepted after the candidate list was read', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: WED(), scheduledTime: '11:00', staffId: staff[0].id,
    });
    await setExpiryClock(booking.id, new Date(Date.now() - 25 * 60 * 60 * 1000));

    // The job's candidate list is read while the booking is still PENDING.
    const stalePending = await ctx.dataSource.getRepository(Booking).findOneByOrFail({ id: booking.id });
    expect(stalePending.status).toBe(BookingStatus.PENDING);

    // The owner accepts it before the job's write step.
    await accept(token, booking.id).expect(200);
    expect((await bookingRow(booking.id)).status).toBe(BookingStatus.CONFIRMED);

    const beforeJob = (await clientNotifications(clientUser.id)).length;

    const scheduler = ctx.module.get(AppointmentSchedulerService);
    const schedulerRepo = (scheduler as any).bookingRepo as {
      find: (...args: any[]) => Promise<Booking[]>;
    };
    const findSpy = jest
      .spyOn(schedulerRepo, 'find')
      .mockResolvedValueOnce([stalePending] as Booking[]);
    try {
      await scheduler.autoCancelOverduePendingAppointments();
    } finally {
      findSpy.mockRestore();
    }

    // The acceptance survives and the client receives no "expired" push.
    expect((await bookingRow(booking.id)).status).toBe(BookingStatus.CONFIRMED);
    expect((await clientNotifications(clientUser.id)).length).toBe(beforeJob);
  }));

  // 26 — Fix 2: bulk complete reuses the single complete incl. its client push.
  it('26. HAI-15 fix 2: bulk complete reuses single complete and pushes for each completed booking', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna', 'Nala']);
    const date = WED();

    const b1 = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', status: BookingStatus.IN_PROGRESS, staffId: staff[0].id,
    });
    const b2 = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '13:00', status: BookingStatus.IN_PROGRESS, staffId: staff[1].id,
    });
    const confirmed = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '15:00', status: BookingStatus.CONFIRMED, staffId: staff[0].id,
    });
    const other = await createTestProvider(ctx.dataSource);
    const foreign = await directBooking({
      providerId: other.provider.id, clientId: clientUser.id, services: [other.services[0]],
      scheduledDate: date, scheduledTime: '16:00', status: BookingStatus.IN_PROGRESS, staffId: null,
    });

    const notifications = ctx.module.get(NotificationsService);
    const sendSpy = jest.spyOn(notifications, 'sendToUser');
    let results: Array<Record<string, unknown>> = [];
    let sentTypes: string[] = [];
    try {
      const res = await bulkComplete(token, [b1.id, b2.id, confirmed.id, foreign.id]).expect(200);
      results = res.body.results as Array<Record<string, unknown>>;
      sentTypes = sendSpy.mock.calls.map((c) => (c[0] as { type: string }).type);
    } finally {
      sendSpy.mockRestore();
    }

    const byId = (id: string) => results.find((r) => r.bookingId === id);
    expect(byId(b1.id)?.result).toBe('completed');
    expect(byId(b2.id)?.result).toBe('completed');
    expect(byId(confirmed.id)?.error).toBe('INVALID_STATUS');
    expect(byId(foreign.id)?.error).toBe('NOT_FOUND');

    expect((await bookingRow(b1.id)).status).toBe(BookingStatus.COMPLETED);
    expect((await bookingRow(b2.id)).status).toBe(BookingStatus.COMPLETED);
    expect((await bookingRow(confirmed.id)).status).toBe(BookingStatus.CONFIRMED);
    expect((await bookingRow(foreign.id)).status).toBe(BookingStatus.IN_PROGRESS);

    // The single complete sends one booking_completed push per completed booking.
    expect(sentTypes.filter((t) => t === 'booking_completed')).toHaveLength(2);
  }));

  // 27 — Fix 4: reassign to the current person is a no-op.
  it('27. HAI-15 fix 4: reassigning to the current person does not push the client', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna', 'Nala']);
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: WED(), scheduledTime: '11:00', status: BookingStatus.CONFIRMED, staffId: staff[0].id,
    });

    const notifications = ctx.module.get(NotificationsService);
    const sendSpy = jest.spyOn(notifications, 'sendToUser');
    let sentTypes: string[] = [];
    try {
      const res = await reassign(token, booking.id, { staffId: staff[0].id }).expect(200);
      expect(res.body.staff.id).toBe(staff[0].id);
      sentTypes = sendSpy.mock.calls.map((c) => (c[0] as { type: string }).type);
    } finally {
      sendSpy.mockRestore();
    }

    expect(sentTypes).toHaveLength(0);
    expect((await bookingRow(booking.id)).staffId).toBe(staff[0].id);
  }));

  // 28 — Fix 4: status is checked inside the lock.
  it('28. HAI-15 fix 4: a booking cancelled right before the lock gives 409 and is not reassigned', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna', 'Nala']);
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: WED(), scheduledTime: '11:00', status: BookingStatus.CONFIRMED, staffId: staff[0].id,
    });

    const bookingsService = ctx.module.get(BookingsService) as any;
    const realLock = bookingsService.runWithProviderDayLock.bind(bookingsService);
    const lockSpy = jest
      .spyOn(bookingsService, 'runWithProviderDayLock')
      .mockImplementation(async (providerId: string, date: string, work: any) => {
        // Another request cancels the booking after the outer read but before the lock.
        await ctx.dataSource
          .getRepository(Booking)
          .update(booking.id, {
            status: BookingStatus.CANCELLED,
            cancelledBy: CancelledBy.CLIENT,
            cancelledAt: new Date(),
          });
        return realLock(providerId, date, work);
      });
    try {
      await reassign(token, booking.id, { staffId: staff[1].id }).expect(409);
    } finally {
      lockSpy.mockRestore();
    }

    const row = await bookingRow(booking.id);
    expect(row.status).toBe(BookingStatus.CANCELLED);
    expect(row.staffId).toBe(staff[0].id);
  }));

  // 29 — Fix 3 / §C.10: the owner complete route throttles per user (deterministic).
  it('29. HAI-15 fix 3 / HAI-16 C10: the owner complete route allows 30 calls per user, the 31st is 429', runTest(async () => {
    setMode('on');
    const { token } = await salonWithTeam(['Anna']);
    const unknownId = '00000000-0000-4000-8000-000000000000';

    // Same user, 30 sequential calls inside one 60 s @Throttle window → all succeed.
    const allowed: number[] = [];
    for (let i = 0; i < 30; i++) {
      const res = await bulkComplete(token, [unknownId]);
      allowed.push(res.status);
    }
    // The 31st exceeds the route's limit.
    const overflow = await bulkComplete(token, [unknownId]);

    expect(allowed.every((s) => s === 200)).toBe(true);
    expect(overflow.status).toBe(429);
  }));

  // ══════════════════ HAI-16 REVIEW FIXES (added in t25) ══════════════════

  // 30 — §A.1/§A.2: reassign after a concurrent day move checks the new slot.
  it('30. HAI-16 A1: reassign after a concurrent day move checks the new slot', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna', 'Nala']);
    const d1 = WED();
    const d2 = THU();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: d1, scheduledTime: '11:00', staffId: staff[0].id,
    });
    // Nala (the target) is free on the old day but on absence on the new day.
    await addAbsence(provider.id, staff[1].id, d2);

    const spy = raceBeforeLock(async () => {
      await ctx.dataSource.getRepository(Booking).update(booking.id, { scheduledDate: d2 });
    });
    try {
      const res = await reassign(token, booking.id, { staffId: staff[1].id });
      expect(res.status).toBe(409);
      expect(res.body.errorCode).toBe('STAFF_NOT_AVAILABLE');
    } finally {
      spy.mockRestore();
    }
    expect((await bookingRow(booking.id)).staffId).toBe(staff[0].id);
  }));

  // 31 — §A.3: accept without override keeps a person set by a concurrent reassignment.
  it('31. HAI-16 A3: accept without staffId keeps a person assigned by a concurrent reassignment', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna', 'Nala']);
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: WED(), scheduledTime: '11:00', staffId: staff[0].id,
    });

    const spy = raceBeforeLock(async () => {
      await ctx.dataSource.getRepository(Booking).update(booking.id, { staffId: staff[1].id });
    });
    try {
      await accept(token, booking.id).expect(200);
    } finally {
      spy.mockRestore();
    }

    const row = await bookingRow(booking.id);
    expect(row.status).toBe(BookingStatus.CONFIRMED);
    expect(row.staffId).toBe(staff[1].id);
  }));

  // 32 — §A.1: reschedule after a concurrent reassignment checks the new person.
  it('32. HAI-16 A1: reschedule after a concurrent reassignment checks the new person', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna', 'Nala']);
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });
    // Nala (the newly assigned person) is busy at the new slot; Anna is free there.
    await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '14:00', staffId: staff[1].id,
    });

    const spy = raceBeforeLock(async () => {
      await ctx.dataSource.getRepository(Booking).update(booking.id, { staffId: staff[1].id });
    });
    try {
      const res = await reschedule(clientToken, booking.id, {
        scheduledDate: date, scheduledTime: '14:00',
      });
      expect(res.status).toBe(409);
      expect(res.body.errorCode).toBe('STAFF_NOT_AVAILABLE');
    } finally {
      spy.mockRestore();
    }
    expect((await bookingRow(booking.id)).scheduledTime.startsWith('11:00')).toBe(true);
  }));

  // 33 — §A.3: a second accept that loses the race must not push a second confirmation.
  it('33. HAI-16 A3: a second accept that loses the race sends no second booking_confirmed push', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna', 'Nala']);
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: WED(), scheduledTime: '11:00', staffId: staff[0].id,
    });

    const notifications = ctx.module.get(NotificationsService);
    const sendSpy = jest.spyOn(notifications, 'sendToUser');
    // The outer read of THIS request sees PENDING; a competing accept wins before the lock.
    const spy = raceBeforeLock(async () => {
      await ctx.dataSource.getRepository(Booking).update(booking.id, { status: BookingStatus.CONFIRMED });
    });
    let sentTypes: string[] = [];
    try {
      await accept(token, booking.id).expect(200);
      sentTypes = sendSpy.mock.calls.map((c) => (c[0] as { type: string }).type);
    } finally {
      spy.mockRestore();
      sendSpy.mockRestore();
    }

    expect(sentTypes.filter((t) => t === 'booking_confirmed')).toHaveLength(0);
    expect((await bookingRow(booking.id)).status).toBe(BookingStatus.CONFIRMED);
  }));

  // 34 — §A.5: a 23505 on the staff slot index during reschedule is a 409, not a 500.
  it('34. HAI-16 A5: a 23505 on the staff slot index during reschedule becomes 409 STAFF_NOT_AVAILABLE', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna', 'Nala']);
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });
    // Anna already booked at 14:00 → the unique staff slot index rejects the move.
    await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '14:00', staffId: staff[0].id,
    });

    const staffService = ctx.module.get(StaffService);
    const freeSpy = jest
      .spyOn(staffService, 'isStaffFreeForBooking')
      .mockResolvedValue({ teamMode: true, eligible: true, free: true } as any);
    try {
      const res = await reschedule(clientToken, booking.id, {
        scheduledDate: date, scheduledTime: '14:00',
      });
      expect(res.status).toBe(409);
      expect(res.body.errorCode).toBe('STAFF_NOT_AVAILABLE');
    } finally {
      freeSpy.mockRestore();
    }
    expect((await bookingRow(booking.id)).scheduledTime.startsWith('11:00')).toBe(true);
  }));

  // 35 — §B.7: a reschedule restarts the team expiry clock.
  it('35. HAI-16 B7: rescheduling a stale booking restarts the 24 h expiry clock', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna']);
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: addDaysLocal(getBerlinToday(), 3), scheduledTime: '11:00',
      status: BookingStatus.CONFIRMED, staffId: staff[0].id,
    });
    // Created three days ago: without a restart the request would be long expired.
    await setExpiryClock(booking.id, new Date(Date.now() - 3 * 24 * 60 * 60 * 1000));

    await reschedule(clientToken, booking.id, { scheduledDate: WED(), scheduledTime: '12:00' }).expect(200);
    expect((await bookingRow(booking.id)).status).toBe(BookingStatus.PENDING);

    const scheduler = ctx.module.get(AppointmentSchedulerService);
    await scheduler.autoCancelOverduePendingAppointments();

    const row = await bookingRow(booking.id);
    expect(row.status).toBe(BookingStatus.PENDING);
    expect(row.pendingSince).not.toBeNull();
  }));

  // 36 — §B.8: expiry first → accept gives 400, exactly one expired push.
  it('36. HAI-16 B8: expiry before accept → accept 400, one expired push, stays CANCELLED', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: WED(), scheduledTime: '11:00', staffId: staff[0].id,
    });
    await setExpiryClock(booking.id, new Date(Date.now() - 25 * 60 * 60 * 1000));

    const scheduler = ctx.module.get(AppointmentSchedulerService);
    await scheduler.autoCancelOverduePendingAppointments();

    const expired = (await clientNotifications(clientUser.id)).filter((n) => n.type === 'booking_expired');
    expect(expired).toHaveLength(1);
    expect((await bookingRow(booking.id)).status).toBe(BookingStatus.CANCELLED);

    await accept(token, booking.id).expect(400);

    expect((await bookingRow(booking.id)).status).toBe(BookingStatus.CANCELLED);
    expect(
      (await clientNotifications(clientUser.id)).filter((n) => n.type === 'booking_expired'),
    ).toHaveLength(1);
  }));

  // 37 — §B.9: a team booking starting exactly at the current minute expires that run.
  it('37. HAI-16 B9: a team booking starting at the current minute expires on that run', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const now = new Date();
    const minutes = getBerlinNowMinutes(now);
    const hh = Math.floor(minutes / 60).toString().padStart(2, '0');
    const mm = (minutes % 60).toString().padStart(2, '0');
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: getBerlinToday(now), scheduledTime: `${hh}:${mm}`, staffId: staff[0].id,
    });

    const scheduler = ctx.module.get(AppointmentSchedulerService);
    await scheduler.autoCancelOverduePendingAppointments();

    const row = await bookingRow(booking.id);
    expect(row.status).toBe(BookingStatus.CANCELLED);
    expect(row.cancellationReason).toContain('abgelaufen');
  }));

  // 38 — §C.11: cap 50 and de-duplicate.
  it('38. HAI-16 C11: bulk complete caps ids at 50 and de-duplicates', runTest(async () => {
    setMode('on');
    const { token, provider, services, staff, clientUser } = await salonWithTeam(['Anna']);
    const date = WED();

    const tooMany = Array.from(
      { length: 51 },
      (_, i) => `00000000-0000-4000-8000-${(i + 1).toString().padStart(12, '0')}`,
    );
    await bulkComplete(token, tooMany).expect(400);

    const b1 = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', status: BookingStatus.IN_PROGRESS, staffId: staff[0].id,
    });
    const res = await bulkComplete(token, [b1.id, b1.id, b1.id]).expect(200);
    const results = res.body.results as Array<Record<string, unknown>>;
    expect(results).toHaveLength(1);
    expect(results[0].result).toBe('completed');
  }));

  // 39 — §C.12: a non-string entry is rejected by @IsUUID with 400, never a 500.
  it('39. HAI-16 C12: a non-string bookingId is rejected with 400, not 500', runTest(async () => {
    setMode('on');
    const { token } = await salonWithTeam(['Anna']);
    const valid = '00000000-0000-4000-8000-000000000000';
    await bulkComplete(token, [valid, 5] as unknown as string[]).expect(400);
  }));

  // ══════════════════ HAI-17: the new-day lock on a move (added in t25) ═══════

  const staffConstantsModule = () =>
    require('../src/providers/staff-constants') as {
      providerDayLockKey: (providerId: string, date: string) => string;
    };

  // 40 (a) — a cross-day move takes BOTH day locks (old + new), sorted, before the slot check.
  it('40. HAI-17: a cross-day reschedule takes the old-day AND new-day locks, sorted, before the slot check', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna']);
    const oldDate = WED();
    const newDate = THU();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: oldDate, scheduledTime: '11:00', staffId: staff[0].id,
    });

    const events: string[] = [];
    const staffConstants = staffConstantsModule();
    const realKey = staffConstants.providerDayLockKey;
    const keySpy = jest
      .spyOn(staffConstants, 'providerDayLockKey')
      .mockImplementation((providerId: string, date: string) => {
        if (providerId.toLowerCase() === provider.id.toLowerCase()) events.push(`lock:${date}`);
        return realKey(providerId, date);
      });
    const staffService = ctx.module.get(StaffService);
    const realFree = staffService.isStaffFreeForBooking.bind(staffService);
    const freeSpy = jest
      .spyOn(staffService, 'isStaffFreeForBooking')
      .mockImplementation(async (...args: any[]) => {
        events.push('slot-check');
        return realFree(...(args as Parameters<typeof realFree>));
      });
    try {
      await reschedule(clientToken, booking.id, {
        scheduledDate: newDate, scheduledTime: '12:00',
      }).expect(200);
    } finally {
      keySpy.mockRestore();
      freeSpy.mockRestore();
    }

    // Both day locks for this provider, in sorted order, and both before the slot check.
    expect(events.filter((e) => e.startsWith('lock:'))).toEqual(
      [...new Set([oldDate, newDate])].sort().map((d) => `lock:${d}`),
    );
    const slotIdx = events.indexOf('slot-check');
    expect(slotIdx).toBeGreaterThanOrEqual(0);
    const lastLockIdx = Math.max(
      ...events.map((e, i) => (e.startsWith('lock:') ? i : -1)),
    );
    expect(lastLockIdx).toBeLessThan(slotIdx);
    expect(lastLockIdx).toBeGreaterThanOrEqual(0);
  }));

  // 41 (b) — the new-day lock is held WHILE the new slot is checked (no double booking).
  it('41. HAI-17: the reschedule holds the new-day provider-day lock during the slot check (no double booking)', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna']);
    const oldDate = WED();
    const newDate = THU();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: oldDate, scheduledTime: '11:00', staffId: staff[0].id,
    });

    const newDayKey = staffConstantsModule().providerDayLockKey(provider.id, newDate);
    const staffService = ctx.module.get(StaffService);
    const realFree = staffService.isStaffFreeForBooking.bind(staffService);
    let newDayLockHeldDuringCheck: boolean | null = null;
    const freeSpy = jest
      .spyOn(staffService, 'isStaffFreeForBooking')
      .mockImplementation(async (...args: any[]) => {
        if (newDayLockHeldDuringCheck === null) {
          // A concurrent create on the new day would take this exact lock. Probe it from
          // a separate connection while the check runs: a held lock means the create waits.
          const probe = ctx.dataSource.createQueryRunner();
          await probe.connect();
          try {
            const rows = await probe.query(
              'SELECT pg_try_advisory_xact_lock(hashtext($1::text)) AS ok',
              [newDayKey],
            );
            newDayLockHeldDuringCheck = rows[0].ok === false;
          } finally {
            await probe.release();
          }
        }
        return realFree(...(args as Parameters<typeof realFree>));
      });
    try {
      await reschedule(clientToken, booking.id, {
        scheduledDate: newDate, scheduledTime: '12:00',
      }).expect(200);
    } finally {
      freeSpy.mockRestore();
    }

    expect(newDayLockHeldDuringCheck).toBe(true);
    // The move kept exactly one booking for this person on the new day.
    const onNewDay = await ctx.dataSource.getRepository(Booking).find({
      where: { providerId: provider.id, staffId: staff[0].id, scheduledDate: newDate },
    });
    expect(onNewDay).toHaveLength(1);
    expect(onNewDay[0].id).toBe(booking.id);
  }));

  // 42 (c) — a same-day move takes exactly one lock and still works.
  it('42. HAI-17: a same-day reschedule takes a single lock and still works', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna']);
    const date = WED();
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: date, scheduledTime: '11:00', staffId: staff[0].id,
    });

    const staffConstants = staffConstantsModule();
    const spy = jest.spyOn(staffConstants, 'providerDayLockKey');
    let keysForProvider: string[] = [];
    try {
      await reschedule(clientToken, booking.id, {
        scheduledDate: date, scheduledTime: '14:00',
      }).expect(200);
      // Read the recorded keys BEFORE `mockRestore()` (which clears them).
      keysForProvider = spy.mock.results
        .map((r) => r.value as string)
        .filter((k) => k.startsWith(`${provider.id}|`));
    } finally {
      spy.mockRestore();
    }

    expect(keysForProvider).toEqual([`${provider.id}|${date}`]);
    expect((await bookingRow(booking.id)).scheduledTime.startsWith('14:00')).toBe(true);
  }));

  // 43 (d) — the row moved before the lock → retry once → 409 BOOKING_CHANGED if it moved again.
  it('43. HAI-17: a booking that moved meanwhile retries once and then 409 BOOKING_CHANGED', runTest(async () => {
    setMode('on');
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna']);
    const start = WED();
    const target = FRI();
    const move1 = THU();
    const move2 = addDaysLocal(THU(), 7);
    expect(new Set([start, target, move1, move2]).size).toBe(4);
    const booking = await directBooking({
      providerId: provider.id, clientId: clientUser.id, services: [services[0]],
      scheduledDate: start, scheduledTime: '11:00', staffId: staff[0].id,
    });

    const bookingsService = ctx.module.get(BookingsService) as any;
    const realLocks = bookingsService.runWithProviderDayLocks.bind(bookingsService);
    let call = 0;
    const spy = jest
      .spyOn(bookingsService, 'runWithProviderDayLocks')
      .mockImplementation(async (providerId: string, dates: string[], work: any) => {
        call += 1;
        // The row is moved again before each lock attempt: attempt 1 (read `start`) sees
        // `move1`, attempt 2 (read `move1`) sees `move2` → no third attempt.
        const movedTo = call === 1 ? move1 : move2;
        await ctx.dataSource.getRepository(Booking).update(booking.id, { scheduledDate: movedTo });
        return realLocks(providerId, dates, work);
      });
    let status = 0;
    let errorCode: string | undefined;
    try {
      const res = await reschedule(clientToken, booking.id, {
        scheduledDate: target, scheduledTime: '12:00',
      });
      status = res.status;
      errorCode = res.body.errorCode;
    } finally {
      spy.mockRestore();
    }

    expect(call).toBe(2);
    expect(status).toBe(409);
    expect(errorCode).toBe('BOOKING_CHANGED');
    expect((await bookingRow(booking.id)).scheduledDate).toBe(move2);
  }));
});
