import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * HAI-18 §5 — the team e-mail state-sync record. Each booking remembers which person was
 * last e-mailed and for which slot, so the next confirmation/cancellation is re-read as
 * new-vs-moved-vs-reassigned instead of being mailed twice.
 *
 * All three columns are nullable: every existing row keeps NULL (nothing was mailed yet)
 * and classic bookings never set them.
 *
 * Timestamp (`20261214000000`) sits after the HAI-16 pending-since column
 * (`20261213000000`), so it runs last in production and in the test DB.
 */
export class AddStaffEmailTrackingToBookings20261214000000 implements MigrationInterface {
  name = 'AddStaffEmailTrackingToBookings20261214000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Idempotent: a partially applied / interrupted run must be re-runnable.
    await queryRunner.query(
      `ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "staffEmailedStaffId" uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "staffEmailedDate" date`,
    );
    await queryRunner.query(
      `ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "staffEmailedTime" time`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "bookings" DROP COLUMN IF EXISTS "staffEmailedTime"`);
    await queryRunner.query(`ALTER TABLE "bookings" DROP COLUMN IF EXISTS "staffEmailedDate"`);
    await queryRunner.query(`ALTER TABLE "bookings" DROP COLUMN IF EXISTS "staffEmailedStaffId"`);
  }
}
