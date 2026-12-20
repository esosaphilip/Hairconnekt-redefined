import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 1.0.7 §3.3 — the per-provider auto-accept switch. When it is on, a new booking is
 * created straight as CONFIRMED instead of PENDING; when off, the classic request/accept
 * flow is unchanged.
 *
 * `NOT NULL DEFAULT false` so every existing provider keeps today's behaviour (no
 * auto-accept) without a backfill.
 *
 * Timestamp (`20261215000000`) sits after the staff e-mail tracking column
 * (`20261214000000`), so it runs last in production and in the test DB.
 */
export class AddAutoAcceptBookingsToProviders20261215000000 implements MigrationInterface {
  name = 'AddAutoAcceptBookingsToProviders20261215000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Idempotent: a partially applied / interrupted run must be re-runnable.
    await queryRunner.query(
      `ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "autoAcceptBookings" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "providers" DROP COLUMN IF EXISTS "autoAcceptBookings"`);
  }
}
