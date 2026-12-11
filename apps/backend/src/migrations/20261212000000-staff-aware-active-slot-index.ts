import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 1.0.7 §3.3 (HAI-10) — make the active-slot unique index staff aware.
 *
 * `uq_active_bookings_slot` (migration `20260827000001`) guarantees that a provider
 * never has two active bookings at the same start time. With a team, two *different*
 * staff members may legitimately start at the same time, so the classic provider-wide
 * index would reject the second one.
 *
 * Two partial indexes replace it:
 *  - `uq_active_bookings_slot`        → rows without a staff member keep the classic
 *    provider-wide guarantee (old clients, `staffId IS NULL`).
 *  - `uq_active_bookings_staff_slot`  → rows with a staff member are unique per
 *    (provider, date, time, staff), so the same person cannot be double-booked while
 *    two people can work in parallel.
 *
 * Timestamp (`20261212000000`) sits *after* both the B1 team model
 * (`20261210000000`, which adds `bookings.staffId`) and the HAI-9 rollback-safety
 * migration (`20261211000000`). Production already applied those two, so this index
 * migration runs last there and in the test DB.
 *
 * `down()` restores the classic provider-wide unique index. It therefore FAILS if two
 * team members currently have active (non-cancelled) bookings at the same start time —
 * the recreated provider-wide index would reject that pair. That is expected: a
 * rollback requires those duplicate-slot bookings to be cleared first.
 */
export class StaffAwareActiveSlotIndex20261212000000 implements MigrationInterface {
  name = 'StaffAwareActiveSlotIndex20261212000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Idempotent: a partially applied / interrupted run must be re-runnable.
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_active_bookings_staff_slot"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_active_bookings_slot"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_active_bookings_slot" ON "bookings" ("providerId", "scheduledDate", "scheduledTime") WHERE "status" <> 'CANCELLED' AND "staffId" IS NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_active_bookings_staff_slot" ON "bookings" ("providerId", "scheduledDate", "scheduledTime", "staffId") WHERE "status" <> 'CANCELLED' AND "staffId" IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_active_bookings_staff_slot"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_active_bookings_slot"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_active_bookings_slot" ON "bookings" ("providerId", "scheduledDate", "scheduledTime") WHERE "status" <> 'CANCELLED'`,
    );
  }
}
