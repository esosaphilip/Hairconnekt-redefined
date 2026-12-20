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
  createTestAdmin,
  futureDateOnWeekday,
} from './test-factories';
import { Provider } from '../src/entities/provider.entity';
import { AvailabilitySchedule } from '../src/entities/availability-schedule.entity';
import { Service } from '../src/entities/service.entity';
import { Staff } from '../src/entities/staff.entity';
import { StaffSchedule } from '../src/entities/staff-schedule.entity';
import { Booking, BookingStatus } from '../src/entities/booking.entity';
import { Notification } from '../src/entities/notification.entity';
import { BookingsService } from '../src/bookings/bookings.service';
import { StaffService } from '../src/providers/staff.service';
import { PUBLIC_PROVIDER_PROFILE_KEYS } from '../src/providers/public-provider';
import { fakeMailer } from './fake-services';

/** Every throttled call gets its own client IP so the global IP guard never accumulates. */
let throttleIpSeq = 0;
const nextClientIp = () => `192.0.2.${(throttleIpSeq++ % 200) + 1}`;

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

const MON_SAT = [1, 2, 3, 4, 5, 6];
const WED = () => futureDateOnWeekday(3, 7);

/** Spec 1.0.7 — the owner push copy when a booking is confirmed automatically. */
const AUTO_OWNER_TITLE_DE = 'Neue Buchung (automatisch bestätigt)';
const AUTO_OWNER_TITLE_EN = 'New booking (confirmed automatically)';

describe('T29: 1.0.7 auto-accept — provider setting, confirm at create, idempotency, side effects, reschedule re-confirm, admin toggle', () => {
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
    fakeMailer.clear();
    if (dbReady && ctx) {
      await truncateAllTables(ctx.dataSource);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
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

  // ── fixtures ─────────────────────────────────────────────────────────────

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

  /** Sets the new provider column through SQL only, so the spec never depends on the entity field. */
  const setAutoAccept = (providerId: string, value: boolean) =>
    ctx.dataSource.query('UPDATE providers SET "autoAcceptBookings" = $1 WHERE id = $2', [value, providerId]);

  const autoAcceptOf = async (providerId: string): Promise<boolean | null> => {
    const rows = await ctx.dataSource.query(
      'SELECT "autoAcceptBookings" AS aa FROM providers WHERE id = $1',
      [providerId],
    );
    return rows[0]?.aa ?? null;
  };

  const makeStaff = async (
    provider: Provider,
    opts: { displayName: string; services?: Service[]; openDays?: number[]; open?: string; close?: string; isOwner?: boolean; sortOrder?: number },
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
        isBookable: true,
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

  const bookingRow = (id: string) => ctx.dataSource.getRepository(Booking).findOneByOrFail({ id });

  const notificationsFor = (userId: string) =>
    ctx.dataSource.getRepository(Notification).find({ where: { userId } });

  /** The `bookings` staff-email record (HAI-18), read via SQL so the entity type is untouched. */
  const mailRecord = async (bookingId: string) => {
    const rows = await ctx.dataSource.query(
      `SELECT "staffEmailedStaffId" AS sid FROM bookings WHERE id = $1`,
      [bookingId],
    );
    return { sid: rows[0]?.sid ?? null };
  };

  const setStaffEmail = async (staffId: string, email: string) => {
    await ctx.dataSource.query(
      `UPDATE staff SET email = $1, "emailConsentAt" = $2, "emailOptOutAt" = NULL,
              "emailUnsubscribeTokenHash" = NULL
        WHERE id = $3`,
      [email, new Date().toISOString(), staffId],
    );
  };

  const mailsTo = (to: string) =>
    fakeMailer.sentEmails.filter((e) => e.to.toLowerCase() === to.toLowerCase());

  /** Classic provider (no team) with deterministic hours. */
  const classicProvider = async () => {
    const { token, user, provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, [0, 1, 2, 3, 4, 5, 6], '10:00', '18:00');
    await setBuffer(provider.id, 0);
    return { token, user, provider, services };
  };

  /** Team salon with the given staff names, team mode on. */
  const salonWithTeam = async (staffNames = ['Anna', 'Nala']) => {
    setMode('on');
    const { token, user, provider, services } = await createTestProvider(ctx.dataSource);
    await setSalonHours(provider.id, [0, 1, 2, 3, 4, 5, 6], '10:00', '18:00');
    await setBuffer(provider.id, 0);
    const staff: Staff[] = [];
    for (const name of staffNames) {
      staff.push(await makeStaff(provider, { displayName: name, services: [services[0]] }));
    }
    const { user: clientUser, token: clientToken } = await createTestClient(ctx.dataSource);
    return { token, user, provider, services, staff, clientUser, clientToken };
  };

  // ── HTTP helpers ─────────────────────────────────────────────────────────

  const postBooking = (token: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Forwarded-For', nextClientIp())
      .send(body);

  const reschedule = (token: string, id: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/bookings/${id}/reschedule`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Forwarded-For', nextClientIp())
      .send(body);

  const patchProviderMe = (token: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .patch('/api/v1/providers/me')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  const getProviderMe = (token: string) =>
    request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me')
      .set('Authorization', `Bearer ${token}`);

  const getPublicProfile = (providerId: string) =>
    request(ctx.app.getHttpServer()).get(`/api/v1/providers/${providerId}`);

  const adminSetAutoAccept = (adminToken: string, providerId: string, body: Record<string, unknown>) =>
    request(ctx.app.getHttpServer())
      .patch(`/api/v1/admin/providers/${providerId}/auto-accept`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

  const getAuditRows = (providerId: string, action: string) =>
    ctx.dataSource.query(
      'SELECT action, outcome, "targetId" AS target FROM audit_logs WHERE "targetId" = $1 AND action = $2',
      [providerId, action],
    );

  /** Runs `fn` on the fallback (no-DataSource) write path, then restores the DataSource. */
  const withFallbackPath = async (fn: () => Promise<any>): Promise<any> => {
    const bookingsService = ctx.module.get(BookingsService) as any;
    const original = bookingsService.dataSource;
    bookingsService.dataSource = undefined;
    try {
      return await fn();
    } finally {
      bookingsService.dataSource = original;
    }
  };

  // ═════════════════════════ FIX 3 — confirm at create ═════════════════════

  it('1. auto-accept OFF → create stays PENDING on both write paths (today’s behaviour)', runTest(async () => {
    const { provider, services } = await classicProvider();
    const { user: clientA, token: tokenA } = await createTestClient(ctx.dataSource);
    const { user: clientB } = await createTestClient(ctx.dataSource);

    const viaHttp = await postBooking(tokenA, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);
    expect(viaHttp.body.booking.status).toBe(BookingStatus.PENDING);
    expect((await bookingRow(viaHttp.body.booking.id)).status).toBe(BookingStatus.PENDING);

    const fallback = await withFallbackPath(() =>
      (ctx.module.get(BookingsService) as any).createBooking(clientB.id, {
        providerId: provider.id,
        serviceIds: [services[0].id],
        scheduledDate: WED(),
        scheduledTime: '13:00',
        isMobile: false,
      } as any),
    );
    expect(fallback.booking.status).toBe(BookingStatus.PENDING);
    expect((await bookingRow(fallback.booking.id)).status).toBe(BookingStatus.PENDING);
  }));

  it('2. auto-accept ON → create returns CONFIRMED on both write paths', runTest(async () => {
    const { provider, services } = await classicProvider();
    await setAutoAccept(provider.id, true);
    const { token: tokenA } = await createTestClient(ctx.dataSource);
    const { user: clientB } = await createTestClient(ctx.dataSource);

    const viaHttp = await postBooking(tokenA, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);
    expect(viaHttp.body.booking.status).toBe(BookingStatus.CONFIRMED);
    expect((await bookingRow(viaHttp.body.booking.id)).status).toBe(BookingStatus.CONFIRMED);

    const fallback = await withFallbackPath(() =>
      (ctx.module.get(BookingsService) as any).createBooking(clientB.id, {
        providerId: provider.id,
        serviceIds: [services[0].id],
        scheduledDate: WED(),
        scheduledTime: '13:00',
        isMobile: false,
      } as any),
    );
    expect(fallback.booking.status).toBe(BookingStatus.CONFIRMED);
    expect((await bookingRow(fallback.booking.id)).status).toBe(BookingStatus.CONFIRMED);
  }));

  it('3. team salon + chosen person → auto-accept keeps that person and confirms', runTest(async () => {
    const { provider, services, staff, clientToken } = await salonWithTeam();
    await setAutoAccept(provider.id, true);

    const res = await postBooking(clientToken, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
      staffId: staff[0].id,
    }).expect(201);

    expect(res.body.booking.status).toBe(BookingStatus.CONFIRMED);
    const row = await bookingRow(res.body.booking.id);
    expect(row.status).toBe(BookingStatus.CONFIRMED);
    expect(row.staffId).toBe(staff[0].id);
  }));

  it('4. team salon + no preference → auto-accept still picks a person and confirms', runTest(async () => {
    const { provider, services, staff, clientToken } = await salonWithTeam();
    await setAutoAccept(provider.id, true);

    const res = await postBooking(clientToken, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);

    expect(res.body.booking.status).toBe(BookingStatus.CONFIRMED);
    const row = await bookingRow(res.body.booking.id);
    expect(row.status).toBe(BookingStatus.CONFIRMED);
    expect([staff[0].id, staff[1].id]).toContain(row.staffId);
  }));

  it('5. slot race with auto-accept → exactly one 201 and one 409, no duplicate row', runTest(async () => {
    const { provider, services } = await classicProvider();
    await setAutoAccept(provider.id, true);
    const { token: t1 } = await createTestClient(ctx.dataSource);
    const { token: t2 } = await createTestClient(ctx.dataSource);

    const body = {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    };

    const [r1, r2] = await Promise.all([postBooking(t1, body), postBooking(t2, body)]);
    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    const conflict = r1.status === 409 ? r1 : r2;
    // The provider-day advisory lock serialises the two creates, so the loser is rejected by
    // the existing conflict check (a plain 409); the unique-index path would also answer 409.
    expect(conflict.body.message).toContain('überschneidet');

    const count = await ctx.dataSource
      .getRepository(Booking)
      .count({ where: { providerId: provider.id, scheduledDate: WED(), scheduledTime: '11:00' } });
    expect(count).toBe(1);
  }));

  // ═════════════════════════ FIX 4 — idempotent replay ═════════════════════

  it('6. replay with auto-accept returns the SAME booking id, no duplicate', runTest(async () => {
    const { provider, services } = await classicProvider();
    await setAutoAccept(provider.id, true);
    const { token } = await createTestClient(ctx.dataSource);

    const body = {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    };

    const first = await postBooking(token, body).expect(201);
    expect(first.body.booking.status).toBe(BookingStatus.CONFIRMED);

    const replay = await postBooking(token, body).expect(201);
    expect(replay.body.booking.id).toBe(first.body.booking.id);

    const count = await ctx.dataSource
      .getRepository(Booking)
      .count({ where: { providerId: provider.id, scheduledDate: WED(), scheduledTime: '11:00' } });
    expect(count).toBe(1);
  }));

  // ═════════════════════════ FIX 5 — shared confirm side effects ═══════════

  it('7. auto-confirm fires client push + staff mail once and uses the auto owner copy', runTest(async () => {
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna']);
    await setAutoAccept(provider.id, true);
    await setStaffEmail(staff[0].id, 'anna@example.test');

    const res = await postBooking(clientToken, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);
    const bookingId = res.body.booking.id;
    expect(res.body.booking.status).toBe(BookingStatus.CONFIRMED);

    // Client push: exactly one `booking_confirmed`.
    const clientNotifs = (await notificationsFor(clientUser.id)).filter((n) => n.type === 'booking_confirmed');
    expect(clientNotifs.length).toBe(1);

    // Owner push: exactly one `new_booking`, with the auto-confirm copy.
    const ownerNotifs = (await notificationsFor(provider.userId)).filter((n) => n.type === 'new_booking');
    expect(ownerNotifs.length).toBe(1);
    expect(ownerNotifs[0].titleDe).toBe(AUTO_OWNER_TITLE_DE);
    expect(ownerNotifs[0].titleEn).toBe(AUTO_OWNER_TITLE_EN);

    // Staff mail: sent once to the assigned person, with the state-sync record written.
    const mails = mailsTo('anna@example.test');
    expect(mails.length).toBe(1);
    expect((await mailRecord(bookingId)).sid).toBe(staff[0].id);
  }));

  it('8. a failed side effect does not roll back the auto-confirmed booking', runTest(async () => {
    const { provider, services } = await classicProvider();
    await setAutoAccept(provider.id, true);
    const { token } = await createTestClient(ctx.dataSource);

    const bookingsService = ctx.module.get(BookingsService) as any;
    jest
      .spyOn(bookingsService, 'fireNotificationsAndUpdateFlags')
      .mockRejectedValue(new Error('side-effect boom'));

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);

    expect(res.body.booking.status).toBe(BookingStatus.CONFIRMED);
    const row = await bookingRow(res.body.booking.id);
    expect(row.status).toBe(BookingStatus.CONFIRMED);
  }));

  // ═════════════════════════ FIX 6 — reschedule re-confirm ═════════════════

  it('9. reschedule re-confirms when auto-accept is on', runTest(async () => {
    const { provider, services } = await classicProvider();
    const { token } = await createTestClient(ctx.dataSource);

    const created = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);
    expect(created.body.booking.status).toBe(BookingStatus.PENDING);

    await setAutoAccept(provider.id, true);

    const moved = await reschedule(token, created.body.booking.id, {
      scheduledDate: WED(),
      scheduledTime: '13:00',
    }).expect(200);

    expect(moved.body.status).toBe(BookingStatus.CONFIRMED);
    const row = await bookingRow(created.body.booking.id);
    expect(row.status).toBe(BookingStatus.CONFIRMED);
    expect(row.scheduledTime).toBe('13:00:00');
  }));

  it('10. reschedule stays PENDING when auto-accept is off', runTest(async () => {
    const { provider, services } = await classicProvider();
    const { token } = await createTestClient(ctx.dataSource);

    const created = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);

    const moved = await reschedule(token, created.body.booking.id, {
      scheduledDate: WED(),
      scheduledTime: '13:00',
    }).expect(200);

    expect(moved.body.status).toBe(BookingStatus.PENDING);
    const row = await bookingRow(created.body.booking.id);
    expect(row.status).toBe(BookingStatus.PENDING);
  }));

  // ═════════════════════════ FIX 2 — provider self-service ═════════════════

  it('11. PATCH /providers/me sets and reads the flag', runTest(async () => {
    const { token, provider } = await classicProvider();

    await patchProviderMe(token, { autoAcceptBookings: true }).expect(200);
    expect(await autoAcceptOf(provider.id)).toBe(true);

    const me = await getProviderMe(token).expect(200);
    expect(me.body.autoAcceptBookings).toBe(true);

    await patchProviderMe(token, { autoAcceptBookings: false }).expect(200);
    expect(await autoAcceptOf(provider.id)).toBe(false);
  }));

  // ═════════════════════════ FIX 7 — admin toggle + public profile ═════════

  it('12. admin endpoint sets the flag, writes an audit entry, and rejects a non-admin with 403', runTest(async () => {
    const { provider } = await classicProvider();
    const { token: adminToken } = await createTestAdmin(ctx.dataSource);
    const { token: clientToken } = await createTestClient(ctx.dataSource);

    await adminSetAutoAccept(adminToken, provider.id, { enabled: true }).expect(200);
    expect(await autoAcceptOf(provider.id)).toBe(true);

    const audit = await getAuditRows(provider.id, 'admin.provider.auto_accept');
    expect(audit.length).toBe(1);
    expect(audit[0].target).toBe(provider.id);

    await adminSetAutoAccept(clientToken, provider.id, { enabled: false }).expect(403);
  }));

  it('13. public profile exposes autoAcceptBookings', runTest(async () => {
    const { provider } = await classicProvider();
    expect((PUBLIC_PROVIDER_PROFILE_KEYS as readonly string[]).includes('autoAcceptBookings')).toBe(true);

    const before = await getPublicProfile(provider.id).expect(200);
    expect(before.body.autoAcceptBookings).toBe(false);

    await setAutoAccept(provider.id, true);
    const after = await getPublicProfile(provider.id).expect(200);
    expect(after.body.autoAcceptBookings).toBe(true);
  }));

  // ═════════════════════════ HAI-53 — CodeRabbit fixes ═════════════════════

  const FOREIGN_SERVICE_MESSAGE = 'Eine oder mehrere Leistungen gehören nicht zu diesem Anbieter.';

  it('14. a service from another provider is rejected with 400 and no booking (auto-accept off and on)', runTest(async () => {
    const { provider: providerA } = await classicProvider();
    const { provider: providerB, services: servicesB } = await classicProvider();
    const { token } = await createTestClient(ctx.dataSource);

    const foreignOff = await postBooking(token, {
      providerId: providerA.id,
      serviceIds: [servicesB[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    });
    expect(foreignOff.status).toBe(400);
    expect(foreignOff.body.message).toBe(FOREIGN_SERVICE_MESSAGE);

    await setAutoAccept(providerA.id, true);
    const foreignOn = await postBooking(token, {
      providerId: providerA.id,
      serviceIds: [servicesB[0].id],
      scheduledDate: WED(),
      scheduledTime: '13:00',
      isMobile: false,
    });
    expect(foreignOn.status).toBe(400);
    expect(foreignOn.body.message).toBe(FOREIGN_SERVICE_MESSAGE);

    const count = await ctx.dataSource
      .getRepository(Booking)
      .count({ where: { providerId: providerA.id } });
    expect(count).toBe(0);
  }));

  it('15. an inactive service is rejected with 400', runTest(async () => {
    const { provider, services } = await classicProvider();
    const { token } = await createTestClient(ctx.dataSource);
    await ctx.dataSource.getRepository(Service).update(services[0].id, { isActive: false });

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(FOREIGN_SERVICE_MESSAGE);
    expect(
      await ctx.dataSource.getRepository(Booking).count({ where: { providerId: provider.id } }),
    ).toBe(0);
  }));

  it('16. reschedule of an already-CONFIRMED booking with auto-accept off → PENDING, no confirm side effects', runTest(async () => {
    const { provider, services, staff, clientUser, clientToken } = await salonWithTeam(['Anna']);
    await setAutoAccept(provider.id, true);
    await setStaffEmail(staff[0].id, 'anna@example.test');

    const created = await postBooking(clientToken, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
      staffId: staff[0].id,
    }).expect(201);
    expect(created.body.booking.status).toBe(BookingStatus.CONFIRMED);

    const pushesAfterCreate = (await notificationsFor(clientUser.id)).filter(
      (n) => n.type === 'booking_confirmed',
    ).length;
    const mailsAfterCreate = mailsTo('anna@example.test').length;
    expect(pushesAfterCreate).toBe(1);
    expect(mailsAfterCreate).toBe(1);

    await setAutoAccept(provider.id, false);
    const moved = await reschedule(clientToken, created.body.booking.id, {
      scheduledDate: WED(),
      scheduledTime: '13:00',
    }).expect(200);
    expect(moved.body.status).toBe(BookingStatus.PENDING);

    // This operation did NOT confirm, so it must add no confirm push and no staff mail.
    const pushesAfterMove = (await notificationsFor(clientUser.id)).filter(
      (n) => n.type === 'booking_confirmed',
    ).length;
    expect(pushesAfterMove).toBe(pushesAfterCreate);
    expect(mailsTo('anna@example.test').length).toBe(mailsAfterCreate);
  }));

  it('17. an auto-confirmed reschedule uses the "(automatisch bestätigt)" owner copy', runTest(async () => {
    const { provider, services } = await classicProvider();
    const { token } = await createTestClient(ctx.dataSource);

    const created = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);
    expect(created.body.booking.status).toBe(BookingStatus.PENDING);

    await setAutoAccept(provider.id, true);
    const moved = await reschedule(token, created.body.booking.id, {
      scheduledDate: WED(),
      scheduledTime: '13:00',
    }).expect(200);
    expect(moved.body.status).toBe(BookingStatus.CONFIRMED);

    const ownerResched = (await notificationsFor(provider.userId)).filter(
      (n) => n.type === 'booking_rescheduled',
    );
    expect(ownerResched.length).toBe(1);
    expect(ownerResched[0].titleDe).toBe('Termin verschoben (automatisch bestätigt)');
    expect(ownerResched[0].titleEn).toBe('Appointment moved (confirmed automatically)');
  }));

  it('18. a database error while re-confirming on reschedule is rethrown, not hidden as PENDING', runTest(async () => {
    const { provider, services } = await classicProvider();
    const { token } = await createTestClient(ctx.dataSource);

    const created = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);
    expect(created.body.booking.status).toBe(BookingStatus.PENDING);

    await setAutoAccept(provider.id, true);
    const staffService = ctx.module.get(StaffService) as any;
    jest
      .spyOn(staffService, 'pickFreeStaffForBooking')
      .mockRejectedValue(new Error('db boom'));

    const moved = await reschedule(token, created.body.booking.id, {
      scheduledDate: WED(),
      scheduledTime: '13:00',
    });
    expect(moved.status).toBe(500);

    // The whole move rolled back: the row keeps its original time and status.
    const row = await bookingRow(created.body.booking.id);
    expect(row.scheduledTime).toBe('11:00:00');
    expect(row.status).toBe(BookingStatus.PENDING);
  }));

  it('19. NoStaffAvailable while re-confirming falls back to PENDING and keeps the booking', runTest(async () => {
    const { provider, services, staff, clientToken } = await salonWithTeam(['Anna']);
    await setAutoAccept(provider.id, true);

    const created = await postBooking(clientToken, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
      staffId: staff[0].id,
    }).expect(201);
    expect(created.body.booking.status).toBe(BookingStatus.CONFIRMED);

    const staffService = ctx.module.get(StaffService) as any;
    // 1st call = the move's own conflict check (passes); later calls = the re-confirm (nobody free).
    jest
      .spyOn(staffService, 'isStaffFreeForBooking')
      .mockResolvedValueOnce({ teamMode: true, eligible: true, free: true })
      .mockResolvedValue({ teamMode: true, eligible: true, free: false });
    jest
      .spyOn(staffService, 'pickFreeStaffForBooking')
      .mockResolvedValue({ teamMode: true, staffId: null });

    const moved = await reschedule(clientToken, created.body.booking.id, {
      scheduledDate: WED(),
      scheduledTime: '13:00',
    }).expect(200);
    expect(moved.body.status).toBe(BookingStatus.PENDING);

    const row = await bookingRow(created.body.booking.id);
    expect(row.status).toBe(BookingStatus.PENDING);
    expect(row.scheduledTime).toBe('13:00:00');
  }));

  it('20. PATCH /providers/me rejects autoAcceptBookings: null with 400 (omitting stays allowed)', runTest(async () => {
    const { provider, token } = await classicProvider();

    const rejected = await patchProviderMe(token, { autoAcceptBookings: null });
    expect(rejected.status).toBe(400);

    // Omitting the field is still fine.
    await patchProviderMe(token, { businessName: 'Still Fine' }).expect(200);

    // The admin DTO also rejects null.
    const { token: adminToken } = await createTestAdmin(ctx.dataSource);
    const adminRejected = await adminSetAutoAccept(adminToken, provider.id, { enabled: null });
    expect(adminRejected.status).toBe(400);
  }));

  // ═════════════════════════ HAI-54 — round 2 CodeRabbit fixes ═════════════════════

  it('21. a team reschedule of a legacy unassigned booking with nobody free → PENDING with staffId null', runTest(async () => {
    const { provider, services, staff, clientToken } = await salonWithTeam(['Anna']);

    const created = await postBooking(clientToken, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
      staffId: staff[0].id,
    }).expect(201);
    expect(created.body.booking.status).toBe(BookingStatus.PENDING);

    // A legacy unassigned booking: no person stored yet.
    await ctx.dataSource.query('UPDATE bookings SET "staffId" = NULL WHERE id = $1', [
      created.body.booking.id,
    ]);

    await setAutoAccept(provider.id, true);
    const staffService = ctx.module.get(StaffService) as any;
    // Nobody is free for the new slot, so the legacy pick returns no person.
    jest
      .spyOn(staffService, 'pickFreeStaffForBooking')
      .mockResolvedValue({ teamMode: true, staffId: null });

    const moved = await reschedule(clientToken, created.body.booking.id, {
      scheduledDate: WED(),
      scheduledTime: '13:00',
    }).expect(200);
    expect(moved.body.status).toBe(BookingStatus.PENDING);

    const row = await bookingRow(created.body.booking.id);
    expect(row.status).toBe(BookingStatus.PENDING);
    expect(row.staffId).toBeNull();
  }));

  it('22. a legacy booking holding a foreign service is not auto-confirmed on reschedule (stays PENDING)', runTest(async () => {
    const { provider: providerA, services: servicesA } = await classicProvider();
    const { services: servicesB } = await classicProvider();
    const { token } = await createTestClient(ctx.dataSource);

    const created = await postBooking(token, {
      providerId: providerA.id,
      serviceIds: [servicesA[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);
    expect(created.body.booking.status).toBe(BookingStatus.PENDING);

    // Simulate a legacy booking that (before the ownership fix) holds another provider's service.
    await ctx.dataSource.query(
      'UPDATE booking_services SET "servicesId" = $1 WHERE "bookingsId" = $2',
      [servicesB[0].id, created.body.booking.id],
    );

    await setAutoAccept(providerA.id, true);
    const moved = await reschedule(token, created.body.booking.id, {
      scheduledDate: WED(),
      scheduledTime: '13:00',
    }).expect(200);
    expect(moved.body.status).toBe(BookingStatus.PENDING);

    const row = await bookingRow(created.body.booking.id);
    expect(row.status).toBe(BookingStatus.PENDING);
  }));

  it('23. a profile PATCH does not undo an admin auto-accept toggle made in between', runTest(async () => {
    const { provider, token } = await classicProvider();
    await setAutoAccept(provider.id, true);

    // While the PATCH runs (after it loads the row, before it saves), an admin flips the flag.
    // The geocoder runs in exactly that window, so use it to simulate the change.
    const geocoder = ctx.fakeGeocodingService as any;
    const original = geocoder.geocodeAddress.bind(geocoder);
    jest.spyOn(geocoder, 'geocodeAddress').mockImplementation(async (addr: any) => {
      await setAutoAccept(provider.id, false);
      return original(addr);
    });

    await patchProviderMe(token, { street: 'Neue Straße' }).expect(200);

    // The admin's change survives; the stale snapshot must not be written back.
    expect(await autoAcceptOf(provider.id)).toBe(false);
  }));

  it('24. a replay after the service was deactivated still returns the stored booking; a new booking rejects it', runTest(async () => {
    const { provider, services } = await classicProvider();
    const { token } = await createTestClient(ctx.dataSource);
    const body = {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    };

    const first = await postBooking(token, body).expect(201);

    // The service is deactivated after the first request.
    await ctx.dataSource.getRepository(Service).update(services[0].id, { isActive: false });

    // The replay of the SAME request still returns the stored booking.
    const replay = await postBooking(token, body).expect(201);
    expect(replay.body.booking.id).toBe(first.body.booking.id);

    // A NEW booking with the inactive service is still rejected.
    const fresh = await postBooking(token, { ...body, scheduledTime: '13:00' });
    expect(fresh.status).toBe(400);
  }));

  it('25. runConfirmedBookingSideEffects on a CANCELLED booking sends no confirmation push', runTest(async () => {
    const { provider, services } = await classicProvider();
    await setAutoAccept(provider.id, true);
    const { user: clientUser, token: clientToken } = await createTestClient(ctx.dataSource);

    const created = await postBooking(clientToken, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);
    expect(created.body.booking.status).toBe(BookingStatus.CONFIRMED);

    const before = (await notificationsFor(clientUser.id)).filter(
      (n) => n.type === 'booking_confirmed',
    ).length;
    expect(before).toBe(1);

    await ctx.dataSource
      .getRepository(Booking)
      .update(created.body.booking.id, { status: BookingStatus.CANCELLED });

    const bookingsService = ctx.module.get(BookingsService) as any;
    await bookingsService.runConfirmedBookingSideEffects(created.body.booking.id);

    const after = (await notificationsFor(clientUser.id)).filter(
      (n) => n.type === 'booking_confirmed',
    ).length;
    expect(after).toBe(before);
  }));

  // ═════════════════════════ HAI-55 — no service on a booking ═════════════════════

  it('26. create with an empty serviceIds is rejected (auto-accept ON), nothing is stored', runTest(async () => {
    const { provider } = await classicProvider();
    await setAutoAccept(provider.id, true);
    const { token } = await createTestClient(ctx.dataSource);

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    });
    expect(res.status).toBe(400);

    // No booking (and therefore no revealed address) was created.
    expect(await ctx.dataSource.getRepository(Booking).count()).toBe(0);
  }));

  it('27. create with an empty serviceIds is rejected (auto-accept OFF), nothing is stored', runTest(async () => {
    const { provider } = await classicProvider();
    const { token } = await createTestClient(ctx.dataSource);

    const res = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    });
    expect(res.status).toBe(400);

    expect(await ctx.dataSource.getRepository(Booking).count()).toBe(0);
  }));

  it('28. rescheduling a zero-service booking does not auto-confirm it (stays PENDING)', runTest(async () => {
    const { provider, services } = await classicProvider();
    const { token } = await createTestClient(ctx.dataSource);

    const created = await postBooking(token, {
      providerId: provider.id,
      serviceIds: [services[0].id],
      scheduledDate: WED(),
      scheduledTime: '11:00',
      isMobile: false,
    }).expect(201);
    expect(created.body.booking.status).toBe(BookingStatus.PENDING);

    // A legacy booking that lost its service association.
    await ctx.dataSource.query('DELETE FROM booking_services WHERE "bookingsId" = $1', [
      created.body.booking.id,
    ]);

    await setAutoAccept(provider.id, true);
    const moved = await reschedule(token, created.body.booking.id, {
      scheduledDate: WED(),
      scheduledTime: '13:00',
    }).expect(200);
    expect(moved.body.status).toBe(BookingStatus.PENDING);

    const row = await bookingRow(created.body.booking.id);
    expect(row.status).toBe(BookingStatus.PENDING);
  }));
});
