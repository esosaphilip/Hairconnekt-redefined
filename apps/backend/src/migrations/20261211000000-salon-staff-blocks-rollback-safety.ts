import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 1.0.7 §1 (HAI-9 fix 1) — rollback safety for the B1 team data model.
 *
 * `time_blocks.staffId` is added by `CreateSalonStaffTables20261210000000`. Dropping
 * that column alone would keep the rows it belongs to, and every existing block query
 * reads a block with `staffId IS NULL` as a whole-salon block — so a rollback would
 * silently turn each staff absence into a salon-wide closure.
 *
 * TypeORM reverts the newest migration first, so this `down()` runs before the B1
 * `down()`: staff absences are deleted while the column still exists, provider-wide
 * blocks (`staffId IS NULL`) stay.
 */
export class SalonStaffBlocksRollbackSafety20261211000000 implements MigrationInterface {
  name = 'SalonStaffBlocksRollbackSafety20261211000000';

  public async up(): Promise<void> {
    // No schema change: this migration only exists for its down() (see above).
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "time_blocks" WHERE "staffId" IS NOT NULL`);
  }
}
