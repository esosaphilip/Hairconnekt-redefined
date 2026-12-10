import request from 'supertest';
import {
  createTestApp,
  closeTestApp,
  truncateAllTables,
  isDatabaseAvailable,
  TestAppContext,
} from './test-bootstrap';
import { createTestProvider, createTestClient, futureDate } from './test-factories';
import { Booking, BookingStatus } from '../src/entities/booking.entity';
import { Staff } from '../src/entities/staff.entity';
import {
  getSalonTeamMode,
  getSalonTeamModeProviderIds,
  isTeamFeatureEnabled,
  describeSalonTeamMode,
} from '../src/common/utils/salon-team-mode.util';

/** Seven-day staff schedule; `openDays` are open (09:00–18:00) by default. */
function staffSchedule(openDays: number[], open = '09:00', close = '18:00') {
  return Array.from({ length: 7 }, (_, day) => {
    const isOpen = openDays.includes(day);
    return {
      dayOfWeek: day,
      isOpen,
      ...(isOpen ? { openTime: open, closeTime: close } : {}),
    };
  });
}

/** Seven-day salon availability payload. */
function salonSchedule(openDays: number[], open = '08:00', close = '20:00') {
  return Array.from({ length: 7 }, (_, day) => {
    const isOpen = openDays.includes(day);
    return {
      dayOfWeek: day,
      isOpen,
      ...(isOpen ? { openTime: open, closeTime: close } : {}),
    };
  });
}

describe('T23: Salon & Barbershop B1 — feature switch, team model, owner endpoints', () => {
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

  // ── §0.1 switch helper (pure, no DB) ──────────────────────────────────────
  describe('feature switch helper', () => {
    it('missing value → off', () => {
      setMode(undefined);
      expect(getSalonTeamMode()).toEqual({ mode: 'off', unknown: false });
      expect(isTeamFeatureEnabled('any-id')).toBe(false);
    });

    it('explicit off → disabled', () => {
      setMode('off');
      expect(getSalonTeamMode().mode).toBe('off');
      expect(isTeamFeatureEnabled('any-id')).toBe(false);
    });

    it('unknown value → off with warning flag', () => {
      setMode('banana');
      expect(getSalonTeamMode()).toEqual({ mode: 'off', unknown: true });
      expect(isTeamFeatureEnabled('any-id')).toBe(false);
    });

    it('allowlist → only listed ids, ids trimmed', () => {
      setMode('allowlist', ' id-a , id-b ,');
      expect(getSalonTeamModeProviderIds()).toEqual(['id-a', 'id-b']);
      expect(isTeamFeatureEnabled('id-a')).toBe(true);
      expect(isTeamFeatureEnabled('id-b')).toBe(true);
      expect(isTeamFeatureEnabled('id-c')).toBe(false);
      expect(describeSalonTeamMode()).toBe('allowlist (2 ids)');
    });

    it('allowlist without ids → nobody enabled', () => {
      setMode('allowlist', '');
      expect(isTeamFeatureEnabled('id-a')).toBe(false);
      expect(describeSalonTeamMode()).toBe('allowlist (0 ids)');
    });

    it('on → every provider enabled', () => {
      setMode('on');
      expect(getSalonTeamMode().mode).toBe('on');
      expect(isTeamFeatureEnabled('id-a')).toBe(true);
      expect(describeSalonTeamMode()).toBe('on');
    });
  });

  // ── Switch enforcement on endpoints ───────────────────────────────────────
  it('returns 403 FEATURE_DISABLED on staff endpoints when the switch is off', runTest(async () => {
    setMode('off');
    const { token, services } = await createTestProvider(ctx.dataSource);

    const listRes = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
    expect(listRes.body.errorCode).toBe('FEATURE_DISABLED');

    const createRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1, 2, 3]),
      })
      .expect(403);
    expect(createRes.body.errorCode).toBe('FEATURE_DISABLED');
  }));

  it('serves setup-status with featureEnabled:false when the switch is off', runTest(async () => {
    setMode('off');
    const { token } = await createTestProvider(ctx.dataSource);

    const res = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/setup-status')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(res.body.featureEnabled).toBe(false);
    expect(res.body.teamMode).toBe(false);
    expect(res.body.bookable).toBe(false);
  }));

  it('allowlist enables exactly the listed provider', runTest(async () => {
    const { token, provider } = await createTestProvider(ctx.dataSource);

    setMode('allowlist', 'some-other-id');
    await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    setMode('allowlist', provider.id);
    const res = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(Array.isArray(res.body)).toBe(true);
  }));

  // ── Create / list ─────────────────────────────────────────────────────────
  it('creates and lists a team member with services, schedule and emailStatus', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);

    const createRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1, 2, 3, 4, 5]),
      })
      .expect(201);

    expect(createRes.body.displayName).toBe('Anna');
    expect(createRes.body.emailStatus).toBe('none');
    expect(createRes.body.upcomingBookingCount).toBe(0);
    expect(createRes.body.services).toEqual([
      { id: services[0].id, name: services[0].name },
    ]);
    expect(createRes.body.schedule).toHaveLength(7);

    const listRes = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(listRes.body).toHaveLength(1);
    expect(listRes.body[0].id).toBe(createRes.body.id);
  }));

  it('rejects validation: name length, e-mail format, empty services, no open day', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const base = { displayName: 'Anna', serviceIds: [services[0].id], schedule: staffSchedule([1]) };

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...base, displayName: '' })
      .expect(400);

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...base, displayName: 'x'.repeat(61) })
      .expect(400);

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...base, email: 'not-an-email', emailConsent: true })
      .expect(400);

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...base, serviceIds: [] })
      .expect(400);

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...base, schedule: staffSchedule([]) })
      .expect(400);
  }));

  it('requires consent for an e-mail and rejects services of another provider', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const other = await createTestProvider(ctx.dataSource);

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        email: 'anna@example.test',
        emailConsent: false,
        serviceIds: [services[0].id],
        schedule: staffSchedule([1]),
      })
      .expect(400);

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [other.services[0].id],
        schedule: staffSchedule([1]),
      })
      .expect(400);
  }));

  it('rejects staff hours outside salon hours', runTest(async () => {
    setMode('on');
    // Factory salon: 08:00–20:00 every day.
    const { token, services } = await createTestProvider(ctx.dataSource);

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1], '07:00', '09:00'),
      })
      .expect(400);
  }));

  it('owner entry: created once, no e-mail, second owner rejected', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const payload = {
      displayName: 'Inhaberin',
      serviceIds: [services[0].id],
      schedule: staffSchedule([1, 2, 3]),
      isOwner: true,
    };

    const ownerRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send(payload)
      .expect(201);
    expect(ownerRes.body.isOwner).toBe(true);

    // Owner entry may not carry an e-mail.
    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Zweiter Inhaber',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1]),
        isOwner: true,
        email: 'owner@example.test',
        emailConsent: true,
      })
      .expect(400);

    // Second owner (no e-mail) → conflict.
    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Zweiter Inhaber',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1]),
        isOwner: true,
      })
      .expect(409);
  }));

  // ── Update ────────────────────────────────────────────────────────────────
  it('updates isBookable (returns upcomingBookingCount) and e-mail consent rules', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1]),
      })
      .expect(201);
    const staffId = created.body.id;

    const patchBookable = await request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/staff/${staffId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ isBookable: false })
      .expect(200);
    expect(patchBookable.body.isBookable).toBe(false);
    expect(patchBookable.body.upcomingBookingCount).toBe(0);

    // Setting an e-mail without consent → 400.
    await request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/staff/${staffId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'anna@example.test', emailConsent: false })
      .expect(400);

    // With consent → emailStatus active.
    const patchEmail = await request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/staff/${staffId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'anna@example.test', emailConsent: true })
      .expect(200);
    expect(patchEmail.body.emailStatus).toBe('active');

    // Opt-out (e.g. via unsubscribe later) → emailStatus off.
    await ctx.dataSource.getRepository(Staff).update(staffId, { emailOptOutAt: new Date() });
    const afterOptOut = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(afterOptOut.body[0].emailStatus).toBe('off');
  }));

  // ── Delete + future bookings ──────────────────────────────────────────────
  it('delete is blocked by a future booking (409 with list) and soft-deletes otherwise', runTest(async () => {
    setMode('on');
    const { token, provider, services } = await createTestProvider(ctx.dataSource);
    const { user: client } = await createTestClient(ctx.dataSource);

    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1, 2, 3, 4, 5, 6]),
      })
      .expect(201);
    const staffId = created.body.id;

    const date = futureDate(7);
    await ctx.dataSource.getRepository(Booking).save(
      ctx.dataSource.getRepository(Booking).create({
        bookingNumber: `HC-${date.replace(/-/g, '')}-9001`,
        clientId: client.id,
        providerId: provider.id,
        status: BookingStatus.CONFIRMED,
        scheduledDate: date,
        scheduledTime: '10:00',
        totalPrice: 60,
        services: [services[0]],
        staffId,
      }),
    );

    const blocked = await request(ctx.app.getHttpServer())
      .delete(`/api/v1/providers/me/staff/${staffId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(409);
    expect(blocked.body.errorCode).toBe('STAFF_HAS_FUTURE_BOOKINGS');
    expect(blocked.body.bookings).toHaveLength(1);
    expect(blocked.body.bookings[0]).toMatchObject({
      date,
      time: '10:00',
      clientDisplayName: 'Test C.',
    });
    expect(blocked.body.bookings[0].id).toBeDefined();

    // No future booking → soft delete.
    await ctx.dataSource.getRepository(Booking).delete({ staffId });
    const ok = await request(ctx.app.getHttpServer())
      .delete(`/api/v1/providers/me/staff/${staffId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(ok.body).toEqual({ deleted: true });

    const listRes = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(listRes.body).toHaveLength(0);
  }));

  // ── Absences ──────────────────────────────────────────────────────────────
  it('creates an absence with conflicts and deletes it', runTest(async () => {
    setMode('on');
    const { token, provider, services } = await createTestProvider(ctx.dataSource);
    const { user: client } = await createTestClient(ctx.dataSource);

    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1, 2, 3, 4, 5, 6]),
      })
      .expect(201);
    const staffId = created.body.id;

    const date = futureDate(7);
    await ctx.dataSource.getRepository(Booking).save(
      ctx.dataSource.getRepository(Booking).create({
        bookingNumber: `HC-${date.replace(/-/g, '')}-9002`,
        clientId: client.id,
        providerId: provider.id,
        status: BookingStatus.PENDING,
        scheduledDate: date,
        scheduledTime: '11:00',
        totalPrice: 60,
        services: [services[0]],
        staffId,
      }),
    );

    const absenceRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/providers/me/staff/${staffId}/absences`)
      .set('Authorization', `Bearer ${token}`)
      .send({ startDate: date, endDate: date, reason: 'Urlaub' })
      .expect(201);

    expect(absenceRes.body.isAllDay).toBe(true);
    expect(absenceRes.body.reason).toBe('Urlaub');
    expect(absenceRes.body.conflicts).toHaveLength(1);
    expect(absenceRes.body.conflicts[0].id).toBeDefined();

    await request(ctx.app.getHttpServer())
      .delete(`/api/v1/providers/me/staff/${staffId}/absences/${absenceRes.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);
  }));

  it('rejects an invalid absence reason', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1]),
      })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/providers/me/staff/${created.body.id}/absences`)
      .set('Authorization', `Bearer ${token}`)
      .send({ startDate: futureDate(7), endDate: futureDate(7), reason: 'Mittagspause' })
      .expect(400);
  }));

  // ── Setup status ──────────────────────────────────────────────────────────
  it('setup-status reports missing staff/services/hours and becomes bookable', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);

    const empty = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/setup-status')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(empty.body.featureEnabled).toBe(true);
    expect(empty.body.teamMode).toBe(false);
    expect(empty.body.bookable).toBe(false);
    expect(empty.body.missing).toEqual(expect.arrayContaining(['staff', 'services', 'hours']));

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1, 2, 3, 4, 5]),
      })
      .expect(201);

    const ready = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/setup-status')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(ready.body.teamMode).toBe(true);
    expect(ready.body.bookable).toBe(true);
    expect(ready.body.missing).toEqual([]);
  }));

  // ── Salon hours clipping (team mode) ──────────────────────────────────────
  it('clips staff days to the new salon hours in team mode', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);

    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1, 2, 3, 4, 5], '09:00', '18:00'),
      })
      .expect(201);

    // New salon hours: Monday (1) closed, rest 10:00–16:00 (inside staff 09–18).
    const res = await request(ctx.app.getHttpServer())
      .put('/api/v1/providers/me/availability')
      .set('Authorization', `Bearer ${token}`)
      .send({ schedule: salonSchedule([0, 2, 3, 4, 5, 6], '10:00', '16:00') })
      .expect(200);

    expect(res.body.clippedStaff).toEqual([{ id: created.body.id, displayName: 'Anna' }]);

    const listRes = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const schedule = listRes.body[0].schedule as Array<{
      dayOfWeek: number;
      isOpen: boolean;
      openTime: string | null;
      closeTime: string | null;
    }>;
    const monday = schedule.find((d) => d.dayOfWeek === 1)!;
    const tuesday = schedule.find((d) => d.dayOfWeek === 2)!;
    expect(monday.isOpen).toBe(false);
    expect(tuesday.isOpen).toBe(true);
    expect(tuesday.openTime).toBe('10:00');
    expect(tuesday.closeTime).toBe('16:00');
  }));

  // ── Classic mode golden rule: unchanged response keys ─────────────────────
  it('classic availability update returns exactly the same keys as before', runTest(async () => {
    setMode('off');
    const { token } = await createTestProvider(ctx.dataSource);

    const res = await request(ctx.app.getHttpServer())
      .put('/api/v1/providers/me/availability')
      .set('Authorization', `Bearer ${token}`)
      .send({ schedule: salonSchedule([1, 2, 3, 4, 5]) })
      .expect(200);

    expect(Object.keys(res.body).sort()).toEqual(['bufferMinutes', 'schedule']);
    expect(res.body.clippedStaff).toBeUndefined();
  }));

  it('team-mode availability update keeps the classic keys and adds clippedStaff', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);

    // Team mode requires ≥1 non-deleted staff row.
    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1, 2, 3, 4, 5], '09:00', '18:00'),
      })
      .expect(201);

    const res = await request(ctx.app.getHttpServer())
      .put('/api/v1/providers/me/availability')
      .set('Authorization', `Bearer ${token}`)
      .send({ schedule: salonSchedule([1, 2, 3, 4, 5]) })
      .expect(200);

    expect(Object.keys(res.body).sort()).toEqual(['bufferMinutes', 'clippedStaff', 'schedule']);
    expect(res.body.clippedStaff).toEqual([]);
  }));

  // ── Migration up / down / up ──────────────────────────────────────────────
  it('migration up → down → up works on the test DB', runTest(async () => {
    const tableExists = async (name: string): Promise<boolean> => {
      const rows = await ctx.dataSource.query(`SELECT to_regclass($1) AS t`, [`public.${name}`]);
      return rows[0].t !== null;
    };

    expect(await tableExists('staff')).toBe(true);

    await ctx.dataSource.undoLastMigration({ transaction: 'each' });
    expect(await tableExists('staff')).toBe(false);
    expect(await tableExists('staff_schedules')).toBe(false);
    expect(await tableExists('staff_services')).toBe(false);

    await ctx.dataSource.runMigrations({ transaction: 'each' });
    expect(await tableExists('staff')).toBe(true);
    expect(await tableExists('staff_schedules')).toBe(true);
    expect(await tableExists('staff_services')).toBe(true);
  }));
});
