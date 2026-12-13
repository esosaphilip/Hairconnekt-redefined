import request from 'supertest';
import * as fs from 'fs';
import * as path from 'path';
import {
  createTestApp,
  closeTestApp,
  truncateAllTables,
  isDatabaseAvailable,
  TestAppContext,
} from './test-bootstrap';
import { createTestClient, createTestProvider } from './test-factories';

/**
 * HAI-21 / BUG-107 — real rate limits.
 *
 * Three defects are covered here:
 *  1. `@SkipThrottle()` on a route also switched off that route's own
 *     `IpThrottlerGuard` / `UserThrottlerGuard` (they read the same skip flag),
 *     so the security-critical routes had NO limit at all.
 *  2. Every `ttl` was written in seconds while throttler v6 counts milliseconds.
 *  3. The invitation routes counted each request twice (global guard + class guard).
 *
 * The tests below use the real limits from the ticket, one test per table row.
 * A test never raises a limit and never skips throttling.
 */

const IP_MESSAGE = 'Zu viele Anfragen. Bitte versuche es später erneut.';
const USER_MESSAGE = 'Du hast es zu oft versucht. Bitte versuche es später erneut.';
const ADMIN_MESSAGE = 'Zu viele Admin-Anmeldeversuche. Bitte versuche es später erneut.';

/**
 * Unique client IP per call. `trust proxy` is 1, so `req.ip` follows
 * `X-Forwarded-For`. 10.201.x.y gives 65 536 addresses, so no two tests ever
 * share a throttler counter (t25 uses 203.0.113.x, t26 uses 198.51.100.x).
 */
let ipSeq = 0;
const freshIp = (): string => {
  ipSeq += 1;
  const b = Math.floor(ipSeq / 256) % 256;
  const c = ipSeq % 256;
  return `10.201.${b}.${c}`;
};

describe('T27: BUG-107 — real rate limits on login, OTP, password reset and all write routes', () => {
  let ctx: TestAppContext;
  let dbReady = false;

  const BOOKING_ID = '11111111-1111-4111-8111-111111111111';
  const CONVERSATION_ID = '22222222-2222-4222-8222-222222222222';
  const UNKNOWN_TOKEN = '33333333-3333-4333-8333-333333333333';
  const UNKNOWN_EMAIL = 'rate-limit-nobody@example.test';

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
    if (dbReady && ctx) {
      await truncateAllTables(ctx.dataSource);
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const runTest = (testFn: () => Promise<void>) => {
    return async () => {
      if (!dbReady) {
        console.warn('Skipping test: Database not available locally (runs in CI container)');
        return;
      }
      await testFn();
    };
  };

  const http = () => request(ctx.app.getHttpServer());

  const messageOf = (res: any): string => {
    const message = res?.body?.message;
    return Array.isArray(message) ? message.join(' ') : String(message ?? '');
  };

  /**
   * `limit` requests must never be 429 (any other status is fine), and request
   * `limit + 1` must be 429 with exactly `expectedMessage`.
   */
  const expectLimit = async (
    limit: number,
    send: (attempt: number) => any,
    expectedMessage: string,
  ): Promise<any> => {
    for (let attempt = 1; attempt <= limit; attempt += 1) {
      const res = await send(attempt);
      if (res.status === 429) {
        throw new Error(
          `request #${attempt} of ${limit} was throttled too early (429: "${messageOf(res)}")`,
        );
      }
    }

    const blocked = await send(limit + 1);
    expect({ status: blocked.status, message: messageOf(blocked) }).toEqual({
      status: 429,
      message: expectedMessage,
    });
    return blocked;
  };

  /** Runs `fn` while `Date.now()` is pinned `offsetMs` into the future. */
  const withClockAt = async <T>(offsetMs: number, fn: () => Promise<T>): Promise<T> => {
    const base = Date.now();
    const spy = jest.spyOn(Date, 'now').mockReturnValue(base + offsetMs);
    try {
      return await fn();
    } finally {
      spy.mockRestore();
    }
  };

  // ── IP-keyed auth routes ────────────────────────────────────────────────

  describe('auth routes are limited per IP', () => {
    it(
      'POST /auth/register — 20 per hour',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(
          20,
          () => http().post('/api/v1/auth/register').set('X-Forwarded-For', ip).send({}),
          IP_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /auth/login — 20 per 15 minutes',
      runTest(async () => {
        const ip = freshIp();
        const body = { identifier: UNKNOWN_EMAIL, password: 'WrongPassword123!' };
        await expectLimit(
          20,
          () => http().post('/api/v1/auth/login').set('X-Forwarded-For', ip).send(body),
          IP_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /auth/google — 20 per 15 minutes',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(
          20,
          () =>
            http()
              .post('/api/v1/auth/google')
              .set('X-Forwarded-For', ip)
              .send({ idToken: 'rate-limit-not-a-real-token' }),
          IP_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /auth/refresh — 120 per hour',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(
          120,
          () =>
            http()
              .post('/api/v1/auth/refresh')
              .set('X-Forwarded-For', ip)
              .send({ refreshToken: 'rate-limit-not-a-real-token' }),
          IP_MESSAGE,
        );
      }),
      120000,
    );

    it(
      'POST /auth/forgot-password — 5 per hour',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(
          5,
          () =>
            http()
              .post('/api/v1/auth/forgot-password')
              .set('X-Forwarded-For', ip)
              .send({ email: UNKNOWN_EMAIL }),
          IP_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /auth/verify-otp — 10 per hour',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(
          10,
          () =>
            http()
              .post('/api/v1/auth/verify-otp')
              .set('X-Forwarded-For', ip)
              .send({ email: UNKNOWN_EMAIL, otp: '000000' }),
          IP_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /auth/reset-password — 5 per hour',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(
          5,
          () =>
            http()
              .post('/api/v1/auth/reset-password')
              .set('X-Forwarded-For', ip)
              .send({ resetToken: 'rate-limit-not-a-real-token', password: 'WrongPassword123!' }),
          IP_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /auth/verify-email — 20 per 10 minutes',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(
          20,
          () =>
            http()
              .post('/api/v1/auth/verify-email')
              .set('X-Forwarded-For', ip)
              .send({ email: UNKNOWN_EMAIL, code: '000000' }),
          IP_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /auth/resend-verification — 10 per hour',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(
          10,
          () =>
            http()
              .post('/api/v1/auth/resend-verification')
              .set('X-Forwarded-For', ip)
              .send({ email: UNKNOWN_EMAIL }),
          IP_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /auth/admin-login — 5 per 15 minutes per admin identifier',
      runTest(async () => {
        const csrf = await http().get('/api/v1/auth/admin-csrf');
        const setCookie = (csrf.headers['set-cookie'] ?? []) as unknown as string[];
        const csrfCookie = setCookie.find((value) => value.startsWith('hc_admin_csrf='));
        expect(csrfCookie).toBeDefined();
        const csrfToken = csrf.body.csrfToken as string;
        expect(typeof csrfToken).toBe('string');

        const identifier = 'rate-limit-admin-target@example.test';
        // Same identifier, a fresh IP each time: only the identifier key may hit 5.
        await expectLimit(
          5,
          () =>
            http()
              .post('/api/v1/auth/admin-login')
              .set('Cookie', csrfCookie!.split(';')[0])
              .set('x-csrf-token', csrfToken)
              .set('X-Forwarded-For', freshIp())
              .send({ identifier, password: 'WrongPassword123!' }),
          ADMIN_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /auth/admin-login — 20 per 15 minutes per IP',
      runTest(async () => {
        const csrf = await http().get('/api/v1/auth/admin-csrf');
        const setCookie = (csrf.headers['set-cookie'] ?? []) as unknown as string[];
        const csrfCookie = setCookie.find((value) => value.startsWith('hc_admin_csrf='));
        expect(csrfCookie).toBeDefined();
        const csrfToken = csrf.body.csrfToken as string;
        expect(typeof csrfToken).toBe('string');

        // Same IP, a fresh identifier each time: the per-identifier policy stays
        // at 1, so only the IP policy can reach 20 and answer on the 21st call.
        const ip = freshIp();
        await expectLimit(
          20,
          (attempt) =>
            http()
              .post('/api/v1/auth/admin-login')
              .set('Cookie', csrfCookie!.split(';')[0])
              .set('x-csrf-token', csrfToken)
              .set('X-Forwarded-For', ip)
              .send({
                identifier: `rate-limit-admin-${attempt}@example.test`,
                password: 'WrongPassword123!',
              }),
          IP_MESSAGE,
        );
      }),
      60000,
    );
  });

  // ── user-keyed routes ───────────────────────────────────────────────────

  describe('write routes are limited per user', () => {
    it(
      'DELETE /users/me — 5 per hour per user',
      runTest(async () => {
        const { token } = await createTestClient(ctx.dataSource);
        await expectLimit(
          5,
          () =>
            http()
              .delete('/api/v1/users/me')
              .set('Authorization', `Bearer ${token}`)
              .set('X-Forwarded-For', freshIp())
              .send({}),
          USER_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /bookings — 20 per minute per user',
      runTest(async () => {
        const { token } = await createTestClient(ctx.dataSource);
        await expectLimit(
          20,
          () =>
            http()
              .post('/api/v1/bookings')
              .set('Authorization', `Bearer ${token}`)
              .set('X-Forwarded-For', freshIp())
              .send({}),
          USER_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'PATCH /bookings/:id/reschedule — 10 per minute per user',
      runTest(async () => {
        const { token } = await createTestClient(ctx.dataSource);
        await expectLimit(
          10,
          () =>
            http()
              .patch(`/api/v1/bookings/${BOOKING_ID}/reschedule`)
              .set('Authorization', `Bearer ${token}`)
              .set('X-Forwarded-For', freshIp())
              .send({}),
          USER_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'PATCH /bookings/:id/cancel — 10 per minute per user',
      runTest(async () => {
        const { token } = await createTestClient(ctx.dataSource);
        await expectLimit(
          10,
          () =>
            http()
              .patch(`/api/v1/bookings/${BOOKING_ID}/cancel`)
              .set('Authorization', `Bearer ${token}`)
              .set('X-Forwarded-For', freshIp())
              .send({}),
          USER_MESSAGE,
        );
      }),
      60000,
    );

    for (const action of ['accept', 'decline', 'start', 'complete']) {
      it(
        `PATCH /bookings/:id/${action} — 30 per minute per user`,
        runTest(async () => {
          const { token } = await createTestProvider(ctx.dataSource);
          await expectLimit(
            30,
            () =>
              http()
                .patch(`/api/v1/bookings/${BOOKING_ID}/${action}`)
                .set('Authorization', `Bearer ${token}`)
                .set('X-Forwarded-For', freshIp())
                .send({}),
            USER_MESSAGE,
          );
        }),
        60000,
      );
    }

    it(
      'POST /chat/conversations — 30 per hour per user',
      runTest(async () => {
        const { token } = await createTestClient(ctx.dataSource);
        await expectLimit(
          30,
          () =>
            http()
              .post('/api/v1/chat/conversations')
              .set('Authorization', `Bearer ${token}`)
              .set('X-Forwarded-For', freshIp())
              .send({}),
          USER_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /chat/conversations/:id/messages — 60 per minute per user',
      runTest(async () => {
        const { token } = await createTestClient(ctx.dataSource);
        await expectLimit(
          60,
          () =>
            http()
              .post(`/api/v1/chat/conversations/${CONVERSATION_ID}/messages`)
              .set('Authorization', `Bearer ${token}`)
              .set('X-Forwarded-For', freshIp())
              .send({}),
          USER_MESSAGE,
        );
      }),
      120000,
    );

    it(
      'POST /chat/conversations/:id/messages/media — 30 per minute per user',
      runTest(async () => {
        const { token } = await createTestClient(ctx.dataSource);
        await expectLimit(
          30,
          () =>
            http()
              .post(`/api/v1/chat/conversations/${CONVERSATION_ID}/messages/media`)
              .set('Authorization', `Bearer ${token}`)
              .set('X-Forwarded-For', freshIp())
              .send({}),
          USER_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'a second user on the same IP is not blocked by the first user’s count',
      runTest(async () => {
        const userA = await createTestClient(ctx.dataSource);
        const userB = await createTestClient(ctx.dataSource);
        // Both users share one IP (the CodeRabbit case): A uses up its own
        // per-user limit and B must still be served — the IP must not be the key
        // that the user limit is applied to.
        const sharedIp = freshIp();

        await expectLimit(
          20,
          () =>
            http()
              .post('/api/v1/bookings')
              .set('Authorization', `Bearer ${userA.token}`)
              .set('X-Forwarded-For', sharedIp)
              .send({}),
          USER_MESSAGE,
        );

        const forUserB = await http()
          .post('/api/v1/bookings')
          .set('Authorization', `Bearer ${userB.token}`)
          .set('X-Forwarded-For', sharedIp)
          .send({});

        expect(forUserB.status).not.toBe(429);
      }),
      60000,
    );

    it(
      'anonymous DELETE /users/me (401) does not block an authenticated user on the same IP',
      runTest(async () => {
        // `DELETE /users/me` is limited per user with 5 per hour. Anonymous calls
        // are rejected by the auth guard before the per-user counter, so they must
        // not consume a real user's allowance — 5 anonymous 401s from IP X used to
        // block the next real user on that IP for an hour.
        const sharedIp = freshIp();
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const anonymous = await http()
            .delete('/api/v1/users/me')
            .set('X-Forwarded-For', sharedIp)
            .send({});
          expect(anonymous.status).toBe(401);
        }

        const { token } = await createTestClient(ctx.dataSource);
        const asUser = await http()
          .delete('/api/v1/users/me')
          .set('Authorization', `Bearer ${token}`)
          .set('X-Forwarded-For', sharedIp)
          .send({});

        expect(asUser.status).not.toBe(429);
      }),
      60000,
    );
  });

  // ── public provider reads (unchanged counts, ttl in ms) ────────────────

  describe('public provider reads are limited per IP', () => {
    const providerReads: Array<{ label: string; url: string; limit: number }> = [
      { label: 'GET /providers', url: '/api/v1/providers', limit: 30 },
      { label: 'GET /providers/:id', url: `/api/v1/providers/${UNKNOWN_TOKEN}`, limit: 60 },
      {
        label: 'GET /providers/:id/services',
        url: `/api/v1/providers/${UNKNOWN_TOKEN}/services`,
        limit: 60,
      },
      {
        label: 'GET /providers/:id/reviews',
        url: `/api/v1/providers/${UNKNOWN_TOKEN}/reviews`,
        limit: 60,
      },
      {
        label: 'GET /providers/:id/slots',
        url: `/api/v1/providers/${UNKNOWN_TOKEN}/slots`,
        limit: 60,
      },
      {
        label: 'GET /providers/:id/staff',
        url: `/api/v1/providers/${UNKNOWN_TOKEN}/staff`,
        limit: 60,
      },
    ];

    for (const read of providerReads) {
      it(
        `${read.label} — ${read.limit} per minute`,
        runTest(async () => {
          const ip = freshIp();
          await expectLimit(
            read.limit,
            () => http().get(read.url).set('X-Forwarded-For', ip),
            IP_MESSAGE,
          );
        }),
        120000,
      );
    }
  });

  // ── invitations: counted once, not twice ───────────────────────────────

  describe('invitation routes are counted once', () => {
    it(
      'GET /invitations/:token/verify — 30 per minute (no double count)',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(
          30,
          () =>
            http()
              .get(`/api/v1/invitations/${UNKNOWN_TOKEN}/verify`)
              .set('X-Forwarded-For', ip),
          IP_MESSAGE,
        );
      }),
      60000,
    );

    it(
      'POST /invitations/:token/accept — 30 per minute (no double count)',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(
          30,
          () =>
            http()
              .post(`/api/v1/invitations/${UNKNOWN_TOKEN}/accept`)
              .set('X-Forwarded-For', ip)
              .send({}),
          IP_MESSAGE,
        );
      }),
      60000,
    );
  });

  // ── global IP safety net ───────────────────────────────────────────────

  describe('global IP safety net', () => {
    it(
      'a cheap public GET allows 300 requests per minute from one IP, the 301st is 429',
      runTest(async () => {
        const ip = freshIp();
        await expectLimit(300, () => http().get('/api/v1/health').set('X-Forwarded-For', ip), IP_MESSAGE);
      }),
      180000,
    );
  });

  // ── window reset ───────────────────────────────────────────────────────

  describe('the limit window resets after the ttl', () => {
    it(
      'login answers again after the window (clock stub on Date.now)',
      runTest(async () => {
        const ip = freshIp();
        const body = { identifier: UNKNOWN_EMAIL, password: 'WrongPassword123!' };
        await expectLimit(
          20,
          () => http().post('/api/v1/auth/login').set('X-Forwarded-For', ip).send(body),
          IP_MESSAGE,
        );

        const afterWindow = await withClockAt(16 * 60 * 1000, () =>
          http().post('/api/v1/auth/login').set('X-Forwarded-For', ip).send(body),
        );

        expect(afterWindow.status).not.toBe(429);
      }),
      60000,
    );

    it(
      'a booking write answers again after the window (clock stub on Date.now)',
      runTest(async () => {
        const { token } = await createTestClient(ctx.dataSource);
        // The route is limited per user. A fresh IP per attempt keeps the IP
        // safety net at one hit each, so the per-user bucket is the one that
        // reaches its limit and must be released by the window. (With a fixed IP
        // the IP guard would trip first and shadow the per-user counter.)
        await expectLimit(
          10,
          () =>
            http()
              .patch(`/api/v1/bookings/${BOOKING_ID}/reschedule`)
              .set('Authorization', `Bearer ${token}`)
              .set('X-Forwarded-For', freshIp())
              .send({}),
          USER_MESSAGE,
        );

        const afterWindow = await withClockAt(61 * 1000, () =>
          http()
            .patch(`/api/v1/bookings/${BOOKING_ID}/reschedule`)
            .set('Authorization', `Bearer ${token}`)
            .set('X-Forwarded-For', freshIp())
            .send({}),
        );

        expect(afterWindow.status).not.toBe(429);
      }),
      60000,
    );
  });

  // ── source hygiene ─────────────────────────────────────────────────────

  describe('source hygiene', () => {
    const srcDir = path.join(__dirname, '..', 'src');
    const collectSources = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...collectSources(full));
        } else if (entry.isFile() && full.endsWith('.ts')) {
          out.push(full);
        }
      }
      return out;
    };

    it('no @SkipThrottle remains in apps/backend/src', () => {
      const offenders = collectSources(srcDir).filter((file) =>
        fs.readFileSync(file, 'utf8').includes('SkipThrottle'),
      );

      expect(offenders).toEqual([]);
    });

    it('no @Throttle uses a `default` key (only the named ip/user/admin throttlers exist)', () => {
      // With named throttlers a `default:` entry is silently ignored, so a route
      // that kept one would lose its limit without any test noticing.
      const offenders = collectSources(srcDir).filter((file) =>
        /@Throttle\([^)]*\bdefault\s*:/.test(fs.readFileSync(file, 'utf8')),
      );

      expect(offenders).toEqual([]);
    });
  });
});
