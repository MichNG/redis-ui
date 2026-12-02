import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { uniq } from 'lodash';
import { ClientMetadata } from 'src/common/models';
import { DatabaseClientFactory } from 'src/modules/database/providers/database.client.factory';
import { DatabaseService } from 'src/modules/database/database.service';
import { RbacService } from 'src/modules/rbac/rbac.service';
import { AccessTarget, Principal } from 'src/modules/rbac/models/rbac.models';
import { tagScopeValues } from 'src/modules/rbac/rbac.evaluate';
import { RedisClient } from 'src/modules/redis/client';
import { catchRedisSearchError } from 'src/utils';
import { getShards } from 'src/modules/browser/utils';
import { convertIndexInfoReply } from 'src/modules/browser/utils/redisIndexInfo';
import {
  AggregateResultDto,
  AggregateSearchDto,
  CreateSearchIndexDto,
  ExplainResultDto,
  ExplainSearchDto,
  ExportSearchDto,
  QuickScanDto,
  QuickScanResultDto,
  SearchCapabilitiesDto,
  SearchDocumentDto,
  SearchEngineKind,
  SearchIndexDetailsDto,
  SearchIndexSummaryDto,
  SearchQueryDto,
  SearchResultDto,
  SuggestResultDto,
  SuggestSearchDto,
} from './dto';
import { NativeSearchEngine } from './native-search.engine';

interface DetectedEngine {
  engine: SearchEngineKind;
  version?: string;
}

/**
 * Search API facade.
 *
 * P1/P2 only: it talks to the Redis Query Engine (`FT.*`) and exposes value
 * results (documents with field/value pairs) plus a `keys` compatibility mode
 * for the Browse workspace. The built-in `NativeEngine` (P3) will implement
 * the same capability contract behind this service.
 */
@Injectable()
export class SearchService {
  private logger = new Logger('SearchService');

  constructor(
    private readonly databaseClientFactory: DatabaseClientFactory,
    private readonly databaseService: DatabaseService,
    private readonly rbacService: RbacService,
    private readonly nativeEngine: NativeSearchEngine,
  ) {}

  public async capabilities(
    clientMetadata: ClientMetadata,
  ): Promise<SearchCapabilitiesDto> {
    const client =
      await this.databaseClientFactory.getOrCreateClient(clientMetadata);
    const detected = await this.detectEngine(client);

    if (detected.engine === 'native') {
      return this.nativeEngine.capabilities();
    }

    const isRqe = true;

    return {
      engine: detected.engine,
      version: detected.version,
      supports: {
        fullText: isRqe,
        tag: isRqe,
        numeric: isRqe,
        geo: isRqe,
        vector: isRqe,
        aggregate: isRqe,
        explain: isRqe,
        profile: isRqe,
        sort: isRqe,
      },
      limits: {
        maxResults: 500,
        maxScanKeys: 10000,
        maxIndexDocs: 100000,
        maxValueBytes: 8192,
      },
    };
  }

  public async listIndexes(
    clientMetadata: ClientMetadata,
  ): Promise<SearchIndexSummaryDto[]> {
    const client =
      await this.databaseClientFactory.getOrCreateClient(clientMetadata);

    try {
      const detected = await this.detectEngine(client);
      if (detected.engine !== 'rqe') {
        return this.nativeEngine.listIndexes(clientMetadata.databaseId);
      }

      const nodes = await getShards(client);
      const lists = await Promise.all(
        nodes.map((node) =>
          node.sendCommand(['FT._LIST'], { replyEncoding: 'utf8' }),
        ),
      );

      const names = uniq(
        ([] as string[]).concat(
          ...lists.map((reply) =>
            ((reply as unknown[]) || []).map((name) => this.normalizeKey(name)),
          ),
        ),
      );

      const summaries = await Promise.all<SearchIndexSummaryDto | null>(
        names.map(async (name): Promise<SearchIndexSummaryDto | null> => {
          try {
            const info = (await client.sendCommand(['FT.INFO', name], {
              replyEncoding: 'utf8',
            })) as unknown[];
            const dto = convertIndexInfoReply(info as any) as Record<
              string,
              any
            >;

            return {
              name,
              prefixes: (dto.index_definition?.prefixes ?? []) as string[],
              types: uniq(
                ((dto.attributes ?? []) as Array<{ type?: string }>)
                  .map((attribute) => attribute?.type)
                  .filter((type): type is string => !!type),
              ),
              docs: Number(dto.num_docs) || 0,
              records: Number(dto.num_records) || 0,
              terms: Number(dto.num_terms) || 0,
              fields: (dto.attributes ?? []).length,
              engine: 'rqe' as const,
              status: 'ready',
            };
          } catch (error) {
            this.logger.warn(
              `Could not read FT.INFO for index "${name}": ${
                (error as Error)?.message
              }`,
            );
            return null;
          }
        }),
      );

      return summaries.filter(
        (summary): summary is SearchIndexSummaryDto => summary !== null,
      );
    } catch (error) {
      this.logger.error('Failed to list search indexes', error, clientMetadata);
      throw catchRedisSearchError(error as any);
    }
  }

  public async query(
    clientMetadata: ClientMetadata,
    dto: SearchQueryDto,
    principal?: Principal,
  ): Promise<SearchResultDto | Record<string, unknown>> {
    const format = dto.format ?? 'documents';
    const offset = dto.offset ?? 0;
    const limit = dto.limit ?? 50;

    const client =
      await this.databaseClientFactory.getOrCreateClient(clientMetadata);

    try {
      const detected = await this.detectEngine(client);
      if (detected.engine !== 'rqe') {
        const nativeResult = await this.nativeEngine.query(
          clientMetadata.databaseId,
          dto,
        );
        return this.applyRbacToResult(nativeResult, clientMetadata, principal);
      }

      const startedAt = Date.now();
      const commandArgs: (string | number)[] = [
        'FT.SEARCH',
        dto.index,
        dto.query,
      ];
      if (format === 'keys') {
        commandArgs.push('NOCONTENT');
      }
      if (dto.sort?.field && format !== 'keys') {
        commandArgs.push(
          'SORTBY',
          dto.sort.field,
          (dto.sort.dir ?? 'asc').toUpperCase(),
        );
      }
      commandArgs.push('LIMIT', offset, limit, 'DIALECT', '2');

      const reply = (await client.sendCommand(commandArgs as any, {
        replyEncoding: 'utf8',
      })) as unknown[];

      const total = Number(reply?.[0]) || 0;
      const rest = reply?.slice(1) ?? [];

      if (format === 'keys') {
        let keys = rest.map((key) => this.normalizeKey(key));
        keys = await this.filterAllowedKeys(clientMetadata, principal, keys);

        return {
          cursor: offset + limit >= total ? 0 : offset + limit,
          total: keys.length,
          scanned: offset + keys.length,
          keys: await this.withTypes(client, keys),
          maxResults: null,
        };
      }

      let documents = this.parseDocuments(rest);
      const types = await this.typesFor(
        client,
        documents.map((document) => document.key),
      );
      documents = documents.map((document) => ({
        ...document,
        type: types[document.key],
      }));
      documents = await this.filterAllowedDocuments(
        clientMetadata,
        principal,
        documents,
      );

      return {
        total: documents.length,
        offset,
        limit,
        documents,
        truncated: offset + limit < total,
        executionMs: Date.now() - startedAt,
        warnings: [],
      } as SearchResultDto;
    } catch (error) {
      this.logger.error('Failed to run search query', error, clientMetadata);
      throw catchRedisSearchError(error as any, { searchLimit: limit });
    }
  }

  public async getIndex(
    clientMetadata: ClientMetadata,
    name: string,
  ): Promise<SearchIndexDetailsDto> {
    await this.assertNativeEngine(clientMetadata);
    return this.nativeEngine.getIndex(clientMetadata.databaseId, name);
  }

  public async createIndex(
    clientMetadata: ClientMetadata,
    dto: CreateSearchIndexDto,
  ): Promise<SearchIndexDetailsDto> {
    await this.assertNativeEngine(clientMetadata);
    return this.nativeEngine.createIndex(
      clientMetadata.databaseId,
      dto,
      clientMetadata,
    );
  }

  public async deleteIndex(
    clientMetadata: ClientMetadata,
    name: string,
  ): Promise<void> {
    await this.assertNativeEngine(clientMetadata);
    return this.nativeEngine.deleteIndex(clientMetadata.databaseId, name);
  }

  public async rebuild(
    clientMetadata: ClientMetadata,
    name: string,
  ): Promise<SearchIndexDetailsDto> {
    await this.assertNativeEngine(clientMetadata);
    return this.nativeEngine.rebuild(
      clientMetadata.databaseId,
      name,
      clientMetadata,
    );
  }

  public async scan(
    clientMetadata: ClientMetadata,
    dto: QuickScanDto,
    principal?: Principal,
  ): Promise<QuickScanResultDto> {
    const result = await this.nativeEngine.scan(clientMetadata, dto);
    return this.applyRbacToResult(result, clientMetadata, principal);
  }

  public async suggest(
    clientMetadata: ClientMetadata,
    dto: SuggestSearchDto,
  ): Promise<SuggestResultDto> {
    const client =
      await this.databaseClientFactory.getOrCreateClient(clientMetadata);
    const detected = await this.detectEngine(client);

    if (detected.engine !== 'native') {
      // Redis Query Engine suggestions require FT.SUGADD data that this
      // product does not populate; return an empty list rather than error.
      return { suggestions: [] };
    }

    return this.nativeEngine.suggest(clientMetadata, dto);
  }

  // --------------------------------------------------- advanced (RQE) / export

  public async aggregate(
    clientMetadata: ClientMetadata,
    dto: AggregateSearchDto,
  ): Promise<AggregateResultDto> {
    const client = await this.requireRqe(clientMetadata);
    const reply = (await client.sendCommand(
      ['FT.AGGREGATE', dto.index, dto.query, ...(dto.args ?? [])] as any,
      { replyEncoding: 'utf8' },
    )) as unknown[];

    const total = Number(reply?.[0]) || 0;
    const rows = (reply?.slice(1) ?? []).map((row) =>
      this.flattenAggregateRow(row),
    );
    return { total, rows };
  }

  public async explain(
    clientMetadata: ClientMetadata,
    dto: ExplainSearchDto,
  ): Promise<ExplainResultDto> {
    const client = await this.requireRqe(clientMetadata);
    const reply = await client.sendCommand(
      ['FT.EXPLAIN', dto.index, dto.query] as any,
      { replyEncoding: 'utf8' },
    );
    return { plan: Array.isArray(reply) ? reply.join('\n') : String(reply) };
  }

  public async profile(
    clientMetadata: ClientMetadata,
    dto: ExplainSearchDto,
  ): Promise<Record<string, unknown>> {
    const client = await this.requireRqe(clientMetadata);
    const reply = (await client.sendCommand(
      ['FT.PROFILE', dto.index, 'SEARCH', 'QUERY', dto.query] as any,
      { replyEncoding: 'utf8' },
    )) as unknown[];
    return { profile: reply };
  }

  public async export(
    clientMetadata: ClientMetadata,
    dto: ExportSearchDto,
    principal?: Principal,
  ): Promise<{ filename: string; contentType: string; content: string }> {
    const client =
      await this.databaseClientFactory.getOrCreateClient(clientMetadata);
    const detected = await this.detectEngine(client);
    const limit = Math.min(dto.limit ?? 5000, 50000);

    let documents: SearchDocumentDto[];
    if (detected.engine === 'native') {
      documents = await this.nativeEngine.exportDocuments(
        clientMetadata.databaseId,
        dto.index,
        dto.query,
        limit,
      );
      documents = await this.filterAllowedDocuments(
        clientMetadata,
        principal,
        documents,
      );
    } else {
      const reply = (await client.sendCommand(
        [
          'FT.SEARCH',
          dto.index,
          dto.query,
          'LIMIT',
          0,
          limit,
          'DIALECT',
          2,
        ] as any,
        { replyEncoding: 'utf8' },
      )) as unknown[];
      documents = this.parseDocuments(reply?.slice(1) ?? []);
      documents = await this.filterAllowedDocuments(
        clientMetadata,
        principal,
        documents,
      );
    }

    const format = dto.format ?? 'csv';
    const base = `search-${dto.index}`.replace(/[^a-z0-9._-]+/gi, '_');

    if (format === 'json') {
      return {
        filename: `${base}.json`,
        contentType: 'application/json',
        content: JSON.stringify(documents, null, 2),
      };
    }

    return {
      filename: `${base}.csv`,
      contentType: 'text/csv',
      content: this.toCsv(documents),
    };
  }

  private toCsv(documents: SearchDocumentDto[]): string {
    const escape = (value: unknown): string => {
      const text = value === null || value === undefined ? '' : String(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };

    const lines = ['key,type,ttl,field,value'];
    documents.forEach((document) => {
      if (!document.fields.length) {
        lines.push(
          [
            escape(document.key),
            escape(document.type),
            escape(document.ttl),
            '',
            '',
          ].join(','),
        );
        return;
      }
      document.fields.forEach((field) => {
        lines.push(
          [
            escape(document.key),
            escape(document.type),
            escape(document.ttl),
            escape(field.name),
            escape(field.value),
          ].join(','),
        );
      });
    });

    return lines.join('\n');
  }

  private flattenAggregateRow(row: unknown): string[] {
    if (!Array.isArray(row)) {
      return [String(row)];
    }
    // FT.AGGREGATE rows look like [field, value, field, value, ...]
    const flat: string[] = [];
    for (let i = 0; i < row.length; i += 2) {
      flat.push(String(row[i]));
      flat.push(this.stringifyFieldValue(row[i + 1]));
    }
    return flat;
  }

  private async requireRqe(
    clientMetadata: ClientMetadata,
  ): Promise<RedisClient> {
    const client =
      await this.databaseClientFactory.getOrCreateClient(clientMetadata);
    const detected = await this.detectEngine(client);
    if (detected.engine !== 'rqe') {
      throw new BadRequestException(
        'This operation requires Redis Query Engine, which is not available for this database.',
      );
    }
    return client;
  }

  private async assertNativeEngine(
    clientMetadata: ClientMetadata,
  ): Promise<void> {
    const client =
      await this.databaseClientFactory.getOrCreateClient(clientMetadata);
    const detected = await this.detectEngine(client);
    if (detected.engine !== 'native') {
      throw new BadRequestException(
        'Index management through /search is available for the built-in ' +
          'engine only. Use /redisearch for Redis Query Engine indexes.',
      );
    }
  }

  private async applyRbacToResult<T>(
    result: T,
    clientMetadata: ClientMetadata,
    principal?: Principal,
  ): Promise<T> {
    if (!result || !this.rbacService.isEnabled || !principal) {
      return result;
    }

    const target = await this.resolveTarget(clientMetadata);
    const mutable = result as any;
    const hiddenWarning = 'Some results are hidden by the access policy';

    if (Array.isArray(mutable.documents)) {
      const before = mutable.documents.length;
      mutable.documents = mutable.documents.filter((document: any) =>
        this.rbacService.can(
          principal,
          'browser',
          'view',
          target,
          document.key,
        ),
      );
      if (mutable.documents.length !== before) {
        // Do not leak the total number of hidden documents (GAP-09): report the
        // count of visible documents on this page and flag the result as
        // truncated, so a caller knows more may exist behind the policy.
        mutable.total = mutable.documents.length;
        mutable.truncated = true;
        if (
          Array.isArray(mutable.warnings) &&
          !mutable.warnings.includes(hiddenWarning)
        ) {
          mutable.warnings.push(hiddenWarning);
        }
      }
    }

    if (Array.isArray(mutable.keys)) {
      const before = mutable.keys.length;
      mutable.keys = mutable.keys.filter((key: any) =>
        this.rbacService.can(principal, 'browser', 'view', target, key.name),
      );
      if (mutable.keys.length !== before) {
        mutable.total = mutable.keys.length;
      }
    }

    return result;
  }

  // ------------------------------------------------------------------ parsing

  private parseDocuments(reply: unknown[]): SearchDocumentDto[] {
    const documents: SearchDocumentDto[] = [];

    for (let index = 0; index + 1 < reply.length; index += 2) {
      const key = this.normalizeKey(reply[index]);
      const rawFields = reply[index + 1];
      const fields: SearchDocumentDto['fields'] = [];

      if (Array.isArray(rawFields)) {
        for (let field = 0; field + 1 < rawFields.length; field += 2) {
          fields.push({
            name: String(rawFields[field]),
            type: 'text',
            value: this.stringifyFieldValue(rawFields[field + 1]),
          });
        }
      } else if (rawFields && typeof rawFields === 'object') {
        Object.entries(rawFields as Record<string, unknown>).forEach(
          ([name, value]) => {
            fields.push({
              name,
              type: 'text',
              value: this.stringifyFieldValue(value),
            });
          },
        );
      }

      documents.push({ key, fields });
    }

    return documents;
  }

  private stringifyFieldValue(value: unknown): string {
    if (value === null || value === undefined) {
      return '';
    }
    if (Buffer.isBuffer(value)) {
      return value.toString('utf8');
    }
    return typeof value === 'string' ? value : JSON.stringify(value);
  }

  private normalizeKey(value: unknown): string {
    if (Buffer.isBuffer(value)) {
      return value.toString('utf8');
    }
    return String(value);
  }

  // ------------------------------------------------------------------- typing

  private async withTypes(
    client: RedisClient,
    keys: string[],
  ): Promise<Array<{ name: string; type?: string }>> {
    const types = await this.typesFor(client, keys);
    return keys.map((name) => ({ name, type: types[name] }));
  }

  private async typesFor(
    client: RedisClient,
    keys: string[],
  ): Promise<Record<string, string>> {
    if (!keys.length) {
      return {};
    }

    try {
      const replies = (await client.sendPipeline(
        keys.map((key) => ['TYPE', key]),
        { replyEncoding: 'utf8' },
      )) as unknown[];

      return keys.reduce<Record<string, string>>((acc, key, index) => {
        const item = replies?.[index];
        acc[key] = Array.isArray(item) ? String(item[1]) : String(item);
        return acc;
      }, {});
    } catch {
      return {};
    }
  }

  // --------------------------------------------------------------------- RBAC

  private async filterAllowedKeys(
    clientMetadata: ClientMetadata,
    principal: Principal | undefined,
    keys: string[],
  ): Promise<string[]> {
    if (!this.rbacService.isEnabled || !principal) {
      return keys;
    }

    const target = await this.resolveTarget(clientMetadata);
    return keys.filter((key) =>
      this.rbacService.can(principal, 'browser', 'view', target, key),
    );
  }

  private async filterAllowedDocuments(
    clientMetadata: ClientMetadata,
    principal: Principal | undefined,
    documents: SearchDocumentDto[],
  ): Promise<SearchDocumentDto[]> {
    if (!this.rbacService.isEnabled || !principal) {
      return documents;
    }

    const target = await this.resolveTarget(clientMetadata);
    return documents.filter((document) =>
      this.rbacService.can(principal, 'browser', 'view', target, document.key),
    );
  }

  private async resolveTarget(
    clientMetadata: ClientMetadata,
  ): Promise<AccessTarget> {
    const target: AccessTarget = { databaseId: clientMetadata.databaseId };

    try {
      const database = await this.databaseService.get(
        clientMetadata.sessionMetadata,
        clientMetadata.databaseId,
      );
      if (database) {
        target.databaseName = database.name;
        target.tags = tagScopeValues(database.tags);
      }
    } catch {
      // Falling back to id-only scope is safe: the guard already evaluated
      // instance scope with the full target, and a missing database yields 404
      // from the controller chain anyway.
    }

    return target;
  }

  // ------------------------------------------------------------------ engine

  private async detectEngine(client: RedisClient): Promise<DetectedEngine> {
    try {
      const modules = (await client.sendCommand(['MODULE', 'LIST'], {
        replyEncoding: 'utf8',
      })) as unknown[];

      for (const row of modules || []) {
        const parsed = this.moduleRowToObject(row);
        const name = String(parsed?.name ?? '').toLowerCase();
        if (name === 'search' || name === 'ft') {
          return {
            engine: 'rqe',
            version: this.decodeModuleVersion(parsed?.ver ?? parsed?.version),
          };
        }
      }
    } catch {
      // MODULE LIST can be unavailable/disabled; fall through to COMMAND INFO.
    }

    try {
      const info = (await client.sendCommand(['COMMAND', 'INFO', 'FT.SEARCH'], {
        replyEncoding: 'utf8',
      })) as unknown[];

      if (Array.isArray(info) && info[0]) {
        return { engine: 'rqe' };
      }
    } catch {
      // No Query Engine.
    }

    return { engine: 'native' };
  }

  private moduleRowToObject(row: unknown): Record<string, unknown> | undefined {
    if (!Array.isArray(row)) {
      return undefined;
    }

    const result: Record<string, unknown> = {};
    for (let index = 0; index + 1 < row.length; index += 2) {
      result[String(row[index])] = row[index + 1];
    }
    return result;
  }

  private decodeModuleVersion(version: unknown): string | undefined {
    const numeric = Number(version);
    if (!Number.isFinite(numeric)) {
      return typeof version === 'string' ? version : undefined;
    }

    const major = Math.floor(numeric / 10000);
    const minor = Math.floor((numeric % 10000) / 100);
    const patch = numeric % 100;
    return `${major}.${minor}.${patch}`;
  }
}
