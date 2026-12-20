import request from 'supertest';
import {
  createTestApp,
  closeTestApp,
  truncateAllTables,
  isDatabaseAvailable,
  TestAppContext,
} from './test-bootstrap';
import {
  createTestAdmin,
  createTestProvider,
  createTestClient,
  futureDate,
} from './test-factories';
import { Booking, BookingStatus } from '../src/entities/booking.entity';
import { Staff } from '../src/entities/staff.entity';
import { Service } from '../src/entities/service.entity';
import { Provider, ProviderType } from '../src/entities/provider.entity';
import { ADMIN_CSRF_COOKIE, ADMIN_CSRF_HEADER } from '../src/auth/admin-csrf';
import { UserRole } from '../src/entities/user.entity';

/** Deterministic, collision-free booking numbers for the direct inserts below. */
let bookingSeq = 0;

/** Recursively collects every object key in `value` (deep). */
function collectKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      out.push(key);
      collectKeys(child, out);
    }
  }
  return out;
}

describe('T28: Salon & Barbershop A1 — admin panel read-only Team section', () => {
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

  async function loginAsAdmin(): Promise<string[]> {
    const { user, password } = await createTestAdmin(ctx.dataSource);

    const csrfRes = await request(ctx.app.getHttpServer())
      .get('/api/v1/auth/admin-csrf')
      .expect(200);

    const csrfToken = csrfRes.body.csrfToken;
    const rawCookies = csrfRes.headers['set-cookie'];
    const cookies: string[] = Array.isArray(rawCookies)
      ? rawCookies
      : rawCookies
        ? [rawCookies]
        : [];
    const csrfCookie =
      cookies.find((c: string) => c.startsWith(`${ADMIN_CSRF_COOKIE}=`)) ||
      `${ADMIN_CSRF_COOKIE}=${csrfToken}`;

    const loginRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/admin-login')
      .set('Cookie', [csrfCookie])
      .set(ADMIN_CSRF_HEADER, csrfToken)
      .set('Origin', 'http://localhost:5173')
      .send({ identifier: user.email, password })
      .expect(200);

    const rawLoginCookies = loginRes.headers['set-cookie'];
    return Array.isArray(rawLoginCookies)
      ? rawLoginCookies
      : rawLoginCookies
        ? [rawLoginCookies]
        : [csrfCookie];
  }

  const getProviderDetail = (cookies: string[], providerId: string) =>
    request(ctx.app.getHttpServer())
      .get(`/api/v1/admin/providers/${providerId}`)
      .set('Cookie', cookies);

  const makeStaff = async (
    provider: Provider,
    opts: {
      displayName: string;
      isOwner?: boolean;
      sortOrder?: number;
      isBookable?: boolean;
      email?: string | null;
      optedOut?: boolean;
      services?: Service[];
      remove?: boolean;
    },
  ): Promise<Staff> => {
    const staffRepo = ctx.dataSource.getRepository(Staff);
    const staff = await staffRepo.save(
      staffRepo.create({
        providerId: provider.id,
        userId: opts.isOwner ? provider.userId : null,
        isOwner: opts.isOwner ?? false,
        displayName: opts.displayName,
        avatarUrl: null,
        email: opts.email ?? null,
        emailConsentAt: opts.email ? new Date() : null,
        emailOptOutAt: opts.optedOut ? new Date() : null,
        isBookable: opts.isBookable ?? true,
        sortOrder: opts.sortOrder ?? 0,
        services: opts.services ?? [],
      }),
    );
    if (opts.remove) {
      await staffRepo.softRemove(staff);
    }
    return staff;
  };

  const addBooking = async (opts: {
    providerId: string;
    clientId: string;
    services: Service[];
    scheduledDate: string;
    scheduledTime: string;
    status: BookingStatus;
    staffId: string | null;
  }) => {
    const repo = ctx.dataSource.getRepository(Booking);
    const total = opts.services.reduce((sum, s) => sum + Number(s.price), 0);
    return repo.save(
      repo.create({
        bookingNumber: `T28-${(++bookingSeq).toString().padStart(6, '0')}`,
        clientId: opts.clientId,
        providerId: opts.providerId,
        status: opts.status,
        scheduledDate: opts.scheduledDate,
        scheduledTime: opts.scheduledTime,
        totalPrice: total,
        services: opts.services,
        isMobile: false,
        staffId: opts.staffId,
      }),
    );
  };

  // ── 1. team list: order, emailStatus, deleted excluded, no e-mail leak ─────

  it('1. lists owner + 2 staff in order with the right emailStatus, hides deleted staff, and never leaks e-mail fields', runTest(async () => {
    setMode('on');
    const cookies = await loginAsAdmin();
    const { provider, services } = await createTestProvider(ctx.dataSource);

    const owner = await makeStaff(provider, {
      displayName: 'Owner Anna',
      isOwner: true,
      sortOrder: 0,
    });
    const staffOff = await makeStaff(provider, {
      displayName: 'Bea OptOut',
      sortOrder: 1,
      email: 'bea-optout@example.test',
      optedOut: true,
      services,
    });
    const staffActive = await makeStaff(provider, {
      displayName: 'Cara Active',
      sortOrder: 2,
      email: 'cara-active@example.test',
      services,
    });
    await makeStaff(provider, {
      displayName: 'Deleted Dana',
      sortOrder: 3,
      email: 'dana-deleted@example.test',
      remove: true,
    });

    const res = await getProviderDetail(cookies, provider.id).expect(200);

    expect(Array.isArray(res.body.team)).toBe(true);
    expect(res.body.team.map((m: any) => m.id)).toEqual([
      owner.id,
      staffOff.id,
      staffActive.id,
    ]);
    expect(res.body.team.map((m: any) => m.emailStatus)).toEqual(['none', 'off', 'active']);
    expect(res.body.team.map((m: any) => m.servicesCount)).toEqual([0, 1, 1]);
    expect(res.body.team[1]).toMatchObject({ isOwner: false, isBookable: true });
    expect(res.body.team.some((m: any) => m.displayName === 'Deleted Dana')).toBe(false);

    const keys = collectKeys(res.body.team);
    for (const forbidden of [
      'email',
      'emailConsentAt',
      'emailOptOutAt',
      'emailUnsubscribeTokenHash',
    ]) {
      expect(keys).not.toContain(forbidden);
    }
  }));

  it('1b. sorts by name when the sortOrder ties', runTest(async () => {
    setMode('on');
    const cookies = await loginAsAdmin();
    const { provider } = await createTestProvider(ctx.dataSource);

    await makeStaff(provider, { displayName: 'Zoe', sortOrder: 5 });
    await makeStaff(provider, { displayName: 'Anna', sortOrder: 5 });

    const res = await getProviderDetail(cookies, provider.id).expect(200);
    expect(res.body.team.map((m: any) => m.displayName)).toEqual(['Anna', 'Zoe']);
  }));

  // ── 2. upcomingBookingCount ────────────────────────────────────────────────

  it('2. counts only future PENDING + CONFIRMED bookings of that person', runTest(async () => {
    setMode('on');
    const cookies = await loginAsAdmin();
    const { provider, services } = await createTestProvider(ctx.dataSource);
    const { user: client } = await createTestClient(ctx.dataSource);

    const owner = await makeStaff(provider, { displayName: 'Owner', isOwner: true });
    const person = await makeStaff(provider, {
      displayName: 'Person',
      sortOrder: 1,
      services,
    });

    await addBooking({
      providerId: provider.id,
      clientId: client.id,
      services,
      scheduledDate: futureDate(3),
      scheduledTime: '10:00',
      status: BookingStatus.PENDING,
      staffId: person.id,
    });
    await addBooking({
      providerId: provider.id,
      clientId: client.id,
      services,
      scheduledDate: futureDate(4),
      scheduledTime: '10:00',
      status: BookingStatus.CONFIRMED,
      staffId: person.id,
    });
    await addBooking({
      providerId: provider.id,
      clientId: client.id,
      services,
      scheduledDate: futureDate(5),
      scheduledTime: '10:00',
      status: BookingStatus.CANCELLED,
      staffId: person.id,
    });
    await addBooking({
      providerId: provider.id,
      clientId: client.id,
      services,
      scheduledDate: futureDate(-3),
      scheduledTime: '10:00',
      status: BookingStatus.PENDING,
      staffId: person.id,
    });
    // unassigned future booking: must not count for a specific person
    await addBooking({
      providerId: provider.id,
      clientId: client.id,
      services,
      scheduledDate: futureDate(6),
      scheduledTime: '10:00',
      status: BookingStatus.PENDING,
      staffId: null,
    });

    const res = await getProviderDetail(cookies, provider.id).expect(200);

    const personRow = res.body.team.find((m: any) => m.id === person.id);
    const ownerRow = res.body.team.find((m: any) => m.id === owner.id);
    expect(personRow.upcomingBookingCount).toBe(2);
    expect(ownerRow.upcomingBookingCount).toBe(0);
  }));

  // ── 3. teamMode matrix ─────────────────────────────────────────────────────

  it('3a. teamMode false when the switch is off, even though staff exist', runTest(async () => {
    setMode('off');
    const cookies = await loginAsAdmin();
    const { provider } = await createTestProvider(ctx.dataSource);
    await makeStaff(provider, { displayName: 'Owner', isOwner: true });

    const res = await getProviderDetail(cookies, provider.id).expect(200);
    expect(res.body.teamMode).toBe(false);
    expect(res.body.team.length).toBe(1);
  }));

  it('3b. teamMode false for a freelancer with staff when the switch is on', runTest(async () => {
    setMode('on');
    const cookies = await loginAsAdmin();
    const { provider } = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER },
    });
    await makeStaff(provider, { displayName: 'Owner', isOwner: true });

    const res = await getProviderDetail(cookies, provider.id).expect(200);
    expect(res.body.teamMode).toBe(false);
  }));

  it('3c. teamMode false for a salon without staff when the switch is on', runTest(async () => {
    setMode('on');
    const cookies = await loginAsAdmin();
    const { provider } = await createTestProvider(ctx.dataSource);

    const res = await getProviderDetail(cookies, provider.id).expect(200);
    expect(res.body.teamMode).toBe(false);
    expect(res.body.team).toEqual([]);
  }));

  it('3d. teamMode true for a salon with staff when the switch is on', runTest(async () => {
    setMode('on');
    const cookies = await loginAsAdmin();
    const { provider } = await createTestProvider(ctx.dataSource);
    await makeStaff(provider, { displayName: 'Owner', isOwner: true });

    const res = await getProviderDetail(cookies, provider.id).expect(200);
    expect(res.body.teamMode).toBe(true);
  }));

  it('3e. teamMode respects the allowlist', runTest(async () => {
    const cookies = await loginAsAdmin();
    const { provider } = await createTestProvider(ctx.dataSource);
    await makeStaff(provider, { displayName: 'Owner', isOwner: true });

    setMode('allowlist', 'some-other-provider-id');
    let res = await getProviderDetail(cookies, provider.id).expect(200);
    expect(res.body.teamMode).toBe(false);

    setMode('allowlist', provider.id);
    res = await getProviderDetail(cookies, provider.id).expect(200);
    expect(res.body.teamMode).toBe(true);
  }));

  // ── 4. classic provider: additive only, key snapshot ───────────────────────

  it('4. classic provider has team [] and teamMode false and keeps every existing key', runTest(async () => {
    setMode('on');
    const cookies = await loginAsAdmin();
    const { provider, user, services } = await createTestProvider(ctx.dataSource, {
      providerOverrides: { providerType: ProviderType.FREELANCER, businessName: 'Classic Cut' },
    });

    const res = await getProviderDetail(cookies, provider.id).expect(200);

    expect(res.body.team).toEqual([]);
    expect(res.body.teamMode).toBe(false);

    const expectedKeys = [
      'ageConfirmedAt',
      'autoAcceptBookings',
      'avatarUrl',
      'businessName',
      'city',
      'createdAt',
      'hasIdDocument',
      'id',
      'identityVerifiedAt',
      'identityVerificationMethod',
      'isEmailVerified',
      'providerType',
      'servicesCount',
      'status',
      'team',
      'teamMode',
      'user',
    ];
    expect(Object.keys(res.body).sort()).toEqual(expectedKeys.sort());

    // existing values unchanged
    expect(res.body.id).toBe(provider.id);
    expect(res.body.businessName).toBe('Classic Cut');
    expect(res.body.providerType).toBe(ProviderType.FREELANCER);
    expect(res.body.servicesCount).toBe(services.length);
    expect(res.body.user.email).toBe(user.email);
    // HAI-50: the per-provider auto-accept switch is exposed on the admin detail and defaults off.
    expect(res.body.autoAcceptBookings).toBe(false);
  }));

  // ── 6. auth: same as the existing admin routes ─────────────────────────────

  it('6. rejects provider and client tokens the same way as the existing admin routes', runTest(async () => {
    setMode('on');
    const { provider, token: providerToken } = await createTestProvider(ctx.dataSource);
    const { user: clientUser, token: clientToken } = await createTestClient(ctx.dataSource);
    expect(clientUser.role).toBe(UserRole.CLIENT);

    await request(ctx.app.getHttpServer())
      .get(`/api/v1/admin/providers/${provider.id}`)
      .expect(401);

    await request(ctx.app.getHttpServer())
      .get(`/api/v1/admin/providers/${provider.id}`)
      .set('Authorization', `Bearer ${providerToken}`)
      .expect(403);

    await request(ctx.app.getHttpServer())
      .get(`/api/v1/admin/providers/${provider.id}`)
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(403);
  }));
});
