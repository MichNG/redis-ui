import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Make application settings per-user.
 *
 * Before this migration the `settings` table had a single global row and the
 * local repository ignored `sessionMetadata`, so every RedisInsight identity
 * shared one set of preferences (theme, language, ...). This migration adds an
 * indexed `userId` column, backfills the existing row with the single-user id
 * `'1'` (so desktop / single-user installs keep their settings) and creates a
 * unique index so each identity resolves exactly one row.
 */
export class SettingsPerUser1790000000000 implements MigrationInterface {
  name = 'SettingsPerUser1790000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "settings" ADD COLUMN "userId" varchar NOT NULL DEFAULT ('1')`,
    );
    await queryRunner.query(
      `UPDATE "settings" SET "userId" = '1' WHERE "userId" IS NULL`,
    );
    // The previous global design could only ever use one row, but be defensive:
    // collapse any accidental duplicates so the unique index below cannot fail
    // (which would block startup).
    await queryRunner.query(
      `DELETE FROM "settings" WHERE "id" NOT IN (SELECT MIN("id") FROM "settings")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_settings_userId" ON "settings" ("userId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_settings_userId"`);
    await queryRunner.query(
      `CREATE TABLE "temporary_settings" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "data" varchar)`,
    );
    await queryRunner.query(
      `INSERT INTO "temporary_settings"("id", "data") SELECT "id", "data" FROM "settings"`,
    );
    await queryRunner.query(`DROP TABLE "settings"`);
    await queryRunner.query(
      `ALTER TABLE "temporary_settings" RENAME TO "settings"`,
    );
  }
}
