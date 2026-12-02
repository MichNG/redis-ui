import { MigrationInterface, QueryRunner } from 'typeorm';

export class SearchIndex1785200000000 implements MigrationInterface {
  name = 'SearchIndex1785200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "search_index" (
        "id" varchar PRIMARY KEY NOT NULL,
        "databaseId" varchar NOT NULL,
        "name" varchar NOT NULL,
        "engine" varchar NOT NULL DEFAULT ('native'),
        "prefixes" text NOT NULL,
        "keyType" varchar NOT NULL DEFAULT ('any'),
        "schema" text,
        "status" varchar NOT NULL DEFAULT ('building'),
        "stats" text,
        "lastError" text,
        "createdAt" datetime NOT NULL DEFAULT (datetime('now')),
        "updatedAt" datetime NOT NULL DEFAULT (datetime('now')),
        CONSTRAINT "FK_search_index_databaseId" FOREIGN KEY ("databaseId") REFERENCES "database_instance" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_search_index_db_name" ON "search_index" ("databaseId", "name")`,
    );

    await queryRunner.query(
      `CREATE TABLE "search_document" (
        "id" varchar PRIMARY KEY NOT NULL,
        "indexId" varchar NOT NULL,
        "keyName" varchar NOT NULL,
        "keyType" varchar NOT NULL,
        "ttl" integer,
        "sizeBytes" integer,
        "fields" text NOT NULL,
        "text" text NOT NULL,
        "fieldText" text NOT NULL DEFAULT (''),
        "tags" text NOT NULL,
        "numerics" text NOT NULL,
        "hash" varchar(64) NOT NULL,
        "updatedAt" datetime NOT NULL DEFAULT (datetime('now')),
        CONSTRAINT "FK_search_document_indexId" FOREIGN KEY ("indexId") REFERENCES "search_index" ("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_search_doc_index_key" ON "search_document" ("indexId", "keyName")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_search_doc_index_type" ON "search_document" ("indexId", "keyType")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_search_doc_index_type"`);
    await queryRunner.query(`DROP INDEX "IDX_search_doc_index_key"`);
    await queryRunner.query(`DROP TABLE "search_document"`);
    await queryRunner.query(`DROP INDEX "IDX_search_index_db_name"`);
    await queryRunner.query(`DROP TABLE "search_index"`);
  }
}
