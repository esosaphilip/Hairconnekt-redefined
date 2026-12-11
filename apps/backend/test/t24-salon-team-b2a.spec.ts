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
import { Provider, ProviderType, ProviderStatus } from '../src/entities/provider.entity';
import { AvailabilitySchedule } from '../src/entities/availability-schedule.entity';
import { Service } from '../src/entities/service.entity';
import { Staff } from '../src/entities/staff.entity';
import { StaffSchedule } from '../src/entities/staff-schedule.entity';
import { TimeBlock } from '../src/entities/time-block.entity';
import { Booking, BookingStatus } from '../src/entities/booking.entity';
import { PUBLIC_PROVIDER_PROFILE_KEYS } from '../src/providers/public-provider';
import { BookingsService } from '../src/bookings/bookings.service';
import { StaffService } from '../src/providers/staff.service';
import { getBerlinToday } from '../src/common/utils/berlin-time.util';

/** Fix HAI-12 #10: deterministic, collision-free booking numbers (no random suffix). */
let directBookingSeq = 0;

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

/** Grid of HH:mm strings for a classic/team slot day, step minutes apart. */
function gridTimes(openMinutes: number, closeMinutes: number, step: number): string[] {
  const out: string[] = [];
  for (let m = openMinutes; m < closeMinutes; m += step) {
    const h = Math.floor(m / 60).toString().padStart(2, '0');
    const mm = (m % 60).toString().padStart(2, '0');
    out.push(`${h}:${mm}`);
  }
  return out;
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

describe('T24: Salon & Barbershop B2a — availability engine, team slots, staff list, public team, booking create', () => {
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

  // ── fixtures ──────────────────────────────────────────────────────────────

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

  const addSalonAllDayBlock = async (providerId: string, date: string) => {
    const repo = ctx.dataSource.getRepository(TimeBlock);
    return repo.save(
      repo.create({
        providerId,
        staffId: null,
        startDate: date,
        endDate: date,
        isAllDay: true,
        reason: 'Pause',
      }),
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

  const getSlots = (providerId: string, date: string, extra = '') =>
    request(ctx.app.getHttpServer()).get(
      `/api/v1/providers/${providerId}/slots?date=${date}${extra}`,
    );

  const postBooking = (token: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const postAbsence = (token: string, staffId: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .post(`/api/v1/providers/me/staff/${staffId}/absences`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const availableTimes = (slots: Array<{ time: string; available: boolean }>) =>
    slots.filter((s) => s.available).map((s) => s.time);

  const slotAt = (slots: Array<{ time: string; available: boolean }>, time: string) =>
    slots.find((s) => s.time === time);

  /**
   * HAI-14 (rule 21): clients no longer receive the raw `staffId`, so the auto-picked /
   * assigned person is verified on the stored booking row.
   */
  const bookingRow = (id: string) =>
    ctx.dataSource.getRepository(Booking).findOneByOrFail({ id });

  // ═══════════════════════════ CLASSIC MODE ═══════════════════════════════

  // 1
  it('1. classic: GET /slots with no new params returns exactly the classic body', runTest(async () => {
    setMode('off');
    const { provider } = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER, bufferMinutes: 0 },
    });
    await setSalonHours(provider.id, [0, 1, 2, 3, 4, 5, 6], '10:00', '18:00');

    const date = WED();
    const res = await getSlots(provider.id, date).expect(200);

    const expected = {
      date,
      providerId: provider.id,
      slots: gridTimes(10 * 60, 18 * 60, 30).map((time) => ({
        time,
        startTime: time,
        available: true,
        isAvailable: true,
      })),
    };
    expect(res.body).toEqual(expected);
  }));

  // 2
  it('2. classic + serviceIds: a 5 h service is not offered later than 13:00, grid step stays 30', runTest(async () => {
    setMode('off');
    const { provider, services } = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER, bufferMinutes: 0 },
    });
    await setSalonHours(provider.id, [0, 1, 2, 3, 4, 5, 6], '10:00', '18:00');
    const long = await addService(provider.id, services[0].categoryId, '5h Style', 300);

    const res = await getSlots(provider.id, WED(), `&serviceIds=${long.id}`).expect(200);
    const times = res.body.slots.map((s: { time: string }) => s.time);

    // Grid step unchanged (30 min), starts at salon opening.
    expect(times[0]).toBe('10:00');
    expect(times[1]).toBe('10:30');
    expect(times).toContain('13:00');

    // Nothing after 13:00 may be offered (a 5 h service must end by 18:00).
    for (const slot of res.body.slots as Array<{ time: string; available: boolean }>) {
      if (slot.time > '13:00') {
        expect(slot.available).toBe(false);
      }
    }
    expect(slotAt(res.body.slots, '13:00')!.available).toBe(true);
    expect(slotAt(res.body.slots, '13:30')!.available).toBe(false);
  }));

  // 3
  it('3. classic booking create without staffId stores staffId NULL', runTest(async () => {
    setMode('off');
    const { provider, services } = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER },
    });
    const { token } = await createTestClient(ctx.dataSource);

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);

    expect(res.body.booking.staffId ?? null).toBeNull();
    const row = await ctx.dataSource
      .getRepository(Booking)
      .findOneByOrFail({ id: res.body.booking.id });
    expect(row.staffId).toBeNull();
    expect(row.requestedStaffId).toBeNull();
  }));

  // 4
  it('4. switch on but provider type freelancer with staff rows stays classic', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER, bufferMinutes: 0 },
    });
    await setSalonHours(provider.id, [0, 1, 2, 3, 4, 5, 6], '10:00', '18:00');
    const staff = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });

    const res = await getSlots(provider.id, WED(), `&staffId=${staff.id}`).expect(200);
    // Classic grid 10:00–17:30, all available, staffId ignored.
    expect(res.body.slots.map((s: { time: string }) => s.time)).toEqual(
      gridTimes(10 * 60, 18 * 60, 30),
    );
    expect(availableTimes(res.body.slots).length).toBe(
      gridTimes(10 * 60, 18 * 60, 30).length,
    );

    const { token } = await createTestClient(ctx.dataSource);
    const created = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
      staffId: staff.id,
    }).expect(201);
    const row = await ctx.dataSource
      .getRepository(Booking)
      .findOneByOrFail({ id: created.body.booking.id });
    expect(row.staffId).toBeNull();
    // HAI-13 Fix 1: a classic provider must never persist a `requestedStaffId`.
    expect(row.requestedStaffId).toBeNull();
  }));

  // 5
  it('5. switch off with a salon that has staff: everything classic, /staff [], profile teamMode false', runTest(async () => {
    setMode('off');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });

    const staffRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/staff`)
      .expect(200);
    expect(staffRes.body).toEqual([]);

    const profileRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}`)
      .expect(200);
    expect(profileRes.body.teamMode).toBe(false);
    expect(profileRes.body.team).toEqual([]);

    const slotsRes = await getSlots(provider.id, WED()).expect(200);
    expect(availableTimes(slotsRes.body.slots).length).toBeGreaterThan(0);
  }));

  // ═══════════════════════════ TEAM MODE ═════════════════════════════════

  // 6
  it("6. team slots with staffId: person's hours, 30-min grid, buffer counted on both sides", runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, {
      displayName: 'Anna',
      services: [services[0]],
      openDays: MON_SAT,
      open: '10:00',
      close: '18:00',
    });

    const res = await getSlots(provider.id, WED(), `&staffId=${anna.id}`).expect(200);
    expect(res.body.slots.map((s: { time: string }) => s.time)).toEqual(
      gridTimes(10 * 60, 18 * 60, 30),
    );

    // Add a buffer + one booking: the buffer sits after the booking, the grid stays 30.
    await setBuffer(provider.id, 15);
    const { user: client } = await createTestClient(ctx.dataSource);
    await directBooking({
      providerId: provider.id,
      clientId: client.id,
      services: [services[0]],
      scheduledDate: WED(),
      scheduledTime: '12:00',
      staffId: anna.id,
    });

    const res2 = await getSlots(provider.id, WED(), `&staffId=${anna.id}`).expect(200);
    expect(res2.body.slots.map((s: { time: string }) => s.time)).toEqual(
      gridTimes(10 * 60, 18 * 60, 30),
    );
    expect(slotAt(res2.body.slots, '12:00')!.available).toBe(false);
    expect(slotAt(res2.body.slots, '13:00')!.available).toBe(false);
    expect(slotAt(res2.body.slots, '13:30')!.available).toBe(true);
    // Fix 3 (HAI-11): the new appointment occupies [m, m + 30 + 15). The booking at
    // 12:00 occupies [12:00, 13:15). 11:30 → [11:30, 12:15) overlaps → not free;
    // 11:00 → [11:00, 11:45) still fits before 12:00.
    expect(slotAt(res2.body.slots, '11:30')!.available).toBe(false);
    expect(slotAt(res2.body.slots, '11:00')!.available).toBe(true);
  }));

  // 7
  it('7. a 5 h service fits only inside the person hours AND salon hours', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    // HAI-12 #2: the 5 h service must exist before the person and be offered by her —
    // a `staffId` no longer bypasses the eligibility filter.
    const long = await addService(provider.id, services[0].categoryId, '5h Style', 300);
    // Person starts earlier than the salon: the salon opening wins.
    const anna = await makeStaff(provider, {
      displayName: 'Anna',
      services: [long],
      openDays: MON_SAT,
      open: '09:00',
      close: '18:00',
    });

    const res = await getSlots(provider.id, WED(), `&staffId=${anna.id}&serviceIds=${long.id}`).expect(200);
    const offered = availableTimes(res.body.slots);

    expect(offered).toContain('10:00'); // salon opening, not 09:00
    expect(offered).toContain('13:00'); // 13:00 + 5 h = 18:00
    expect(offered).not.toContain('13:30');
    expect(offered.every((t) => t >= '10:00' && t <= '13:00')).toBe(true);
  }));

  // 8
  it("8. that person's full-day absence gives no slots; another person's absence has no effect", runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const nala = await makeStaff(provider, { displayName: 'Nala', services: [services[0]] });

    await addAbsence(provider.id, nala.id, WED());

    const annaRes = await getSlots(provider.id, WED(), `&staffId=${anna.id}`).expect(200);
    expect(availableTimes(annaRes.body.slots).length).toBeGreaterThan(0);

    await addAbsence(provider.id, anna.id, WED());
    const annaRes2 = await getSlots(provider.id, WED(), `&staffId=${anna.id}`).expect(200);
    expect(availableTimes(annaRes2.body.slots).length).toBe(0);
  }));

  // 9
  it('9. a provider-wide block gives no slots for anyone', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    await makeStaff(provider, { displayName: 'Nala', services: [services[0]] });

    await addSalonAllDayBlock(provider.id, WED());

    const anyRes = await getSlots(provider.id, WED()).expect(200);
    expect(availableTimes(anyRes.body.slots).length).toBe(0);

    const annaRes = await getSlots(provider.id, WED(), `&staffId=${anna.id}`).expect(200);
    expect(availableTimes(annaRes.body.slots).length).toBe(0);
  }));

  // 10
  it('10. PENDING/CONFIRMED/IN_PROGRESS block that person; CANCELLED/COMPLETED do not', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const { user: client } = await createTestClient(ctx.dataSource);

    const date = WED();
    await directBooking({ providerId: provider.id, clientId: client.id, services: [services[0]], scheduledDate: date, scheduledTime: '10:00', status: BookingStatus.PENDING, staffId: anna.id });
    await directBooking({ providerId: provider.id, clientId: client.id, services: [services[0]], scheduledDate: date, scheduledTime: '12:00', status: BookingStatus.CONFIRMED, staffId: anna.id });
    await directBooking({ providerId: provider.id, clientId: client.id, services: [services[0]], scheduledDate: date, scheduledTime: '14:00', status: BookingStatus.IN_PROGRESS, staffId: anna.id });
    await directBooking({ providerId: provider.id, clientId: client.id, services: [services[0]], scheduledDate: date, scheduledTime: '15:00', status: BookingStatus.COMPLETED, staffId: anna.id });
    await directBooking({ providerId: provider.id, clientId: client.id, services: [services[0]], scheduledDate: date, scheduledTime: '16:00', status: BookingStatus.CANCELLED, staffId: anna.id });

    const res = await getSlots(provider.id, date, `&staffId=${anna.id}`).expect(200);
    expect(slotAt(res.body.slots, '10:00')!.available).toBe(false);
    expect(slotAt(res.body.slots, '12:00')!.available).toBe(false);
    expect(slotAt(res.body.slots, '14:00')!.available).toBe(false);
    expect(slotAt(res.body.slots, '15:00')!.available).toBe(true);
    expect(slotAt(res.body.slots, '16:00')!.available).toBe(true);
  }));

  // 11
  it('11. two people can be booked at the same time', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const amaka = await makeStaff(provider, { displayName: 'Amaka', services: [services[0]] });
    const nala = await makeStaff(provider, { displayName: 'Nala', services: [services[0]] });
    const { token: t1 } = await createTestClient(ctx.dataSource);
    const { token: t2 } = await createTestClient(ctx.dataSource);

    const base = {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '12:00',
      isMobile: false,
    };
    await postBooking(t1, { ...base, staffId: amaka.id }).expect(201);
    await postBooking(t2, { ...base, staffId: nala.id }).expect(201);
  }));

  // 12
  it('12. the same person twice at an overlapping time gives 409 SLOT_TAKEN with alternatives', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const { token: t1 } = await createTestClient(ctx.dataSource);
    const { token: t2 } = await createTestClient(ctx.dataSource);

    const date = WED();
    await postBooking(t1, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: date,
      scheduledTime: '12:00',
      isMobile: false,
      staffId: anna.id,
    }).expect(201);

    const conflict = await postBooking(t2, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: date,
      scheduledTime: '12:30',
      isMobile: false,
      staffId: anna.id,
    }).expect(409);

    expect(conflict.body.errorCode).toBe('SLOT_TAKEN');
    expect(Array.isArray(conflict.body.alternatives)).toBe(true);
    expect(conflict.body.alternatives.length).toBeGreaterThan(0);
    expect(conflict.body.alternatives.length).toBeLessThanOrEqual(3);
    for (const alt of conflict.body.alternatives) {
      expect(typeof alt.date).toBe('string');
      expect(typeof alt.time).toBe('string');
    }
  }));

  // 13
  it('13. slots without staffId are the union over candidates that offer all services', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const s1 = services[0];
    const s2 = await addService(provider.id, s1.categoryId, 'Extra', 60);
    // Amaka works mornings only and offers s1; Nala works afternoons and offers s1+s2.
    await makeStaff(provider, { displayName: 'Amaka', services: [s1], openDays: MON_SAT, open: '10:00', close: '12:00' });
    await makeStaff(provider, { displayName: 'Nala', services: [s1, s2], openDays: MON_SAT, open: '12:00', close: '18:00' });

    const union = await getSlots(provider.id, WED(), `&serviceIds=${s1.id}`).expect(200);
    const unionTimes = availableTimes(union.body.slots);
    expect(unionTimes[0]).toBe('10:00');
    expect(unionTimes).toContain('12:00');

    const both = await getSlots(provider.id, WED(), `&serviceIds=${s1.id},${s2.id}`).expect(200);
    const bothTimes = availableTimes(both.body.slots);
    expect(bothTimes[0]).toBe('12:00'); // Amaka does not offer s2
    expect(bothTimes).not.toContain('10:00');
  }));

  // 14
  it('14. an old staffId-NULL booking blocks the owner entry if one exists, otherwise every person', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const owner = await makeStaff(provider, { displayName: 'Inhaberin', services: [services[0]], isOwner: true });
    const nala = await makeStaff(provider, { displayName: 'Nala', services: [services[0]] });
    const { user: client } = await createTestClient(ctx.dataSource);
    const date = WED();

    await directBooking({ providerId: provider.id, clientId: client.id, services: [services[0]], scheduledDate: date, scheduledTime: '12:00', staffId: null });

    const ownerRes = await getSlots(provider.id, date, `&staffId=${owner.id}`).expect(200);
    expect(slotAt(ownerRes.body.slots, '12:00')!.available).toBe(false);

    const nalaRes = await getSlots(provider.id, date, `&staffId=${nala.id}`).expect(200);
    expect(slotAt(nalaRes.body.slots, '12:00')!.available).toBe(true);

    // Without an owner entry the NULL booking blocks every person.
    const other = await createTestProvider(ctx.dataSource);
    await setSalonHours(other.provider.id, MON_SAT, '10:00', '18:00');
    const solo = await makeStaff(other.provider, { displayName: 'Solo', services: [other.services[0]] });
    await directBooking({ providerId: other.provider.id, clientId: client.id, services: [other.services[0]], scheduledDate: date, scheduledTime: '12:00', staffId: null });
    const soloRes = await getSlots(other.provider.id, date, `&staffId=${solo.id}`).expect(200);
    expect(slotAt(soloRes.body.slots, '12:00')!.available).toBe(false);
  }));

  // 15 — auto-pick order, one test per tie-breaker
  it('15a. auto-pick: fewest PENDING+CONFIRMED bookings that day wins', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const busy = await makeStaff(provider, { displayName: 'Busy', services: [services[0]], sortOrder: 0 });
    const free = await makeStaff(provider, { displayName: 'Free', services: [services[0]], sortOrder: 1 });
    const { user: client } = await createTestClient(ctx.dataSource);
    const { token } = await createTestClient(ctx.dataSource);
    await directBooking({ providerId: provider.id, clientId: client.id, services: [services[0]], scheduledDate: WED(), scheduledTime: '11:00', status: BookingStatus.CONFIRMED, staffId: busy.id });

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '15:00',
      isMobile: false,
    }).expect(201);
    expect((await bookingRow(res.body.booking.id)).staffId).toBe(free.id);
  }));

  it('15b. auto-pick: fewest booked minutes that day wins', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const s1 = services[0];
    const s2 = await addService(provider.id, s1.categoryId, 'Extra', 60);
    const longDay = await makeStaff(provider, { displayName: 'Long', services: [s1, s2] });
    const shortDay = await makeStaff(provider, { displayName: 'Short', services: [s1] });
    const { user: client } = await createTestClient(ctx.dataSource);
    const { token } = await createTestClient(ctx.dataSource);
    // Both have exactly one booking; Long's is 120 min, Short's is 60 min.
    await directBooking({ providerId: provider.id, clientId: client.id, services: [s1, s2], scheduledDate: WED(), scheduledTime: '11:00', status: BookingStatus.CONFIRMED, staffId: longDay.id });
    await directBooking({ providerId: provider.id, clientId: client.id, services: [s1], scheduledDate: WED(), scheduledTime: '11:00', status: BookingStatus.CONFIRMED, staffId: shortDay.id });

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [s1.id],
      scheduledDate: WED(),
      scheduledTime: '15:00',
      isMobile: false,
    }).expect(201);
    expect((await bookingRow(res.body.booking.id)).staffId).toBe(shortDay.id);
  }));

  it('15c. auto-pick: owner is chosen last', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const owner = await makeStaff(provider, { displayName: 'Inhaberin', services: [services[0]], isOwner: true });
    const member = await makeStaff(provider, { displayName: 'Member', services: [services[0]] });
    const { token } = await createTestClient(ctx.dataSource);

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '15:00',
      isMobile: false,
    }).expect(201);
    const row = await bookingRow(res.body.booking.id);
    expect(row.staffId).toBe(member.id);
    expect(row.staffId).not.toBe(owner.id);
  }));

  it('15d. auto-pick: lower sortOrder wins', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    await makeStaff(provider, { displayName: 'High', services: [services[0]], sortOrder: 5 });
    const low = await makeStaff(provider, { displayName: 'Low', services: [services[0]], sortOrder: 1 });
    const { token } = await createTestClient(ctx.dataSource);

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '15:00',
      isMobile: false,
    }).expect(201);
    expect((await bookingRow(res.body.booking.id)).staffId).toBe(low.id);
  }));

  it('15e. auto-pick: earlier createdAt wins', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const first = await makeStaff(provider, { displayName: 'First', services: [services[0]], sortOrder: 0 });
    await new Promise((r) => setTimeout(r, 15));
    await makeStaff(provider, { displayName: 'Second', services: [services[0]], sortOrder: 0 });
    const { token } = await createTestClient(ctx.dataSource);

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '15:00',
      isMobile: false,
    }).expect(201);
    expect((await bookingRow(res.body.booking.id)).staffId).toBe(first.id);
  }));

  // 16
  it('16. explicit staffId is validated and sets requestedStaffId; auto-pick leaves it NULL', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    await makeStaff(provider, { displayName: 'Nala', services: [services[0]] });
    const { token } = await createTestClient(ctx.dataSource);

    const chosen = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
      staffId: anna.id,
    }).expect(201);
    const chosenRow = await ctx.dataSource.getRepository(Booking).findOneByOrFail({ id: chosen.body.booking.id });
    expect(chosenRow.staffId).toBe(anna.id);
    expect(chosenRow.requestedStaffId).toBe(anna.id);

    const auto = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '15:00',
      isMobile: false,
    }).expect(201);
    const autoRow = await ctx.dataSource.getRepository(Booking).findOneByOrFail({ id: auto.body.booking.id });
    expect(autoRow.staffId).not.toBeNull();
    expect(autoRow.requestedStaffId).toBeNull();
  }));

  // 17
  it('17. create with a foreign / deleted / non-bookable / wrong-service staffId gives 400', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const s1 = services[0];
    const s2 = await addService(provider.id, s1.categoryId, 'Extra', 60);
    await makeStaff(provider, { displayName: 'Own', services: [s1] });
    const deleted = await makeStaff(provider, { displayName: 'Gone', services: [s1] });
    await ctx.dataSource.getRepository(Staff).softRemove(deleted);
    const notBookable = await makeStaff(provider, { displayName: 'Off', services: [s1], isBookable: false });
    const wrongService = await makeStaff(provider, { displayName: 'Wrong', services: [s2] });

    const other = await createTestProvider(ctx.dataSource);
    const foreign = await makeStaff(other.provider, { displayName: 'Foreign', services: [other.services[0]] });

    const { token } = await createTestClient(ctx.dataSource);
    const base = {
      providerId: provider.id,
      serviceIds: [s1.id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    };

    await postBooking(token, { ...base, staffId: foreign.id }).expect(400);
    await postBooking(token, { ...base, staffId: deleted.id }).expect(400);
    await postBooking(token, { ...base, staffId: notBookable.id }).expect(400);
    await postBooking(token, { ...base, staffId: wrongService.id }).expect(400);
  }));

  // 18
  it('18. nobody free (Keine Präferenz) gives 409 SLOT_TAKEN with alternatives', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const { user: client } = await createTestClient(ctx.dataSource);
    const { token } = await createTestClient(ctx.dataSource);

    await directBooking({ providerId: provider.id, clientId: client.id, services: [services[0]], scheduledDate: WED(), scheduledTime: '12:00', status: BookingStatus.CONFIRMED, staffId: anna.id });

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '12:00',
      isMobile: false,
    }).expect(409);
    expect(res.body.errorCode).toBe('SLOT_TAKEN');
    expect(Array.isArray(res.body.alternatives)).toBe(true);
    expect(res.body.alternatives.length).toBeGreaterThan(0);
  }));

  // 19
  it('19. both write paths (transactional + fallback) give the same staffId and the same 409s', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const { user: clientA, token: tokenA } = await createTestClient(ctx.dataSource);
    const { user: clientB, token: tokenB } = await createTestClient(ctx.dataSource);

    // Transactional path (HTTP) — success.
    const viaHttp = await postBooking(tokenA, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '12:00',
      isMobile: false,
      staffId: anna.id,
    }).expect(201);
    expect((await bookingRow(viaHttp.body.booking.id)).staffId).toBe(anna.id);

    // Fallback path — force `dataSource` undefined and call the service directly.
    const bookingsService = ctx.module.get(BookingsService);
    const originalDataSource = (bookingsService as any).dataSource;
    (bookingsService as any).dataSource = undefined;
    try {
      const fallback = await bookingsService.createBooking(clientA.id, {
        providerId: provider.id,
        serviceIds: [services[0].id],
        scheduledDate: WED(),
        scheduledTime: '14:00',
        isMobile: false,
        staffId: anna.id,
      } as any);
      expect((await bookingRow(fallback.booking.id)).staffId).toBe(anna.id);

      // Same conflict on the fallback path.
      await expect(
        bookingsService.createBooking(clientB.id, {
          providerId: provider.id,
          serviceIds: [services[0].id],
          scheduledDate: WED(),
          scheduledTime: '12:00',
          isMobile: false,
          staffId: anna.id,
        } as any),
      ).rejects.toMatchObject({ response: { errorCode: 'SLOT_TAKEN' } });
    } finally {
      (bookingsService as any).dataSource = originalDataSource;
    }

    // Same conflict on the transactional path (HTTP).
    const conflict = await postBooking(tokenB, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '14:00',
      isMobile: false,
      staffId: anna.id,
    }).expect(409);
    expect(conflict.body.errorCode).toBe('SLOT_TAKEN');
  }));

  // 20
  it('20. two parallel creates for the same person and time give exactly one 201 and one 409', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const { token: t1 } = await createTestClient(ctx.dataSource);
    const { token: t2 } = await createTestClient(ctx.dataSource);

    const body = {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '12:00',
      isMobile: false,
      staffId: anna.id,
    };

    const [r1, r2] = await Promise.all([postBooking(t1, body), postBooking(t2, body)]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const count = await ctx.dataSource.getRepository(Booking).count({
      where: { providerId: provider.id, scheduledDate: WED() },
    });
    expect(count).toBe(1);
  }));

  // 21
  it('21. GET /providers/:id/staff lists only bookable, non-deleted people offering all services', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    const s1 = services[0];
    const s2 = await addService(provider.id, s1.categoryId, 'Extra', 60);
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [s1, s2] });
    await makeStaff(provider, { displayName: 'OnlyS1', services: [s1] });
    await makeStaff(provider, { displayName: 'NotBookable', services: [s1, s2], isBookable: false });
    const gone = await makeStaff(provider, { displayName: 'Gone', services: [s1, s2] });
    await ctx.dataSource.getRepository(Staff).softRemove(gone);

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/staff?serviceIds=${s1.id},${s2.id}`)
      .expect(200);

    expect(res.body.map((s: { id: string }) => s.id)).toEqual([anna.id]);
    expect(Object.keys(res.body[0]).sort()).toEqual(
      ['absence', 'avatarUrl', 'displayName', 'id', 'workingDaysLabel'].sort(),
    );
    expect(res.body[0]).not.toHaveProperty('email');
    expect(res.body[0]).not.toHaveProperty('isOwner');
    expect(typeof res.body[0].workingDaysLabel).toBe('string');
    // Fix 6 (HAI-11): no absence on file → explicit null.
    expect(res.body[0].absence).toBeNull();
  }));

  // 22
  it('22. public profile gains teamMode and team; all existing keys unchanged', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}`)
      .expect(200);

    expect(res.body.teamMode).toBe(true);
    expect(Array.isArray(res.body.team)).toBe(true);
    expect(res.body.team.length).toBe(1);
    expect(res.body.team[0].id).toBe(anna.id);
    expect(res.body.team[0].displayName).toBe('Anna');
    expect(res.body.team[0].serviceNames).toEqual([services[0].name]);
    // Fix 6 (HAI-11): every team member carries an explicit `absence` field.
    expect(res.body.team[0]).toHaveProperty('absence');
    expect(res.body.team[0].absence).toBeNull();
    // Every pre-existing public profile key must still be present (additive change only).
    expect([...PUBLIC_PROVIDER_PROFILE_KEYS].every((k) => k in res.body)).toBe(true);
    // New keys added by B2a.
    expect(res.body).toHaveProperty('teamMode');
    expect(res.body).toHaveProperty('team');
    expect(res.body.businessName).toBe(provider.businessName);
    expect(res.body.userId).toBe(provider.userId);
  }));

  // 23
  it('23. nextAvailableDate is the next day with a free start, or missing when there is none', runTest(async () => {
    setMode('on');
    // Anna works Wednesdays only.
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, [0, 1, 2, 3, 4, 5, 6], '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]], openDays: [3] });

    const res = await getSlots(provider.id, THU(), `&staffId=${anna.id}`).expect(200);
    expect(availableTimes(res.body.slots).length).toBe(0);
    expect(typeof res.body.nextAvailableDate).toBe('string');
    expect(new Date(`${res.body.nextAvailableDate}T00:00:00Z`).getUTCDay()).toBe(3);

    // Nobody works at all → no next date.
    const closed = await createTestProvider(ctx.dataSource);
    await setSalonHours(closed.provider.id, [0, 1, 2, 3, 4, 5, 6], '10:00', '18:00');
    const neverWorks = await makeStaff(closed.provider, { displayName: 'Never', services: [closed.services[0]], openDays: [] });
    const closedRes = await getSlots(closed.provider.id, WED(), `&staffId=${neverWorks.id}`).expect(200);
    expect(availableTimes(closedRes.body.slots).length).toBe(0);
    expect(closedRes.body).not.toHaveProperty('nextAvailableDate');
  }));

  // 24
  it('24. unknown query params still work; new params are optional and validated', runTest(async () => {
    setMode('off');
    const { provider } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, [0, 1, 2, 3, 4, 5, 6], '10:00', '18:00');

    await getSlots(provider.id, WED(), '&foo=bar&baz=1').expect(200);
    await getSlots(provider.id, WED(), '&staffId=not-a-uuid').expect(400);
    await getSlots(provider.id, WED(), '&serviceIds=not-a-uuid').expect(400);
  }));

  // ═════════════════ HAI-11 review corrections (spec 1.0.7 B2a) ═════════════════

  // 25 — Fix 2: old apps (no new params) on a team salon use the team engine.
  it('25. old app (no new params) on a team salon answers via the team engine', runTest(async () => {
    setMode('on');

    // Part A: only Amaka works 10–12 → "Keine Präferenz" offers nothing after 11:30.
    const solo = await createTestProvider(ctx.dataSource);
    await setSalonHours(solo.provider.id, MON_SAT, '10:00', '18:00');
    await makeStaff(solo.provider, {
      displayName: 'Amaka',
      services: [solo.services[0]],
      openDays: MON_SAT,
      open: '10:00',
      close: '12:00',
    });

    const res = await getSlots(solo.provider.id, WED()).expect(200);
    const times = availableTimes(res.body.slots);
    expect(times).toContain('10:00');
    expect(times).toContain('11:30');
    expect(times).not.toContain('12:00');
    expect(times.every((t) => t <= '11:30')).toBe(true);
    // Old-app response shape is the classic one: no `nextAvailableDate`.
    expect(Object.keys(res.body).sort()).toEqual(['date', 'providerId', 'slots']);

    // Part B: Amaka is booked at 12:00 but Nala is free → 12:00 stays available.
    const two = await createTestProvider(ctx.dataSource);
    await setSalonHours(two.provider.id, MON_SAT, '10:00', '18:00');
    const amaka = await makeStaff(two.provider, {
      displayName: 'Amaka',
      services: [two.services[0]],
    });
    await makeStaff(two.provider, { displayName: 'Nala', services: [two.services[0]] });
    const { user: client } = await createTestClient(ctx.dataSource);
    await directBooking({
      providerId: two.provider.id,
      clientId: client.id,
      services: [two.services[0]],
      scheduledDate: WED(),
      scheduledTime: '12:00',
      staffId: amaka.id,
    });

    const res2 = await getSlots(two.provider.id, WED()).expect(200);
    expect(slotAt(res2.body.slots, '12:00')!.available).toBe(true);
  }));

  // 26 — Fix 3: the new booking's own buffer counts (create → 409).
  it("26. create 409s when the new appointment's own buffer reaches the next booking", runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const short30 = await addService(provider.id, services[0].categoryId, '30 min', 30);
    const amaka = await makeStaff(provider, { displayName: 'Amaka', services: [short30] });
    await setBuffer(provider.id, 15);

    const { user: client } = await createTestClient(ctx.dataSource);
    await directBooking({
      providerId: provider.id,
      clientId: client.id,
      services: [short30],
      scheduledDate: WED(),
      scheduledTime: '12:00',
      staffId: amaka.id,
    });

    const { token } = await createTestClient(ctx.dataSource);
    // 11:30 + 30 + 15 = 12:15 overlaps the [12:00, 12:45) booking → 409.
    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [short30.id],
      scheduledDate: WED(),
      scheduledTime: '11:30',
      isMobile: false,
      staffId: amaka.id,
    }).expect(409);
    expect(res.body.errorCode).toBe('SLOT_TAKEN');

    // 11:00 + 30 + 15 = 11:45 still fits → 201.
    await postBooking(token, {
      providerId: provider.id,
      serviceIds: [short30.id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
      staffId: amaka.id,
    }).expect(201);
  }));

  // 27 — Fix 4: nextAvailableDate searches a 30-day horizon.
  it('27. nextAvailableDate reaches a free day beyond the old 14-day horizon', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, [0, 1, 2, 3, 4, 5, 6], '10:00', '18:00');
    const anna = await makeStaff(provider, {
      displayName: 'Anna',
      services: [services[0]],
      openDays: MON_SAT,
    });

    const date = WED();
    const blockRepo = ctx.dataSource.getRepository(TimeBlock);
    await blockRepo.save(
      blockRepo.create({
        providerId: provider.id,
        staffId: anna.id,
        startDate: date,
        endDate: addDaysLocal(date, 15),
        isAllDay: true,
        reason: 'Urlaub',
      }),
    );

    const res = await getSlots(provider.id, date, `&staffId=${anna.id}`).expect(200);
    expect(availableTimes(res.body.slots).length).toBe(0);
    // The absence ends on day +15, so the first free day is day +16 (within 30).
    expect(res.body.nextAvailableDate).toBe(addDaysLocal(date, 16));
  }));

  // 28 — Fix 5: alternatives span the following days when today is full.
  it('28. 409 alternatives fall on a later day when the rest of today is booked', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const amaka = await makeStaff(provider, { displayName: 'Amaka', services: [services[0]] });
    const { user: client } = await createTestClient(ctx.dataSource);

    const date = WED();
    // Fill every 60-min slot on the requested day: 10:00 … 17:00.
    for (let h = 10; h <= 17; h++) {
      await directBooking({
        providerId: provider.id,
        clientId: client.id,
        services: [services[0]],
        scheduledDate: date,
        scheduledTime: `${h.toString().padStart(2, '0')}:00`,
        staffId: amaka.id,
      });
    }

    const { token } = await createTestClient(ctx.dataSource);
    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: date,
      scheduledTime: '10:00',
      isMobile: false,
      staffId: amaka.id,
    }).expect(409);

    expect(res.body.errorCode).toBe('SLOT_TAKEN');
    expect(res.body.alternatives.length).toBeGreaterThan(0);
    // Nothing left today → every alternative is on a later day.
    expect(
      res.body.alternatives.every((a: { date: string }) => a.date > date),
    ).toBe(true);
  }));

  // 29 — Fix 6: absence on the staff list and the profile team.
  it('29. GET /staff and the profile team expose absence (current or next within 30 days)', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const future = await makeStaff(provider, { displayName: 'Future', services: [services[0]] });
    const far = await makeStaff(provider, { displayName: 'Far', services: [services[0]] });
    const blockRepo = ctx.dataSource.getRepository(TimeBlock);

    const today = getBerlinToday();
    const inThree = addDaysLocal(today, 3);
    // Anna: a current absence (started today).
    await blockRepo.save(
      blockRepo.create({ providerId: provider.id, staffId: anna.id, startDate: today, endDate: inThree, isAllDay: true, reason: 'Urlaub' }),
    );
    // Future: the next absence within 30 days.
    const inTen = addDaysLocal(today, 10);
    await blockRepo.save(
      blockRepo.create({ providerId: provider.id, staffId: future.id, startDate: inTen, endDate: inTen, isAllDay: true, reason: 'Urlaub' }),
    );
    // Far: only an absence beyond 30 days → ignored.
    const inForty = addDaysLocal(today, 40);
    await blockRepo.save(
      blockRepo.create({ providerId: provider.id, staffId: far.id, startDate: inForty, endDate: inForty, isAllDay: true, reason: 'Urlaub' }),
    );

    const staffRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/staff`)
      .expect(200);
    const staffById = (id: string) =>
      staffRes.body.find((s: { id: string }) => s.id === id);
    expect(staffById(anna.id).absence).toEqual({ startDate: today, endDate: inThree });
    expect(staffById(future.id).absence).toEqual({ startDate: inTen, endDate: inTen });
    expect(staffById(far.id).absence).toBeNull();

    const profile = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}`)
      .expect(200);
    const member = (id: string) =>
      profile.body.team.find((m: { id: string }) => m.id === id);
    expect(member(anna.id).absence).toEqual({ startDate: today, endDate: inThree });
    expect(member(future.id).absence).toEqual({ startDate: inTen, endDate: inTen });
    expect(member(far.id).absence).toBeNull();
  }));

  // 30 — Fix 7: a non-public provider's staff list is a 404.
  it('30. GET /staff 404s for a pending/suspended/deleted provider', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const providerRepo = ctx.dataSource.getRepository(Provider);

    await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/staff`)
      .expect(200);

    await providerRepo.update(provider.id, { status: ProviderStatus.PENDING });
    await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/staff`)
      .expect(404);

    await providerRepo.update(provider.id, { status: ProviderStatus.SUSPENDED });
    await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/staff`)
      .expect(404);

    await providerRepo.update(provider.id, { status: ProviderStatus.APPROVED });
    const back = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/staff`)
      .expect(200);
    expect(back.body.length).toBe(1);

    await providerRepo.softRemove(await providerRepo.findOneByOrFail({ id: provider.id }));
    await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/staff`)
      .expect(404);
  }));

  // ═════════════ HAI-12 CodeRabbit review fixes (spec 1.0.7 B2a) ═════════════

  // 31 — Fix 1: a start before the person's shift is not allowed.
  it("31. a start before the person's shift gives 409 and is never auto-picked", runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, {
      displayName: 'Anna',
      services: [services[0]],
      openDays: MON_SAT,
      open: '12:00',
      close: '18:00',
    });
    const nala = await makeStaff(provider, {
      displayName: 'Nala',
      services: [services[0]],
      openDays: MON_SAT,
      open: '10:00',
      close: '18:00',
    });
    const { token } = await createTestClient(ctx.dataSource);
    const base = {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      isMobile: false,
    };

    // Explicit Anna at 10:00 (before her 12:00 shift) → 409, never a silent booking.
    const explicit = await postBooking(token, {
      ...base,
      scheduledTime: '10:00',
      staffId: anna.id,
    }).expect(409);
    expect(explicit.body.errorCode).toBe('SLOT_TAKEN');

    // Auto-pick at 10:00 must never choose Anna; only Nala is within her shift.
    const auto = await postBooking(token, { ...base, scheduledTime: '10:00' }).expect(201);
    expect((await bookingRow(auto.body.booking.id)).staffId).toBe(nala.id);

    // 12:00 is inside Anna's shift → still valid.
    const midday = await postBooking(token, {
      ...base,
      scheduledTime: '12:00',
      staffId: anna.id,
    }).expect(201);
    expect((await bookingRow(midday.body.booking.id)).staffId).toBe(anna.id);
  }));

  // 32 — Fix 2: a `staffId` no longer bypasses the eligibility filter.
  it('32. slots with a staffId that does not offer the service give no free slots', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const s1 = services[0];
    const s2 = await addService(provider.id, s1.categoryId, 'Extra', 60);
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [s1] });

    // Anna does not offer s2 → no free slots at all (not even 10:00).
    const res = await getSlots(provider.id, WED(), `&staffId=${anna.id}&serviceIds=${s2.id}`).expect(200);
    expect(availableTimes(res.body.slots)).toEqual([]);
  }));

  // 33 — Fix 3: an absence is capped at 90 days.
  it('33. an absence longer than 90 days gives 400, exactly 90 days is accepted', runTest(async () => {
    setMode('on');
    const { token, provider, services } = await createTestProvider(ctx.dataSource);
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const today = getBerlinToday();

    const tooLong = await request(ctx.app.getHttpServer())
      .post(`/api/v1/providers/me/staff/${anna.id}/absences`)
      .set('Authorization', `Bearer ${token}`)
      .send({ startDate: today, endDate: addDaysLocal(today, 90), reason: 'Urlaub' });
    expect(tooLong.status).toBe(400);

    const ok = await request(ctx.app.getHttpServer())
      .post(`/api/v1/providers/me/staff/${anna.id}/absences`)
      .set('Authorization', `Bearer ${token}`)
      .send({ startDate: today, endDate: addDaysLocal(today, 89), reason: 'Urlaub' })
      .expect(201);
    expect(ok.body.conflicts).toEqual([]);
  }));

  // 34 — HAI-13 Fix 2: absence create and booking create share ONE provider-day lock key.
  // (Deterministic replacement for the old racy test 34 — no conditional assertions.)

  it('34a. booking create and absence create request the same provider-day lock key', runTest(async () => {
    setMode('on');
    const { token, provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const { token: clientToken } = await createTestClient(ctx.dataSource);
    const date = WED();

    // Both call sites must go through the single shared key builder.
    const staffConstants = require('../src/providers/staff-constants') as {
      providerDayLockKey: (providerId: string, date: string) => string;
    };
    const spy = jest.spyOn(staffConstants, 'providerDayLockKey');
    try {
      await postBooking(clientToken, {
        providerId: provider.id,
        serviceIds: [services[0].id],
        scheduledDate: date,
        scheduledTime: '12:00',
        isMobile: false,
        staffId: anna.id,
      }).expect(201);

      await postAbsence(token, anna.id, {
        startDate: date,
        endDate: date,
        reason: 'Urlaub',
      }).expect(201);

      const keys = spy.mock.results.map((r) => r.value);
      // Booking create (once) and absence create (once) built exactly the same key.
      expect(keys).toContain(`${provider.id}|${date}`);
      expect(new Set(keys)).toEqual(new Set([`${provider.id}|${date}`]));
      expect(keys.length).toBeGreaterThanOrEqual(2);
    } finally {
      spy.mockRestore();
    }
  }));

  it('34b. booking first, then an absence for that day reports the booking as a conflict', runTest(async () => {
    setMode('on');
    const { token, provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const { token: clientToken } = await createTestClient(ctx.dataSource);
    const date = WED();

    const booking = await postBooking(clientToken, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: date,
      scheduledTime: '12:00',
      isMobile: false,
      staffId: anna.id,
    }).expect(201);

    const absence = await postAbsence(token, anna.id, {
      startDate: date,
      endDate: date,
      reason: 'Urlaub',
    }).expect(201);

    const conflictIds = (absence.body.conflicts as Array<{ id: string }>).map((c) => c.id);
    expect(conflictIds).toContain(booking.body.booking.id);
  }));

  it('34c. absence first: the person is 409, the same request without staffId goes to the other person', runTest(async () => {
    setMode('on');
    const { token, provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const nala = await makeStaff(provider, { displayName: 'Nala', services: [services[0]] });
    const { token: clientToken } = await createTestClient(ctx.dataSource);
    const date = WED();

    await postAbsence(token, anna.id, {
      startDate: date,
      endDate: date,
      reason: 'Urlaub',
    }).expect(201);

    const base = {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: date,
      scheduledTime: '12:00',
      isMobile: false,
    };

    const taken = await postBooking(clientToken, { ...base, staffId: anna.id }).expect(409);
    expect(taken.body.errorCode).toBe('SLOT_TAKEN');

    const auto = await postBooking(clientToken, base).expect(201);
    expect((await bookingRow(auto.body.booking.id)).staffId).toBe(nala.id);
  }));

  // 35 — Fix 4: a unique-index clash on the slot is a 409, not a 500.
  it('35. a unique-index slot clash returns 409 SLOT_TAKEN, not 500', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const { user: client } = await createTestClient(ctx.dataSource);
    const { token } = await createTestClient(ctx.dataSource);
    const date = WED();

    // COMPLETED is invisible to the engine's occupancy check, but the partial unique
    // index (`status <> 'CANCELLED'`) still rejects a second active row at that slot.
    await directBooking({
      providerId: provider.id,
      clientId: client.id,
      services: [services[0]],
      scheduledDate: date,
      scheduledTime: '12:00',
      status: BookingStatus.COMPLETED,
      staffId: anna.id,
    });

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: date,
      scheduledTime: '12:00',
      isMobile: false,
      staffId: anna.id,
    }).expect(409);
    expect(res.body.errorCode).toBe('SLOT_TAKEN');
    expect(Array.isArray(res.body.alternatives)).toBe(true);
  }));

  // 36 — Fix 5: no eligible candidate → no next-date search at all.
  it('36. a service nobody offers gives no nextAvailableDate and loads only the requested day', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const orphan = await addService(provider.id, services[0].categoryId, 'Nobody offers', 60);

    const staffService = ctx.module.get(StaffService);
    const spy = jest.spyOn(staffService as any, 'loadTeamDayContext');
    try {
      const res = await getSlots(provider.id, WED(), `&serviceIds=${orphan.id}`).expect(200);
      expect(res.body).not.toHaveProperty('nextAvailableDate');
      // The 30-day search must be skipped: only the requested day is loaded.
      expect(spy.mock.calls.length).toBe(1);
    } finally {
      spy.mockRestore();
    }
  }));

  // 37 — Fix 6: a non-YYYY-MM-DD date is a 400, never a 500.
  it('37. a non-YYYY-MM-DD date gives 400, not 500', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });

    const res = await getSlots(provider.id, '2099-01-10T00:00:00Z').expect(400);
    expect(typeof res.body.message).toBe('string');
  }));

  // 38 — Fix 7: ids are normalised to lower case.
  it('38. the upper-case spelling of an id selects the same person (slots, /staff, create)', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });

    const lower = await getSlots(provider.id, WED(), `&staffId=${anna.id}`).expect(200);
    const upper = await getSlots(provider.id, WED(), `&staffId=${anna.id.toUpperCase()}`).expect(200);
    expect(availableTimes(upper.body.slots)).toEqual(availableTimes(lower.body.slots));
    expect(availableTimes(upper.body.slots).length).toBeGreaterThan(0);

    const staffRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/staff?serviceIds=${services[0].id.toUpperCase()}`)
      .expect(200);
    expect(staffRes.body.map((s: { id: string }) => s.id)).toEqual([anna.id]);

    const { token } = await createTestClient(ctx.dataSource);
    const created = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
      staffId: anna.id.toUpperCase(),
    }).expect(201);
    const row = await ctx.dataSource
      .getRepository(Booking)
      .findOneByOrFail({ id: created.body.booking.id });
    expect(row.staffId).toBe(anna.id);
    expect(row.requestedStaffId).toBe(anna.id);
  }));

  // 39 — Fix 8: replay respects the requested person in team mode.
  it('39. team replay matches the requested person; classic replay is unchanged', runTest(async () => {
    setMode('on');
    const { provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, MON_SAT, '10:00', '18:00');
    const anna = await makeStaff(provider, { displayName: 'Anna', services: [services[0]] });
    const nala = await makeStaff(provider, { displayName: 'Nala', services: [services[0]] });
    const { token } = await createTestClient(ctx.dataSource);
    const base = {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '12:00',
      isMobile: false,
    };

    const first = await postBooking(token, { ...base, staffId: anna.id }).expect(201);
    expect((await bookingRow(first.body.booking.id)).staffId).toBe(anna.id);

    // Same client, slot and services but a different person → a new booking, not Anna's.
    const other = await postBooking(token, { ...base, staffId: nala.id }).expect(201);
    expect(other.body.booking.id).not.toBe(first.body.booking.id);
    expect((await bookingRow(other.body.booking.id)).staffId).toBe(nala.id);

    // The identical Anna request replays the very same booking.
    const replay = await postBooking(token, { ...base, staffId: anna.id }).expect(201);
    expect(replay.body.booking.id).toBe(first.body.booking.id);

    // Classic replay stays unchanged (staffId is ignored, the pending booking replays).
    setMode('off');
    const classic = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER },
    });
    const cbase = {
      providerId: classic.provider.id,
      serviceIds: [classic.services[0].id],
      scheduledDate: WED(),
      scheduledTime: '12:00',
      isMobile: false,
    };
    const cFirst = await postBooking(token, cbase).expect(201);
    const cReplay = await postBooking(token, cbase).expect(201);
    expect(cReplay.body.booking.id).toBe(cFirst.body.booking.id);
  }));
});
