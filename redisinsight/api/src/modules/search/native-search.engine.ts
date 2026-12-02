import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  RequestTimeoutException,
} from '@nestjs/common';
import { ClientMetadata } from 'src/common/models';
import { DatabaseClientFactory } from 'src/modules/database/providers/database.client.factory';
import { getShards } from 'src/modules/browser/utils';
import { NativeSearchRepository } from 'src/modules/search/repositories/native-search.repository';
import { SearchIndexEntity } from 'src/modules/search/entities/search-index.entity';
import { SearchIndexerService } from 'src/modules/search/native/search-indexer.service';
import { SearchIndexSyncService } from 'src/modules/search/native/search-index-sync.service';
import {
  compileNativeQuery,
  UnsupportedNativeQueryError,
} from 'src/modules/search/native/query-compiler';
import {
  CreateSearchIndexDto,
  QuickScanDto,
  QuickScanResultDto,
  SearchCapabilitiesDto,
  SearchDocumentDto,
  SearchIndexDetailsDto,
  SearchIndexSummaryDto,
  SearchQueryDto,
  SearchResultDto,
  SuggestResultDto,
  SuggestSearchDto,
} from 'src/modules/search/dto';
import { CURRENT_SEARCH_SCHEMA_VERSION } from 'src/modules/search/models/native-search.models';

const intEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

/**
 * Built-in search engine: works on plain Redis (no Redis Query Engine module).
 *
 * Owns the `search_index` / `search_document` tables; indexing happens through
 * `SearchIndexerService`, querying compiles the documented subset into SQL.
 */
@Injectable()
export class NativeSearchEngine {
  private readonly logger = new Logger('NativeSearchEngine');

  constructor(
    private readonly repository: NativeSearchRepository,
    private readonly indexer: SearchIndexerService,
    private readonly databaseClientFactory: DatabaseClientFactory,
    @Optional()
    private readonly syncService?: SearchIndexSyncService,
  ) {}

  public capabilities(): SearchCapabilitiesDto {
    return {
      engine: 'native',
      supports: {
        fullText: true,
        tag: true,
        numeric: true,
        geo: false,
        vector: false,
        aggregate: false,
        explain: false,
        profile: false,
        sort: true,
      },
      limits: {
        maxResults: 500,
        maxScanKeys: intEnv('RI_SEARCH_SCAN_BUDGET', 10_000),
        maxIndexDocs: intEnv('RI_SEARCH_MAX_INDEX_DOCS', 100_000),
        maxValueBytes: intEnv('RI_SEARCH_MAX_VALUE_BYTES', 8192),
      },
    };
  }

  public async listIndexes(
    databaseId: string,
  ): Promise<SearchIndexSummaryDto[]> {
    const indexes = await this.repository.findIndexes(databaseId);
    return indexes.map((index) => this.toSummary(index));
  }

  public async getIndex(
    databaseId: string,
    name: string,
  ): Promise<SearchIndexDetailsDto> {
    const index = await this.repository.findIndex(databaseId, name);
    if (!index) {
      throw new NotFoundException(`Search index "${name}" was not found`);
    }
    return this.toDetails(index);
  }

  public async createIndex(
    databaseId: string,
    dto: CreateSearchIndexDto,
    clientMetadata: ClientMetadata,
  ): Promise<SearchIndexDetailsDto> {
    const existing = await this.repository.findIndex(databaseId, dto.name);
    if (existing) {
      throw new ConflictException(`Search index "${dto.name}" already exists`);
    }

    await this.ensureKeyspaceNotifications(clientMetadata);

    const index = await this.repository.createIndex(databaseId, {
      name: dto.name,
      engine: 'native',
      prefixes: dto.prefixes ?? [],
      keyType: dto.keyType ?? 'any',
      schema: dto.schema ?? [],
      status: 'building',
      stats: { docs: 0, records: 0, terms: 0, progress: 0 },
      version: CURRENT_SEARCH_SCHEMA_VERSION,
    });

    // Build asynchronously: the caller gets the index immediately and can poll
    // GET /search/indexes/:name for `status`/`progress`.
    void this.indexer.build(index.id, clientMetadata);
    this.syncService?.watch(databaseId, index);

    return this.toDetails(index);
  }

  public async deleteIndex(databaseId: string, name: string): Promise<void> {
    const index = await this.repository.findIndex(databaseId, name);
    if (!index) {
      throw new NotFoundException(`Search index "${name}" was not found`);
    }
    await this.repository.deleteIndex(index.id);
    this.syncService?.forget(index.id);
  }

  public async rebuild(
    databaseId: string,
    name: string,
    clientMetadata: ClientMetadata,
  ): Promise<SearchIndexDetailsDto> {
    const index = await this.repository.findIndex(databaseId, name);
    if (!index) {
      throw new NotFoundException(`Search index "${name}" was not found`);
    }

    await this.repository.clearDocuments(index.id);
    index.status = 'building';
    index.stats = { docs: 0, records: 0, terms: 0, progress: 0 };
    await this.repository.saveIndex(index);
    void this.indexer.build(index.id, clientMetadata);
    this.syncService?.watch(databaseId, index);

    return this.toDetails(index);
  }

  public async query(
    databaseId: string,
    dto: SearchQueryDto,
  ): Promise<SearchResultDto | Record<string, unknown>> {
    const index = await this.repository.findIndex(databaseId, dto.index);
    if (!index) {
      throw new NotFoundException(`Search index "${dto.index}" was not found`);
    }

    const offset = dto.offset ?? 0;
    const limit = dto.limit ?? 50;
    const startedAt = Date.now();
    let compiled: ReturnType<typeof compileNativeQuery>;
    try {
      compiled = compileNativeQuery(dto.query);
    } catch (error) {
      if (error instanceof UnsupportedNativeQueryError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }

    const [rows, total] = await this.withTimeout(
      this.repository.queryDocuments(
        index.id,
        compiled.clauses,
        offset,
        limit,
        dto.sort,
        compiled.rankTerms,
      ),
      intEnv('RI_SEARCH_QUERY_TIMEOUT_MS', 10_000),
      dto.index,
    );

    if ((dto.format ?? 'documents') === 'keys') {
      return {
        cursor: offset + limit >= total ? 0 : offset + limit,
        total,
        scanned: offset + rows.length,
        keys: rows.map((row) => ({ name: row.keyName, type: row.keyType })),
        maxResults: null,
      };
    }

    const rankTerms = compiled.rankTerms ?? [];
    const countOccurrences = (haystack: string, needle: string): number =>
      needle ? haystack.split(needle).length - 1 : 0;

    const documents: SearchDocumentDto[] = rows.map((row) => ({
      key: row.keyName,
      type: row.keyType,
      ttl: row.ttl,
      score: rankTerms.length
        ? rankTerms.reduce(
            (sum, term) =>
              sum + countOccurrences(` ${row.tokens ?? ''} `, ` ${term} `),
            0,
          )
        : undefined,
      fields: row.fields,
    }));

    return {
      total,
      offset,
      limit,
      documents,
      truncated: offset + limit < total,
      executionMs: Date.now() - startedAt,
      warnings:
        index.status === 'stale'
          ? ['index is stale; run rebuild for up-to-date results']
          : [],
    } as SearchResultDto;
  }

  public async scan(
    clientMetadata: ClientMetadata,
    dto: QuickScanDto,
  ): Promise<QuickScanResultDto> {
    const client =
      await this.databaseClientFactory.getOrCreateClient(clientMetadata);
    const nodes = await getShards(client);
    const count = dto.count ?? 50;
    const budget = Math.min(
      dto.scanBudget ?? intEnv('RI_SEARCH_SCAN_BUDGET', 10_000),
      50_000,
    );
    const pattern = dto.pattern?.trim() || '*';
    const types = dto.types?.length ? new Set(dto.types) : undefined;
    const matcher = this.buildValueMatcher(dto);
    const documents: SearchDocumentDto[] = [];

    let scanned = 0;
    let cursor = dto.cursor ?? '0';
    let lastCursor = '0';
    let exhausted = true;

    for (const node of nodes) {
      let nodeCursor = node === nodes[0] ? String(cursor) : '0';
      do {
        const [nextCursor, keys] = (await node.sendCommand(
          ['SCAN', nodeCursor, 'MATCH', pattern, 'COUNT', 500],
          { replyEncoding: 'utf8' },
        )) as [string, string[]];

        nodeCursor = String(nextCursor);
        lastCursor = nodeCursor;
        const batch = keys ?? [];
        scanned += batch.length;

        const projected = await this.indexer.projectKeys(node, batch, 'any');

        projected.forEach((document) => {
          if (types && !types.has(document.keyType)) {
            return;
          }
          if (matcher && !matcher(document.text)) {
            return;
          }
          if (documents.length < count) {
            documents.push({
              key: document.keyName,
              type: document.keyType,
              ttl: document.ttl,
              fields: document.fields,
            });
          }
        });

        if (documents.length >= count || scanned >= budget) {
          exhausted = false;
          break;
        }
      } while (nodeCursor !== '0');

      if (!exhausted || documents.length >= count) {
        break;
      }
    }

    return {
      cursor: exhausted ? '0' : lastCursor,
      scanned,
      total: documents.length,
      truncated: !exhausted || scanned >= budget,
      documents,
    };
  }

  /**
   * Decision 3: managed clusters must publish keyspace notifications so the
   * index can be kept in sync without a full rescan. We verify the server
   * setting before creating an index; `RI_SEARCH_REQUIRE_NOTIFICATIONS=false`
   * is the documented escape hatch for local/dev Redis.
   */
  private async ensureKeyspaceNotifications(
    clientMetadata: ClientMetadata,
  ): Promise<void> {
    if (process.env.RI_SEARCH_REQUIRE_NOTIFICATIONS === 'false') {
      return;
    }

    const client =
      await this.databaseClientFactory.getOrCreateClient(clientMetadata);

    let flags = '';
    try {
      const reply = (await client.sendCommand(
        ['CONFIG', 'GET', 'notify-keyspace-events'],
        { replyEncoding: 'utf8' },
      )) as string[];
      flags = Array.isArray(reply) ? String(reply[1] ?? '') : '';
    } catch (error) {
      throw new BadRequestException(
        'Cannot verify Redis keyspace notifications (CONFIG GET failed). ' +
          'Enable them with `CONFIG SET notify-keyspace-events KEA`, or set ' +
          'RI_SEARCH_REQUIRE_NOTIFICATIONS=false for local development.',
      );
    }

    const enabled =
      flags.includes('A') || (flags.includes('K') && flags.includes('$'));

    if (!enabled) {
      throw new BadRequestException(
        'Redis keyspace notifications are required to keep the search index ' +
          'in sync. Run `CONFIG SET notify-keyspace-events KEA` or set ' +
          'RI_SEARCH_REQUIRE_NOTIFICATIONS=false for local development.',
      );
    }
  }

  /**
   * Autocomplete / prefix suggestions for a native index (GAP-13).
   */
  public async suggest(
    clientMetadata: ClientMetadata,
    dto: SuggestSearchDto,
  ): Promise<SuggestResultDto> {
    const index = await this.repository.findIndex(
      clientMetadata.databaseId,
      dto.index,
    );
    if (!index) {
      throw new NotFoundException(`Search index "${dto.index}" was not found`);
    }

    const suggestions = await this.repository.suggestTokens(
      index.id,
      dto.prefix,
      Math.min(dto.limit ?? 10, 50),
    );

    return { suggestions };
  }

  /**
   * Returns all matching documents (bounded) for export. Uses the same compiler
   * as `query` but pages through results so exports are not capped at one page.
   */
  public async exportDocuments(
    databaseId: string,
    index: string,
    query: string,
    maxRows: number,
  ): Promise<SearchDocumentDto[]> {
    const indexEntity = await this.repository.findIndex(databaseId, index);
    if (!indexEntity) {
      throw new NotFoundException(`Search index "${index}" was not found`);
    }

    let compiled: ReturnType<typeof compileNativeQuery>;
    try {
      compiled = compileNativeQuery(query);
    } catch (error) {
      if (error instanceof UnsupportedNativeQueryError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
    const pageSize = 500;
    const documents: SearchDocumentDto[] = [];
    let offset = 0;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const [rows, total] = await this.repository.queryDocuments(
        indexEntity.id,
        compiled.clauses,
        offset,
        Math.min(pageSize, Math.max(0, maxRows - documents.length)),
      );

      rows.forEach((row) => {
        documents.push({
          key: row.keyName,
          type: row.keyType,
          ttl: row.ttl,
          fields: row.fields,
        });
      });

      offset += rows.length;
      if (!rows.length || offset >= total || documents.length >= maxRows) {
        break;
      }
    }

    return documents;
  }

  // ------------------------------------------------------------------ helpers

  private buildValueMatcher(
    dto: QuickScanDto,
  ): ((text: string) => boolean) | undefined {
    if (!dto.valueQuery) {
      return undefined;
    }

    if ((dto.valueMode ?? 'contains') === 'regex') {
      try {
        const pattern = new RegExp(dto.valueQuery, 'i');
        return (text: string) => pattern.test(text);
      } catch (error) {
        throw new BadRequestException(
          `Invalid regular expression: ${(error as Error)?.message}`,
        );
      }
    }

    const needle = dto.valueQuery.toLowerCase();
    return (text: string) => text.toLowerCase().includes(needle);
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    index: string,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new RequestTimeoutException(
              `Search query on "${index}" timed out after ${timeoutMs} ms`,
            ),
          ),
        timeoutMs,
      );
      if (typeof (timer as any)?.unref === 'function') {
        (timer as any).unref();
      }
    });

    try {
      return await Promise.race([promise, timeout]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  private toSummary(index: SearchIndexEntity): SearchIndexSummaryDto {
    const stats = index.stats ?? { docs: 0, records: 0, terms: 0 };
    const types = (index.schema ?? []).map((field) => field.type);
    // Flag indexes built with an older projection as stale (GAP-40).
    const status =
      (index.version ?? 1) < CURRENT_SEARCH_SCHEMA_VERSION
        ? 'stale'
        : index.status;

    return {
      name: index.name,
      prefixes: index.prefixes ?? [],
      types,
      docs: stats.docs ?? 0,
      records: stats.records ?? 0,
      terms: stats.terms ?? 0,
      fields: (index.schema ?? []).length,
      engine: 'native',
      status: status as SearchIndexSummaryDto['status'],
    };
  }

  private toDetails(index: SearchIndexEntity): SearchIndexDetailsDto {
    const summary = this.toSummary(index);
    return {
      ...summary,
      keyType: index.keyType,
      lastError: index.lastError,
      progress: index.stats?.progress,
      version: index.version,
      createdAt: index.createdAt?.toISOString?.(),
      schema: index.schema ?? [],
    };
  }
}
