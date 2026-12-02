import { Module } from '@nestjs/common';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import { NativeSearchEngine } from './native-search.engine';
import { SearchIndexerService } from './native/search-indexer.service';
import { SearchIndexSyncService } from './native/search-index-sync.service';
import { NativeSearchRepository } from './repositories/native-search.repository';

/**
 * Search workspace API (P1–P3).
 *
 * Routed under `/databases/:dbInstance` by `app.routes.ts`, so the existing
 * `res.locals.session` contract and RBAC target resolution (@BrowserClientMetadata)
 * work exactly as they do for the browser controllers.
 *
 * Two engines behind one API:
 *  - RQE (`FT.*`) is used when the Redis Query Engine module is present;
 *  - NativeSearchEngine (this module's tables) is used otherwise.
 */
@Module({
  controllers: [SearchController],
  providers: [
    SearchService,
    NativeSearchEngine,
    SearchIndexerService,
    SearchIndexSyncService,
    NativeSearchRepository,
  ],
  exports: [SearchService],
})
export class SearchModule {}
