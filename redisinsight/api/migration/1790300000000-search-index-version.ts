import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Projection schema version on search indexes (GAP-40).
 *
 * Lets the product detect indexes built with an older projection (e.g. before
 * the `tokens` column) and flag them as `stale` instead of silently returning
 * incomplete results. Existing rows default to version 1.
 */
export class SearchIndexVersion1790300000000 implements MigrationInterface {
  name = 'SearchIndexVersion1790300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "search_index" ADD COLUMN "version" integer NOT NULL DEFAULT (1)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "search_index" DROP COLUMN "version"`,
    );
  }
}
