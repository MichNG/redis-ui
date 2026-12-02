import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-user query library (GAP-30).
 *
 * Before this migration every saved query in a database was visible to, and
 * editable by, every user. This adds `ownerUserId` and `shared`:
 *  - new items are stamped with the creator id and are private by default;
 *  - `shared = 1` items (e.g. seeded samples) stay visible to everyone;
 *  - legacy rows are backfilled with `ownerUserId = 'single-user'` and
 *    `shared = 1`, preserving the previous "visible to all" behaviour so an
 *    upgrade does not hide anyone's saved queries.
 */
export class QueryLibraryOwner1790100000000 implements MigrationInterface {
  name = 'QueryLibraryOwner1790100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "query_library" ADD COLUMN "ownerUserId" varchar`,
    );
    await queryRunner.query(
      `ALTER TABLE "query_library" ADD COLUMN "shared" boolean NOT NULL DEFAULT (0)`,
    );
    await queryRunner.query(
      `UPDATE "query_library" SET "ownerUserId" = 'single-user' WHERE "ownerUserId" IS NULL`,
    );
    await queryRunner.query(
      `UPDATE "query_library" SET "shared" = 1 WHERE "ownerUserId" = 'single-user'`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_query_library_owner" ON "query_library" ("databaseId", "indexName", "ownerUserId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_query_library_owner"`);
    await queryRunner.query(
      `ALTER TABLE "query_library" DROP COLUMN "shared"`,
    );
    await queryRunner.query(
      `ALTER TABLE "query_library" DROP COLUMN "ownerUserId"`,
    );
  }
}
