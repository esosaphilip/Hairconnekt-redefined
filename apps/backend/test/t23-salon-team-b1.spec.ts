import request from 'supertest';
import {
  createTestApp,
  closeTestApp,
  truncateAllTables,
  isDatabaseAvailable,
  TestAppContext,
} from './test-bootstrap';
import { createTestProvider, createTestClient, futureDate, futureDateOnWeekday } from './test-factories';
import { Booking, BookingStatus } from '../src/entities/booking.entity';
import { Staff } from '../src/entities/staff.entity';
import { TimeBlock } from '../src/entities/time-block.entity';
import { ProviderType } from '../src/entities/provider.entity';
import { StaffService } from '../src/providers/staff.service';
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

  // Review HAI-8 #6: a weekday may not appear twice in the schedule.
  it('rejects a schedule with a duplicate weekday on create and update', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const duplicate = [
      { dayOfWeek: 1, isOpen: true, openTime: '09:00', closeTime: '18:00' },
      { dayOfWeek: 1, isOpen: false },
    ];

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Anna', serviceIds: [services[0].id], schedule: duplicate })
      .expect(400);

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
      .patch(`/api/v1/providers/me/staff/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ schedule: duplicate })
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

  // Review HAI-8 #1: the owner entry may be removed and created again.
  it('owner entry can be re-added after a soft delete', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const payload = {
      displayName: 'Inhaberin',
      serviceIds: [services[0].id],
      schedule: staffSchedule([1, 2, 3]),
      isOwner: true,
    };

    const first = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send(payload)
      .expect(201);

    await request(ctx.app.getHttpServer())
      .delete(`/api/v1/providers/me/staff/${first.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const again = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send(payload)
      .expect(201);
    expect(again.body.isOwner).toBe(true);
    expect(again.body.id).not.toBe(first.body.id);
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

  // Review HAI-8 #4: editing an unchanged e-mail must not demand consent again, and
  // an explicit consent re-confirms the e-mail (clearing a previous opt-out).
  it('an unchanged e-mail edits other fields without consent and re-consent clears the opt-out', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1]),
        email: 'anna@example.test',
        emailConsent: true,
      })
      .expect(201);
    const staffId = created.body.id;
    expect(created.body.emailStatus).toBe('active');

    // Same e-mail, no emailConsent flag → no error, e-mail stays active.
    const patchName = await request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/staff/${staffId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Anna B.', email: 'anna@example.test' })
      .expect(200);
    expect(patchName.body.displayName).toBe('Anna B.');
    expect(patchName.body.emailStatus).toBe('active');

    // Opt-out (e.g. via unsubscribe) → off.
    await ctx.dataSource.getRepository(Staff).update(staffId, { emailOptOutAt: new Date() });
    const afterOptOut = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(afterOptOut.body[0].emailStatus).toBe('off');

    // Re-consent with the same e-mail → active again and opt-out cleared.
    const reConsent = await request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/staff/${staffId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'anna@example.test', emailConsent: true })
      .expect(200);
    expect(reConsent.body.emailStatus).toBe('active');

    const reloaded = await ctx.dataSource.getRepository(Staff).findOneByOrFail({ id: staffId });
    expect(reloaded.emailOptOutAt).toBeNull();
    expect(reloaded.emailConsentAt).not.toBeNull();
  }));

  // Review HAI-8 #5: the owner entry may never carry an e-mail, also on update.
  it('the owner entry rejects an e-mail on update', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const ownerRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Inhaberin',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1]),
        isOwner: true,
      })
      .expect(201);

    const res = await request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/staff/${ownerRes.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'owner@example.test', emailConsent: true })
      .expect(400);
    expect(res.body.message).toBe('Der Inhaber-Eintrag darf keine E-Mail-Adresse haben.');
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

  // Post-commit review: a staff absence is stored as a `time_blocks` row with `staffId`
  // set. It must never be read as a provider-wide block — otherwise one person's holiday
  // blanks the whole salon's public slots (and blocks every booking).
  it('a staff absence does not blank the whole salon slots, but a provider-wide block does', runTest(async () => {
    setMode('on');
    const { token, provider, services } = await createTestProvider(ctx.dataSource);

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

    // 1.0.7 (HAI-11 fix 2): a team salon answers the no-param (old-app) call with the
    // team engine as "Keine Präferenz" — the union over all bookable people. A second,
    // free person is therefore required to show that one person's holiday removes only
    // her slots and does not blank the whole salon.
    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Nala',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1, 2, 3, 4, 5, 6]),
      })
      .expect(201);

    // HAI-12 #9: `futureDate(7)` can land on a Sunday (the staff does not work Sundays),
    // which would blank the baseline. Use a working weekday instead.
    const date = futureDateOnWeekday(3, 7);

    const baseline = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/slots?date=${date}`)
      .expect(200);
    expect(baseline.body.slots.length).toBeGreaterThan(0);

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/providers/me/staff/${staffId}/absences`)
      .set('Authorization', `Bearer ${token}`)
      .send({ startDate: date, endDate: date, reason: 'Urlaub' })
      .expect(201);

    const afterStaffAbsence = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/slots?date=${date}`)
      .expect(200);
    expect(afterStaffAbsence.body.slots.length).toBeGreaterThan(0);

    // A genuine provider-wide all-day block (staffId NULL) still blanks the whole day.
    const blockRepo = ctx.dataSource.getRepository(TimeBlock);
    await blockRepo.save(
      blockRepo.create({
        providerId: provider.id,
        startDate: date,
        endDate: date,
        isAllDay: true,
        reason: 'Sonstiges',
      }),
    );

    const afterProviderBlock = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/${provider.id}/slots?date=${date}`)
      .expect(200);
    expect(afterProviderBlock.body.slots).toHaveLength(0);
  }));

  // Review HAI-8 #2: deleting a staff row must also remove its absences — never
  // leave a block behind that would read as a whole-salon block (staffId NULL).
  it('a hard-deleted staff row also removes its absence rows', runTest(async () => {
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

    const date = futureDate(7);
    const absence = await request(ctx.app.getHttpServer())
      .post(`/api/v1/providers/me/staff/${staffId}/absences`)
      .set('Authorization', `Bearer ${token}`)
      .send({ startDate: date, endDate: date, reason: 'Urlaub' })
      .expect(201);
    const blockId = absence.body.id;

    // Hard-delete the staff row directly (bypasses the soft-delete endpoint) so the
    // FK ON DELETE CASCADE has to remove the child row.
    await ctx.dataSource.getRepository(Staff).delete({ id: staffId });

    const rows = await ctx.dataSource.getRepository(TimeBlock).find({ where: { id: blockId } });
    expect(rows).toHaveLength(0);

    // No orphaned block that would read as a whole-salon block.
    const orphan = await ctx.dataSource.query(
      `SELECT 1 FROM "time_blocks" WHERE "id" = $1 AND "staffId" IS NULL`,
      [blockId],
    );
    expect(orphan).toHaveLength(0);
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
  it('clips against saved salon hours — a weekday missing from the request keeps its hours', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);

    // Staff works Monday (1) + Tuesday (2), 09:00–18:00.
    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1, 2], '09:00', '18:00'),
      })
      .expect(201);

    // Body changes ONLY Monday (10:00–14:00). Tuesday is not in the request → keeps its
    // saved salon hours (factory: 08:00–20:00), so the staff Tuesday must stay unchanged.
    const res = await request(ctx.app.getHttpServer())
      .put('/api/v1/providers/me/availability')
      .set('Authorization', `Bearer ${token}`)
      .send({ schedule: [{ dayOfWeek: 1, isOpen: true, openTime: '10:00', closeTime: '14:00' }] })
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
    expect(monday).toMatchObject({ isOpen: true, openTime: '10:00', closeTime: '14:00' });
    expect(tuesday).toMatchObject({ isOpen: true, openTime: '09:00', closeTime: '18:00' });
  }));

  it('a salon day explicitly closed closes the staff day', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);

    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1, 2], '09:00', '18:00'),
      })
      .expect(201);

    // Monday explicitly closed in the request body.
    const res = await request(ctx.app.getHttpServer())
      .put('/api/v1/providers/me/availability')
      .set('Authorization', `Bearer ${token}`)
      .send({ schedule: [{ dayOfWeek: 1, isOpen: false }] })
      .expect(200);

    expect(res.body.clippedStaff).toEqual([{ id: created.body.id, displayName: 'Anna' }]);

    const listRes = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const monday = (listRes.body[0].schedule as Array<{ dayOfWeek: number; isOpen: boolean }>).find(
      (d) => d.dayOfWeek === 1,
    )!;
    const tuesday = (
      listRes.body[0].schedule as Array<{ dayOfWeek: number; isOpen: boolean; openTime: string | null }>
    ).find((d) => d.dayOfWeek === 2)!;
    expect(monday.isOpen).toBe(false);
    expect(tuesday).toMatchObject({ isOpen: true, openTime: '09:00' });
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

  // ══════════════════════════════════════════════════════════════════════════
  // HAI-9 — CodeRabbit follow-up fixes from PR #65
  // ══════════════════════════════════════════════════════════════════════════

  // HAI-9 #1 — rollback safety: the newer migration's down() deletes staff absences
  // (staffId NOT NULL) while provider-wide blocks stay, and it leaves the B1 tables.
  it('HAI-9 #1: the rollback-safety migration down() deletes staff absences and keeps provider blocks', runTest(async () => {
    setMode('on');
    const { token, provider, services } = await createTestProvider(ctx.dataSource);

    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Anna', serviceIds: [services[0].id], schedule: staffSchedule([1]) })
      .expect(201);
    const staffId = created.body.id;

    const date = futureDate(7);
    await request(ctx.app.getHttpServer())
      .post(`/api/v1/providers/me/staff/${staffId}/absences`)
      .set('Authorization', `Bearer ${token}`)
      .send({ startDate: date, endDate: date, reason: 'Urlaub' })
      .expect(201);

    const blockRepo = ctx.dataSource.getRepository(TimeBlock);
    const providerBlock = await blockRepo.save(
      blockRepo.create({
        providerId: provider.id,
        startDate: date,
        endDate: date,
        isAllDay: true,
        reason: 'Sonstiges',
      }),
    );

    expect(await blockRepo.count()).toBe(2);

    // Stack on top of B1, newest first: HAI-57 BUG-109 code failed-attempts
    // (20261228000000, columns only), HAI-60 BUG-114 email-verification-sent-at
    // (20261227000000, column only), HAI-50 auto-accept (20261215000000, column only),
    // HAI-18 staff e-mail tracking (20261214000000, columns only), HAI-16 pendingSince
    // (20261213000000, column only), HAI-10 index (20261212000000, schema-only), then HAI-9
    // rollback-safety (20261211000000). The schema-only downs touch no data, so they are
    // undone first before the rollback-safety down() deletes the absence.
    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-57 BUG-109 code failed-attempts (columns only)
    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-60 BUG-114 email-verification-sent-at (column only)
    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-50 auto-accept (column only)
    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-18 staff e-mail tracking (columns only)
    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-16 pendingSince (column only)
    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-10 index (schema-only)
    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-9 rollback safety

    const afterDown = await blockRepo.find();
    expect(afterDown).toHaveLength(1);
    expect(afterDown[0].id).toBe(providerBlock.id);
    expect(afterDown[0].staffId).toBeNull();
    // Its down() touches no schema: the B1 team tables are still there.
    const staffTable = await ctx.dataSource.query(`SELECT to_regclass('public."staff"') AS t`);
    expect(staffTable[0].t).not.toBeNull();

    // Restore the migration so the rest of the suite keeps the full schema.
    await ctx.dataSource.runMigrations({ transaction: 'each' });
    const restored = await blockRepo.find();
    expect(restored.map((b) => b.id)).toEqual([providerBlock.id]);
  }));

  // HAI-9 #3 — only salon/barber providers may use the team endpoints.
  it('HAI-9 #3: a non-salon provider type gets 403 FEATURE_DISABLED and featureEnabled:false', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER },
    });

    const listRes = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
    expect(listRes.body.errorCode).toBe('FEATURE_DISABLED');

    const createRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Anna', serviceIds: [services[0].id], schedule: staffSchedule([1]) });
    expect(createRes.status).toBe(403);
    expect(createRes.body.errorCode).toBe('FEATURE_DISABLED');

    const setup = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/setup-status')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(setup.body.featureEnabled).toBe(false);
    expect(setup.body.teamMode).toBe(false);
  }));

  // HAI-9 #4 — clock values must be real wall-clock times.
  it('HAI-9 #4: rejects invalid clock values (24:00, 09:60, 9:00)', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);

    const invalid: Array<[string, string]> = [
      ['24:00', '18:00'],
      ['09:00', '09:60'],
      ['9:00', '18:00'],
    ];
    for (const [open, close] of invalid) {
      await request(ctx.app.getHttpServer())
        .post('/api/v1/providers/me/staff')
        .set('Authorization', `Bearer ${token}`)
        .send({
          displayName: 'Anna',
          serviceIds: [services[0].id],
          schedule: staffSchedule([1], open, close),
        })
        .expect(400);
    }
  }));

  // HAI-9 #5 — displayName is trimmed before validation.
  it('HAI-9 #5: trims displayName and rejects whitespace-only names on create and update', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);

    await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: '   ', serviceIds: [services[0].id], schedule: staffSchedule([1]) })
      .expect(400);

    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: '  Anna  ', serviceIds: [services[0].id], schedule: staffSchedule([1]) })
      .expect(201);
    expect(created.body.displayName).toBe('Anna');

    await request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/staff/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: '   ' })
      .expect(400);
  }));

  // HAI-9 #6 — booleans accept only real JSON booleans.
  it('HAI-9 #6: rejects coerced strings/numbers for boolean fields', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const base = { displayName: 'Anna', serviceIds: [services[0].id] };
    const badValues: unknown[] = ['true', 'false', 1, 0];

    for (const value of badValues) {
      await request(ctx.app.getHttpServer())
        .post('/api/v1/providers/me/staff')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...base, schedule: staffSchedule([1]), emailConsent: value })
        .expect(400);

      await request(ctx.app.getHttpServer())
        .post('/api/v1/providers/me/staff')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...base, schedule: staffSchedule([1]), isOwner: value })
        .expect(400);

      await request(ctx.app.getHttpServer())
        .post('/api/v1/providers/me/staff')
        .set('Authorization', `Bearer ${token}`)
        .send({
          ...base,
          schedule: [{ dayOfWeek: 1, isOpen: value, openTime: '09:00', closeTime: '18:00' }],
        })
        .expect(400);
    }

    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...base, schedule: staffSchedule([1]) })
      .expect(201);

    for (const value of badValues) {
      await request(ctx.app.getHttpServer())
        .patch(`/api/v1/providers/me/staff/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ isBookable: value })
        .expect(400);
      await request(ctx.app.getHttpServer())
        .patch(`/api/v1/providers/me/staff/${created.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ emailConsent: value })
        .expect(400);
    }
  }));

  // HAI-9 #7 — an empty e-mail on PATCH clears address, consent and opt-out.
  it('HAI-9 #7: PATCH with an empty e-mail clears the address, consent and opt-out', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({
        displayName: 'Anna',
        serviceIds: [services[0].id],
        schedule: staffSchedule([1]),
        email: 'anna@example.test',
        emailConsent: true,
      })
      .expect(201);
    expect(created.body.emailStatus).toBe('active');

    const cleared = await request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/staff/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ email: '' })
      .expect(200);
    expect(cleared.body.email).toBeNull();
    expect(cleared.body.emailStatus).toBe('none');

    const row = await ctx.dataSource.getRepository(Staff).findOneByOrFail({ id: created.body.id });
    expect(row.email).toBeNull();
    expect(row.emailConsentAt).toBeNull();
    expect(row.emailOptOutAt).toBeNull();
  }));

  // HAI-9 #8 — null is rejected for non-nullable PATCH fields; avatarUrl may be cleared.
  it('HAI-9 #8: PATCH rejects null for non-nullable fields but allows clearing avatarUrl', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);
    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Anna', serviceIds: [services[0].id], schedule: staffSchedule([1]) })
      .expect(201);
    const staffId = created.body.id;

    for (const body of [
      { displayName: null },
      { serviceIds: null },
      { schedule: null },
      { isBookable: null },
      { emailConsent: null },
    ]) {
      await request(ctx.app.getHttpServer())
        .patch(`/api/v1/providers/me/staff/${staffId}`)
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(400);
    }

    const cleared = await request(ctx.app.getHttpServer())
      .patch(`/api/v1/providers/me/staff/${staffId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ avatarUrl: null })
      .expect(200);
    expect(cleared.body.avatarUrl).toBeNull();
  }));

  // HAI-9 #9 — a salon-hours change and a staff PATCH take the same advisory lock, so
  // they serialise: whatever the order, the staff hours end up inside the salon hours.
  it('HAI-9 #9: a concurrent salon-hours narrowing and staff PATCH keep staff hours inside the salon', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);

    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Anna', serviceIds: [services[0].id], schedule: staffSchedule([1], '09:00', '18:00') })
      .expect(201);
    const staffId = created.body.id;

    const [salonRes, patchRes] = await Promise.all([
      request(ctx.app.getHttpServer())
        .put('/api/v1/providers/me/availability')
        .set('Authorization', `Bearer ${token}`)
        .send({ schedule: [{ dayOfWeek: 1, isOpen: true, openTime: '10:00', closeTime: '12:00' }] }),
      request(ctx.app.getHttpServer())
        .patch(`/api/v1/providers/me/staff/${staffId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ schedule: staffSchedule([1], '09:00', '18:00') }),
    ]);

    expect(salonRes.status).toBe(200);
    // Either the PATCH ran first (200 → clipped afterwards) or it was rejected (400).
    expect([200, 400]).toContain(patchRes.status);

    const listRes = await request(ctx.app.getHttpServer())
      .get('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const monday = (
      listRes.body[0].schedule as Array<{ dayOfWeek: number; isOpen: boolean; openTime: string | null; closeTime: string | null }>
    ).find((d) => d.dayOfWeek === 1)!;
    expect(monday.isOpen).toBe(true);
    expect((monday.openTime ?? '') >= '10:00').toBe(true);
    expect((monday.closeTime ?? '') <= '12:00').toBe(true);
  }));

  // HAI-9 #10 — a failed schedule save must roll the staff row back (no partial create).
  it('HAI-9 #10: a failed schedule save leaves no staff row behind', runTest(async () => {
    setMode('on');
    const { token, services } = await createTestProvider(ctx.dataSource);

    const staffService = ctx.app.get(StaffService);
    const spy = jest.spyOn(
      staffService as unknown as { saveStaffSchedule: (...args: unknown[]) => Promise<void> },
      'saveStaffSchedule',
    );
    spy.mockRejectedValueOnce(new Error('forced schedule failure'));

    const res = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Anna', serviceIds: [services[0].id], schedule: staffSchedule([1]) });
    spy.mockRestore();

    expect(res.status).toBe(500);
    expect(await ctx.dataSource.getRepository(Staff).count()).toBe(0);
  }));

  // HAI-9 #11 — the owner's block list shows only the salon's own blocks.
  it('HAI-9 #11: the provider block list hides staff absences and block delete refuses them', runTest(async () => {
    setMode('on');
    const { token, provider, services } = await createTestProvider(ctx.dataSource);

    const created = await request(ctx.app.getHttpServer())
      .post('/api/v1/providers/me/staff')
      .set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Anna', serviceIds: [services[0].id], schedule: staffSchedule([1]) })
      .expect(201);
    const staffId = created.body.id;

    const date = futureDate(7);
    const absence = await request(ctx.app.getHttpServer())
      .post(`/api/v1/providers/me/staff/${staffId}/absences`)
      .set('Authorization', `Bearer ${token}`)
      .send({ startDate: date, endDate: date, reason: 'Urlaub' })
      .expect(201);

    const blockRepo = ctx.dataSource.getRepository(TimeBlock);
    const providerBlock = await blockRepo.save(
      blockRepo.create({
        providerId: provider.id,
        startDate: date,
        endDate: date,
        isAllDay: true,
        reason: 'Sonstiges',
      }),
    );

    const listRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/providers/me/blocks?from=${date}&to=${date}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const ids = (listRes.body as Array<{ id: string }>).map((b) => b.id);
    expect(ids).toContain(providerBlock.id);
    expect(ids).not.toContain(absence.body.id);

    // A staff absence is not deletable through the old block screen.
    await request(ctx.app.getHttpServer())
      .delete(`/api/v1/providers/me/blocks/${absence.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
  }));

  // ── Migration up / down / up ──────────────────────────────────────────────
  it('migration up → down → up works on the test DB', runTest(async () => {
    const relationExists = async (name: string): Promise<boolean> => {
      const rows = await ctx.dataSource.query(`SELECT to_regclass($1) AS t`, [`public."${name}"`]);
      return rows[0].t !== null;
    };
    const fkDeleteRule = async (constraint: string): Promise<string | null> => {
      const rows = await ctx.dataSource.query(
        `SELECT delete_rule FROM information_schema.referential_constraints WHERE constraint_name = $1`,
        [constraint],
      );
      return rows[0]?.delete_rule ?? null;
    };

    expect(await relationExists('staff')).toBe(true);
    // Review HAI-8 #1: partial unique index on the active userId.
    expect(await relationExists('uq_staff_userId_active')).toBe(true);
    // Review HAI-8 #2: a deleted staff row takes its blocks with it.
    expect(await fkDeleteRule('FK_time_blocks_staffId')).toBe('CASCADE');

    // Migrations stacked on top of B1, newest first:
    //   1. HAI-57 20261228000000 — code failed-attempts (columns only, no table)
    //   2. HAI-60 20261227000000 — users.emailVerificationSentAt (column only, no table)
    //   3. HAI-50 20261215000000 — providers.autoAcceptBookings (column only, no table)
    //   4. HAI-18 20261214000000 — bookings.staffEmailed* (columns only, no table)
    //   5. HAI-16 20261213000000 — bookings.pendingSince (column only, no table)
    //   6. HAI-10 20261212000000 — staff-aware active-slot index (indexes only, no table)
    //   7. HAI-9  20261211000000 — schema-less (its down() only deletes staff absences)
    //   8. HAI-8  20261210000000 — the B1 team tables
    // The first seven undos leave the team tables untouched; the eighth drops them.
    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-57 code failed-attempts
    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-60 email-verification-sent-at
    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-50 auto-accept
    expect(await relationExists('staff')).toBe(true);
    expect(await relationExists('staff_schedules')).toBe(true);

    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-18 staff e-mail tracking
    expect(await relationExists('staff')).toBe(true);
    expect(await relationExists('staff_schedules')).toBe(true);

    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-16 pendingSince
    expect(await relationExists('staff')).toBe(true);
    expect(await relationExists('staff_schedules')).toBe(true);

    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-10 index
    expect(await relationExists('staff')).toBe(true);
    expect(await relationExists('staff_schedules')).toBe(true);

    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // HAI-9
    expect(await relationExists('staff')).toBe(true);
    expect(await relationExists('staff_schedules')).toBe(true);

    await ctx.dataSource.undoLastMigration({ transaction: 'each' }); // B1
    expect(await relationExists('staff')).toBe(false);
    expect(await relationExists('staff_schedules')).toBe(false);
    expect(await relationExists('staff_services')).toBe(false);
    expect(await relationExists('uq_staff_userId_active')).toBe(false);

    await ctx.dataSource.runMigrations({ transaction: 'each' });
    expect(await relationExists('staff')).toBe(true);
    expect(await relationExists('staff_schedules')).toBe(true);
    expect(await relationExists('staff_services')).toBe(true);
    expect(await relationExists('uq_staff_userId_active')).toBe(true);
    expect(await fkDeleteRule('FK_time_blocks_staffId')).toBe('CASCADE');
  }));
});
