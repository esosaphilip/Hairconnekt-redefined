import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 1.0.7 §1 — Salon & Barbershop team data model (additive, no backfill).
 * Creates `staff`, `staff_services`, `staff_schedules` and adds the nullable
 * `staffId` / `requestedStaffId` columns to existing tables. No existing column,
 * index or constraint is changed.
 */
export class CreateSalonStaffTables20261210000000 implements MigrationInterface {
  name = 'CreateSalonStaffTables20261210000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── staff (§1.1) ────────────────────────────────────────────────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "staff" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "providerId" uuid NOT NULL,
        "userId" uuid NULL,
        "isOwner" boolean NOT NULL DEFAULT false,
        "displayName" varchar(60) NOT NULL,
        "avatarUrl" varchar NULL,
        "email" varchar(254) NULL,
        "emailConsentAt" timestamptz NULL,
        "emailOptOutAt" timestamptz NULL,
        "emailUnsubscribeTokenHash" varchar(64) NULL,
        "isBookable" boolean NOT NULL DEFAULT true,
        "sortOrder" integer NOT NULL DEFAULT 0,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz NOT NULL DEFAULT now(),
        "deletedAt" timestamptz NULL,
        CONSTRAINT "PK_staff_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_staff_emailUnsubscribeTokenHash" UNIQUE ("emailUnsubscribeTokenHash"),
        CONSTRAINT "FK_staff_providerId" FOREIGN KEY ("providerId") REFERENCES "providers"("id")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_staff_providerId" ON "staff" ("providerId")
    `);

    // Only one owner entry per provider among non-deleted rows.
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_staff_owner_per_provider"
      ON "staff" ("providerId")
      WHERE "isOwner" = true AND "deletedAt" IS NULL
    `);

    // A staff `userId` is unique only among non-deleted rows, so an owner entry can
    // be soft-deleted and created again (review HAI-8 #1).
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_staff_userId_active"
      ON "staff" ("userId")
      WHERE "userId" IS NOT NULL AND "deletedAt" IS NULL
    `);

    // ── staff_services (§1.2) — composite PK join table ─────────────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "staff_services" (
        "staffId" uuid NOT NULL,
        "serviceId" uuid NOT NULL,
        CONSTRAINT "PK_staff_services" PRIMARY KEY ("staffId", "serviceId"),
        CONSTRAINT "FK_staff_services_staffId" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_staff_services_serviceId" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE CASCADE
      )
    `);

    // ── staff_schedules (§1.3) ──────────────────────────────────────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "staff_schedules" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "staffId" uuid NOT NULL,
        "dayOfWeek" integer NOT NULL,
        "isOpen" boolean NOT NULL DEFAULT false,
        "openTime" time NULL,
        "closeTime" time NULL,
        CONSTRAINT "PK_staff_schedules_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_staff_schedules_staffId_dayOfWeek" UNIQUE ("staffId", "dayOfWeek"),
        CONSTRAINT "FK_staff_schedules_staffId" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_staff_schedules_staffId_dayOfWeek"
      ON "staff_schedules" ("staffId", "dayOfWeek")
    `);

    // ── time_blocks.staffId (§1.4) ──────────────────────────────────────────
    await queryRunner.query(`ALTER TABLE "time_blocks" ADD COLUMN "staffId" uuid NULL`);
    await queryRunner.query(`
      ALTER TABLE "time_blocks"
      ADD CONSTRAINT "FK_time_blocks_staffId"
      FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE CASCADE
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_time_blocks_staffId" ON "time_blocks" ("staffId")
    `);

    // ── bookings.staffId + bookings.requestedStaffId (§1.5) ─────────────────
    await queryRunner.query(`ALTER TABLE "bookings" ADD COLUMN "staffId" uuid NULL`);
    await queryRunner.query(`ALTER TABLE "bookings" ADD COLUMN "requestedStaffId" uuid NULL`);
    await queryRunner.query(`
      ALTER TABLE "bookings"
      ADD CONSTRAINT "FK_bookings_staffId"
      FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE SET NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "bookings"
      ADD CONSTRAINT "FK_bookings_requestedStaffId"
      FOREIGN KEY ("requestedStaffId") REFERENCES "staff"("id") ON DELETE SET NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_bookings_staffId" ON "bookings" ("staffId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // bookings
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_bookings_staffId"`);
    await queryRunner.query(`ALTER TABLE "bookings" DROP CONSTRAINT IF EXISTS "FK_bookings_requestedStaffId"`);
    await queryRunner.query(`ALTER TABLE "bookings" DROP CONSTRAINT IF EXISTS "FK_bookings_staffId"`);
    await queryRunner.query(`ALTER TABLE "bookings" DROP COLUMN IF EXISTS "requestedStaffId"`);
    await queryRunner.query(`ALTER TABLE "bookings" DROP COLUMN IF EXISTS "staffId"`);

    // time_blocks
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_time_blocks_staffId"`);
    await queryRunner.query(`ALTER TABLE "time_blocks" DROP CONSTRAINT IF EXISTS "FK_time_blocks_staffId"`);
    await queryRunner.query(`ALTER TABLE "time_blocks" DROP COLUMN IF EXISTS "staffId"`);

    // staff child tables before parent
    await queryRunner.query(`DROP TABLE IF EXISTS "staff_schedules"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "staff_services"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_staff_userId_active"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_staff_owner_per_provider"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_staff_providerId"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "staff"`);
  }
}
