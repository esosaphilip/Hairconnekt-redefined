import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BUG-114 (HAI-60): the resend cooldown must only start after an email that was
 * actually delivered. Previously "last sent" was derived as
 * `emailVerificationExpires - 30 min`, so a send that FAILED still armed the
 * 2-minute cooldown. This nullable column records the instant the verification
 * email was accepted by the provider. Null (never sent, or a legacy row) means
 * "no cooldown".
 */
export class AddUserEmailVerificationSentAt20261227000000 implements MigrationInterface {
  name = 'AddUserEmailVerificationSentAt20261227000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "emailVerificationSentAt" timestamptz`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "emailVerificationSentAt"`);
  }
}
