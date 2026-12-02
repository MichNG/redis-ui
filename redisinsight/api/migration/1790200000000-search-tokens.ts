import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Token stream for native full-text matching (GAP-06).
 *
 * Adds `tokens` (space-wrapped, stemmed words) to `search_document`. Existing
 * rows get an empty string; they become searchable by full text again after a
 * rebuild (the indexer recomputes projections, see POST /search/indexes/:name/rebuild).
 */
export class SearchTokens1790200000000 implements MigrationInterface {
  name = 'SearchTokens1790200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "search_document" ADD COLUMN "tokens" text NOT NULL DEFAULT ('')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "search_document" DROP COLUMN "tokens"`,
    );
  }
}
