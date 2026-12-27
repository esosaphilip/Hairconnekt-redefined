import request from 'supertest';
import {
  createTestApp,
  closeTestApp,
  truncateAllTables,
  isDatabaseAvailable,
  TestAppContext,
} from './test-bootstrap';
import { createTestClient, generateTestEmail, TEST_PASSWORD } from './test-factories';
import { User } from '../src/entities/user.entity';
import { PasswordResetRequest } from '../src/auth/entities/password-reset-request.entity';

/**
 * BUG-109 (HAI-57): a 6-digit code (email-verification code on `users`,
 * password-reset OTP on `password_reset_requests`) must be invalidated after 5
 * wrong guesses, so an attacker cannot keep guessing forever.
 */
describe('T31: BUG-109 — lock a 6-digit code after 5 wrong attempts', () => {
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

  /** A 6-digit code that is guaranteed to differ from `real`. */
  const wrongCode = (real: string): string => (real === '000000' ? '111111' : '000000');

  const registerUnverifiedClient = async (email: string): Promise<string> => {
    await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        firstName: 'Bug',
        lastName: 'User',
        email,
        password: TEST_PASSWORD,
        role: 'client',
        acceptedTerms: true,
      })
      .expect(201);
    const code = ctx.fakeMailer.getLastVerificationCode(email);
    expect(code).toMatch(/^\d{6}$/);
    return code!;
  };

  const verifyEmail = (email: string, code: string) =>
    request(ctx.app.getHttpServer()).post('/api/v1/auth/verify-email').send({ email, code });

  const startPasswordReset = async (email: string): Promise<string> => {
    await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/forgot-password')
      .send({ email })
      .expect(200);
    const otp = ctx.fakeMailer.getLastResetCode(email);
    expect(otp).toMatch(/^\d{6}$/);
    return otp!;
  };

  const verifyOtp = (email: string, otp: string) =>
    request(ctx.app.getHttpServer()).post('/api/v1/auth/verify-otp').send({ email, otp });

  const readEmailAttempts = async (email: string): Promise<number> => {
    const u = await ctx.dataSource.getRepository(User).findOne({ where: { email } });
    return (u as unknown as { emailVerificationFailedAttempts: number })!
      .emailVerificationFailedAttempts;
  };

  const readResetAttempts = async (userId: string): Promise<number> => {
    const r = await ctx.dataSource.getRepository(PasswordResetRequest).findOne({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
    return (r as unknown as { failedAttempts: number })!.failedAttempts;
  };

  // ─── Email verification (users.emailVerificationCode) ──────────────────────

  it('verify-email: 4 wrong + 1 right → success', runTest(async () => {
    const email = generateTestEmail('bug109-email');
    const code = await registerUnverifiedClient(email);
    const bad = wrongCode(code);

    for (let i = 0; i < 4; i++) {
      await verifyEmail(email, bad).expect(400);
    }
    expect(await readEmailAttempts(email)).toBe(4);

    const ok = await verifyEmail(email, code).expect(200);
    expect(ok.body.success).toBe(true);
    expect(ok.body).toHaveProperty('accessToken');
  }));

  it('verify-email: 5 wrong, then the right code → rejected; a new code works again', runTest(async () => {
    const email = generateTestEmail('bug109-email');
    const code = await registerUnverifiedClient(email);
    const bad = wrongCode(code);

    for (let i = 0; i < 5; i++) {
      await verifyEmail(email, bad).expect(400);
    }
    expect(await readEmailAttempts(email)).toBe(5);

    const locked = await verifyEmail(email, code).expect(400);
    expect(locked.body.message).toMatch(/Zu viele Versuche/i);

    // The user must request a new code. Age the BUG-114 cooldown so the resend is allowed.
    await ctx.dataSource
      .getRepository(User)
      .update({ email }, { emailVerificationSentAt: new Date(Date.now() - 5 * 60 * 1000) });
    await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/resend-verification')
      .send({ email })
      .expect(200);

    const newCode = ctx.fakeMailer.getLastVerificationCode(email);
    expect(newCode).toMatch(/^\d{6}$/);
    expect(newCode).not.toBe(code);
    expect(await readEmailAttempts(email)).toBe(0);

    const ok = await verifyEmail(email, newCode!).expect(200);
    expect(ok.body.success).toBe(true);
  }));

  it('verify-email: wrong attempts on user A do not affect user B', runTest(async () => {
    const emailA = generateTestEmail('bug109-a');
    const emailB = generateTestEmail('bug109-b');
    const codeA = await registerUnverifiedClient(emailA);
    const codeB = await registerUnverifiedClient(emailB);

    const badA = wrongCode(codeA);
    for (let i = 0; i < 5; i++) {
      await verifyEmail(emailA, badA).expect(400);
    }
    expect(await readEmailAttempts(emailA)).toBe(5);
    expect(await readEmailAttempts(emailB)).toBe(0);

    const okB = await verifyEmail(emailB, codeB).expect(200);
    expect(okB.body.success).toBe(true);
  }));

  it('verify-email: two concurrent wrong attempts are counted (→ +2)', runTest(async () => {
    const email = generateTestEmail('bug109-conc');
    const code = await registerUnverifiedClient(email);
    const bad = wrongCode(code);

    await Promise.all([verifyEmail(email, bad), verifyEmail(email, bad)]);

    expect(await readEmailAttempts(email)).toBe(2);
  }));

  // ─── Password reset OTP (password_reset_requests.otpHash) ──────────────────

  it('verify-otp: 4 wrong + 1 right → success', runTest(async () => {
    const { user } = await createTestClient(ctx.dataSource);
    const otp = await startPasswordReset(user.email);
    const bad = wrongCode(otp);

    for (let i = 0; i < 4; i++) {
      await verifyOtp(user.email, bad).expect(400);
    }
    expect(await readResetAttempts(user.id)).toBe(4);

    const ok = await verifyOtp(user.email, otp).expect(200);
    expect(ok.body.resetToken).toBeTruthy();
  }));

  it('verify-otp: 5 wrong, then the right OTP → rejected; a new OTP works again', runTest(async () => {
    const { user } = await createTestClient(ctx.dataSource);
    const otp = await startPasswordReset(user.email);
    const bad = wrongCode(otp);

    for (let i = 0; i < 5; i++) {
      await verifyOtp(user.email, bad).expect(400);
    }

    await verifyOtp(user.email, otp).expect(400);

    const newOtp = await startPasswordReset(user.email);
    const ok = await verifyOtp(user.email, newOtp).expect(200);
    expect(ok.body.resetToken).toBeTruthy();
  }));

  it('verify-otp: wrong attempts on user A do not affect user B', runTest(async () => {
    const { user: userA } = await createTestClient(ctx.dataSource);
    const { user: userB } = await createTestClient(ctx.dataSource);
    const otpA = await startPasswordReset(userA.email);
    const otpB = await startPasswordReset(userB.email);

    const badA = wrongCode(otpA);
    for (let i = 0; i < 5; i++) {
      await verifyOtp(userA.email, badA).expect(400);
    }

    const okB = await verifyOtp(userB.email, otpB).expect(200);
    expect(okB.body.resetToken).toBeTruthy();
  }));

  it('verify-otp: two concurrent wrong attempts are counted (→ +2)', runTest(async () => {
    const { user } = await createTestClient(ctx.dataSource);
    const otp = await startPasswordReset(user.email);
    const bad = wrongCode(otp);

    await Promise.all([verifyOtp(user.email, bad), verifyOtp(user.email, bad)]);

    expect(await readResetAttempts(user.id)).toBe(2);
  }));

  // ─── Full password-reset journey ───────────────────────────────────────────

  it('password reset: 5 wrong OTP then locked; new OTP → reset succeeds; new password logs in', runTest(async () => {
    const { user, password: oldPassword } = await createTestClient(ctx.dataSource);
    const newPassword = 'NewSecretPassword2026!';

    const otp = await startPasswordReset(user.email);
    const bad = wrongCode(otp);
    for (let i = 0; i < 5; i++) {
      await verifyOtp(user.email, bad).expect(400);
    }
    await verifyOtp(user.email, otp).expect(400);

    const freshOtp = await startPasswordReset(user.email);
    const verifyRes = await verifyOtp(user.email, freshOtp).expect(200);
    const resetToken = verifyRes.body.resetToken;
    expect(resetToken).toBeTruthy();

    await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/reset-password')
      .send({ resetToken, password: newPassword })
      .expect(200);

    await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: user.email, password: oldPassword })
      .expect(401);

    const login = await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: user.email, password: newPassword })
      .expect(200);
    expect(login.body.accessToken).toBeDefined();
  }));

  // ─── HAI-61: reserve the attempt BEFORE comparing ──────────────────────────

  it('verify-otp: a parallel burst of 20 wrong guesses + the correct OTP cannot slip past the lock', runTest(async () => {
    const { user } = await createTestClient(ctx.dataSource);
    const otp = await startPasswordReset(user.email);
    const bad = wrongCode(otp);

    const results = await Promise.all([
      ...Array.from({ length: 20 }, () => verifyOtp(user.email, bad)),
      verifyOtp(user.email, otp),
    ]);

    const okCount = results.filter((r) => r.status === 200).length;
    const lockedCount = results.filter(
      (r) => r.status === 400 && /Zu viele Versuche/i.test(String(r.body?.message)),
    ).length;

    // At most 5 attempts may ever be reserved, so at most 5 compares can run.
    expect(await readResetAttempts(user.id)).toBe(5);
    expect(okCount).toBeLessThanOrEqual(1);
    // Every request that did not win one of the 5 reserved slots is locked without a compare.
    expect(lockedCount).toBeGreaterThanOrEqual(15);
  }));

  it('verify-email: a parallel burst of 20 wrong guesses + the correct code cannot slip past the lock', runTest(async () => {
    const email = generateTestEmail('bug109-burst');
    const code = await registerUnverifiedClient(email);
    const bad = wrongCode(code);

    const results = await Promise.all([
      ...Array.from({ length: 20 }, () => verifyEmail(email, bad)),
      verifyEmail(email, code),
    ]);

    const okCount = results.filter((r) => r.status === 200).length;
    const lockedCount = results.filter(
      (r) => r.status === 400 && /Zu viele Versuche/i.test(String(r.body?.message)),
    ).length;

    expect(await readEmailAttempts(email)).toBe(5);
    expect(okCount).toBeLessThanOrEqual(1);
    expect(lockedCount).toBeGreaterThanOrEqual(15);
  }));

  it('verify-otp: the 5th attempt (correct) succeeds and is counted', runTest(async () => {
    const { user } = await createTestClient(ctx.dataSource);
    const otp = await startPasswordReset(user.email);
    const bad = wrongCode(otp);

    for (let i = 0; i < 4; i++) {
      await verifyOtp(user.email, bad).expect(400);
    }
    expect(await readResetAttempts(user.id)).toBe(4);

    const ok = await verifyOtp(user.email, otp).expect(200);
    expect(ok.body.resetToken).toBeTruthy();
    // HAI-61: the successful attempt is reserved too, so the stored count is 5.
    expect(await readResetAttempts(user.id)).toBe(5);
  }));

  it('verify-email: the 5th attempt (correct) succeeds and is counted', runTest(async () => {
    const email = generateTestEmail('bug109-fifth');
    const code = await registerUnverifiedClient(email);
    const bad = wrongCode(code);

    for (let i = 0; i < 4; i++) {
      await verifyEmail(email, bad).expect(400);
    }
    expect(await readEmailAttempts(email)).toBe(4);

    const ok = await verifyEmail(email, code).expect(200);
    expect(ok.body.success).toBe(true);
    expect(await readEmailAttempts(email)).toBe(5);
  }));

  it('verify-otp: the 6th attempt is locked even when the OTP is correct', runTest(async () => {
    const { user } = await createTestClient(ctx.dataSource);
    const otp = await startPasswordReset(user.email);
    const bad = wrongCode(otp);

    for (let i = 0; i < 5; i++) {
      await verifyOtp(user.email, bad).expect(400);
    }
    expect(await readResetAttempts(user.id)).toBe(5);

    const locked = await verifyOtp(user.email, otp).expect(400);
    expect(locked.body.message).toMatch(/Zu viele Versuche/i);
  }));

  it('verify-email: the 6th attempt is locked even when the code is correct', runTest(async () => {
    const email = generateTestEmail('bug109-sixth');
    const code = await registerUnverifiedClient(email);
    const bad = wrongCode(code);

    for (let i = 0; i < 5; i++) {
      await verifyEmail(email, bad).expect(400);
    }
    expect(await readEmailAttempts(email)).toBe(5);

    const locked = await verifyEmail(email, code).expect(400);
    expect(locked.body.message).toMatch(/Zu viele Versuche/i);
  }));

  it('verify-otp: an expired code does not consume an attempt', runTest(async () => {
    const { user } = await createTestClient(ctx.dataSource);
    const otp = await startPasswordReset(user.email);
    const bad = wrongCode(otp);

    await ctx.dataSource
      .getRepository(PasswordResetRequest)
      .update({ userId: user.id }, { expiresAt: new Date(Date.now() - 60 * 1000) });

    await verifyOtp(user.email, bad).expect(410);
    expect(await readResetAttempts(user.id)).toBe(0);
  }));

  it('verify-email: an expired code does not consume an attempt', runTest(async () => {
    const email = generateTestEmail('bug109-expired');
    const code = await registerUnverifiedClient(email);
    const bad = wrongCode(code);

    await ctx.dataSource
      .getRepository(User)
      .update({ email }, { emailVerificationExpires: new Date(Date.now() - 60 * 1000) });

    await verifyEmail(email, bad).expect(410);
    expect(await readEmailAttempts(email)).toBe(0);
  }));

  it('verify-otp: a successful verify keeps the reserved attempt count (not overwritten)', runTest(async () => {
    const { user } = await createTestClient(ctx.dataSource);
    const otp = await startPasswordReset(user.email);
    const bad = wrongCode(otp);

    await verifyOtp(user.email, bad).expect(400);
    await verifyOtp(user.email, bad).expect(400);
    expect(await readResetAttempts(user.id)).toBe(2);

    await verifyOtp(user.email, otp).expect(200);
    // HAI-61: the success path must not write the counter back; 2 wrong + 1 reserved = 3.
    expect(await readResetAttempts(user.id)).toBe(3);
  }));

  // ─── Migration ─────────────────────────────────────────────────────────────

  it('migration: adds failedAttempts to password_reset_requests and users', runTest(async () => {
    const rows: Array<{ table_name: string; column_name: string; column_default: string }> =
      await ctx.dataSource.query(
        `SELECT table_name, column_name, column_default
           FROM information_schema.columns
          WHERE (table_name = 'password_reset_requests' AND column_name = 'failedAttempts')
             OR (table_name = 'users' AND column_name = 'emailVerificationFailedAttempts')`,
      );
    expect(rows.map((r) => `${r.table_name}.${r.column_name}`).sort()).toEqual([
      'password_reset_requests.failedAttempts',
      'users.emailVerificationFailedAttempts',
    ]);
    for (const row of rows) {
      expect(String(row.column_default)).toContain('0');
    }
  }));
});
