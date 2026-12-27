import request from 'supertest';
import {
  createTestApp,
  closeTestApp,
  truncateAllTables,
  isDatabaseAvailable,
  TestAppContext,
} from './test-bootstrap';
import { generateTestEmail, TEST_PASSWORD } from './test-factories';
import { User } from '../src/entities/user.entity';

/**
 * BUG-114 / HAI-60 — a failed verification email must not start the resend
 * cooldown and must not pass as a success.
 *
 *  B1  the cooldown reads `users.emailVerificationSentAt`, which is only set
 *      after a send that actually succeeded.
 *  B2  a failed resend answers 503 `EMAIL_DELIVERY_FAILED` (not a fake 200).
 *  B3  the 2-minute cooldown answers 429 `RESEND_COOLDOWN` + `retryAfterSeconds`
 *      and a `Retry-After` header; the abuse throttler 429 stays untouched.
 */

/** Unique client IP per call so throttle counters never leak between tests. */
let ipSeq = 0;
const freshIp = (): string => {
  ipSeq += 1;
  const b = Math.floor(ipSeq / 256) % 256;
  const c = ipSeq % 256;
  return `10.202.${b}.${c}`;
};

const registerPayload = (email: string) => ({
  firstName: 'Ada',
  lastName: 'Lovelace',
  email,
  password: TEST_PASSWORD,
  role: 'client',
  acceptedTerms: true,
});

describe('T30: BUG-114 — failed verification emails must not arm the cooldown or pass as success', () => {
  let ctx: TestAppContext;
  let dbReady = false;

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
      ctx.fakeMailer.clear();
    }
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

  /** Replaces `sendEmail` with a rejecting stub for the duration of `fn`. */
  const withFailingMailer = async <T>(fn: () => Promise<T>): Promise<T> => {
    const mailerModule: any = require('../src/common/email/mailer');
    const original = mailerModule.sendEmail;
    mailerModule.sendEmail = async () => {
      throw new Error('simulated Brevo 401');
    };
    try {
      return await fn();
    } finally {
      mailerModule.sendEmail = original;
    }
  };

  const readSentAt = async (email: string): Promise<Date | null> => {
    const row = await ctx.dataSource
      .getRepository(User)
      .createQueryBuilder('u')
      .addSelect('u.emailVerificationSentAt')
      .where('u.email = :email', { email })
      .getOne();
    return row?.emailVerificationSentAt ?? null;
  };

  it('register with a failing send → emailVerificationSentAt stays null and an immediate resend is not 429', runTest(async () => {
    const email = generateTestEmail('bug114-regfail');

    const regRes = await withFailingMailer(() =>
      request(ctx.app.getHttpServer())
        .post('/api/v1/auth/register')
        .set('X-Forwarded-For', freshIp())
        .send(registerPayload(email)),
    );

    expect(regRes.status).toBe(201);
    expect(regRes.body.emailDeliveryFailed).toBe(true);

    // B1: the failed send must not record a "sent at" instant.
    expect(await readSentAt(email)).toBeNull();

    // …so the immediate resend is allowed (a working mailer takes over).
    const resendRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/resend-verification')
      .set('X-Forwarded-For', freshIp())
      .send({ email });

    expect(resendRes.status).not.toBe(429);
    expect(resendRes.status).toBe(200);
    expect(resendRes.body.success).toBe(true);

    // The successful resend is what records the instant.
    expect(await readSentAt(email)).not.toBeNull();
  }));

  it('register OK → resend within 2 minutes → 429 RESEND_COOLDOWN with retryAfterSeconds in 1..120 and a Retry-After header', runTest(async () => {
    const email = generateTestEmail('bug114-cooldown');

    await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('X-Forwarded-For', freshIp())
      .send(registerPayload(email))
      .expect(201);

    expect(await readSentAt(email)).not.toBeNull();

    const resendRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/resend-verification')
      .set('X-Forwarded-For', freshIp())
      .send({ email });

    expect(resendRes.status).toBe(429);
    expect(resendRes.body.errorCode).toBe('RESEND_COOLDOWN');
    expect(typeof resendRes.body.retryAfterSeconds).toBe('number');
    expect(resendRes.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(resendRes.body.retryAfterSeconds).toBeLessThanOrEqual(120);
    expect(resendRes.body.message).toMatch(/Sekunden/i);

    // B3: the cooldown carries a Retry-After header matching the body.
    expect(resendRes.headers['retry-after']).toBe(String(resendRes.body.retryAfterSeconds));
  }));

  it('resend with a failing send → 503 EMAIL_DELIVERY_FAILED and emailVerificationSentAt unchanged', runTest(async () => {
    const email = generateTestEmail('bug114-resendfail');

    await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('X-Forwarded-For', freshIp())
      .send(registerPayload(email))
      .expect(201);

    const sentAtBefore = await readSentAt(email);
    expect(sentAtBefore).not.toBeNull();

    // Age the recorded instant past the 2-minute cooldown by pushing "now" forward.
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 60 * 1000);
    let resendRes: request.Response;
    try {
      resendRes = await withFailingMailer(() =>
        request(ctx.app.getHttpServer())
          .post('/api/v1/auth/resend-verification')
          .set('X-Forwarded-For', freshIp())
          .send({ email }),
      );
    } finally {
      nowSpy.mockRestore();
    }

    // B2: a failed resend is not reported as a success.
    expect(resendRes.status).toBe(503);
    expect(resendRes.body.errorCode).toBe('EMAIL_DELIVERY_FAILED');
    expect(resendRes.body.message).toMatch(/konnte nicht gesendet werden/i);

    // The instant is untouched, so the cooldown still reflects the last real send.
    expect(await readSentAt(email)).toEqual(sentAtBefore);
  }));

  it('the abuse throttler 429 has no errorCode (so the app can tell it from the cooldown)', runTest(async () => {
    const ip = '203.0.113.231';
    const email = `bug114-nobody-${Date.now()}@example.test`;

    let lastStatus = 0;
    let lastBody: any = null;
    // resend-verification is limited to 10/hour per IP.
    for (let i = 0; i < 11; i++) {
      const res = await request(ctx.app.getHttpServer())
        .post('/api/v1/auth/resend-verification')
        .set('X-Forwarded-For', ip)
        .send({ email });
      lastStatus = res.status;
      lastBody = res.body;
    }

    expect(lastStatus).toBe(429);
    expect(lastBody.errorCode).toBeUndefined();
    expect(lastBody.message).toMatch(/zu viele Anfragen/i);
  }));

  it('the migration runs: users.emailVerificationSentAt exists and is recorded', runTest(async () => {
    const columns: Array<{ column_name: string; data_type: string }> = await ctx.dataSource.query(
      `SELECT column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'emailVerificationSentAt'`,
    );
    expect(columns).toHaveLength(1);
    expect(columns[0].data_type).toBe('timestamp with time zone');

    const migrations: Array<{ name: string }> = await ctx.dataSource.query(
      `SELECT name FROM migrations WHERE name = $1`,
      ['AddUserEmailVerificationSentAt20261227000000'],
    );
    expect(migrations).toHaveLength(1);
  }));
});
