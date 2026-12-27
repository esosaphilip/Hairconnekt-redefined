import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BUG-109 (HAI-57): a 6-digit code must be locked after 5 wrong guesses so an
 * attacker cannot keep guessing (the space is only 1,000,000 — brute-forceable).
 *
 * There are two 6-digit code stores:
 *   - `users.emailVerificationCode` (email verification) → new counter
 *     `users.emailVerificationFailedAttempts`.
 *   - `password_reset_requests.otpHash` (password reset OTP) → new counter
 *     `password_reset_requests.failedAttempts`.
 *
 * Both are additive `integer NOT NULL DEFAULT 0` columns, so existing rows and
 * any code issued before this migration start at 0 (no lock).
 */
export class AddCodeFailedAttempts20261228000000 implements MigrationInterface {
  name = 'AddCodeFailedAttempts20261228000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "password_reset_requests" ADD COLUMN IF NOT EXISTS "failedAttempts" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "emailVerificationFailedAttempts" integer NOT NULL DEFAULT 0`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "emailVerificationFailedAttempts"`,
    );
    await queryRunner.query(
      `ALTER TABLE "password_reset_requests" DROP COLUMN IF EXISTS "failedAttempts"`,
    );
  }
}
