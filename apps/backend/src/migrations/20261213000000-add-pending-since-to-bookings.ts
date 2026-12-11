import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * HAI-16 §B.7 — the team request-expiry clock restarts when a booking becomes PENDING
 * again (a reschedule). The expiry therefore needs its own "pending since" timestamp
 * instead of `createdAt`, which never changes.
 *
 * Nullable: every existing row keeps NULL and classic bookings never set it, so the
 * scheduler computes the deadline as `coalesce(pendingSince, createdAt) + 24 h`.
 *
 * Timestamp (`20261213000000`) sits after the staff-aware slot index
 * (`20261212000000`), so it runs last in production and in the test DB.
 */
export class AddPendingSinceToBookings20261213000000 implements MigrationInterface {
  name = 'AddPendingSinceToBookings20261213000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Idempotent: a partially applied / interrupted run must be re-runnable.
    await queryRunner.query(
      `ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "pendingSince" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "bookings" DROP COLUMN IF EXISTS "pendingSince"`);
  }
}
