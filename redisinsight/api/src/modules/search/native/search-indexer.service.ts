import { Injectable, Logger } from '@nestjs/common';
import { ClientMetadata } from 'src/common/models';
import { DatabaseClientFactory } from 'src/modules/database/providers/database.client.factory';
import { RedisClient } from 'src/modules/redis/client';
import { getShards } from 'src/modules/browser/utils';
import { NativeSearchRepository } from 'src/modules/search/repositories/native-search.repository';
import { SearchIndexEntity } from 'src/modules/search/entities/search-index.entity';
import {
  CURRENT_SEARCH_SCHEMA_VERSION,
  ProjectedDocument,
  SearchIndexStats,
} from 'src/modules/search/models/native-search.models';
import {
  DEFAULT_PROJECTION_CAPS,
  ProjectionCaps,
  projectReply,
} from 'src/modules/search/native/projection';

const intEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const SCAN_BATCH = 500;
const PROGRESS_EVERY = 500;
const MAX_TERMS = 100_000;

type StopReason = 'none' | 'docs' | 'bytes' | 'timeout';

interface ScanOptions {
  maxDocs: number;
  maxBytes: number;
  startedAt: number;
  buildTimeoutMs: number;
  stats: SearchIndexStats;
  terms: Set<string>;
}

/**
 * Builds the native search index by scanning the keyspace and projecting each
 * value into `search_document`.
 *
 * One build per index at a time (in-process map). The build is additive and
 * idempotent: documents are upserted by `(indexId, keyName)`, so a retry/rebuild
 * after an interruption is safe. Scan/pipeline operations are retried to ride
 * out a Sentinel failover or a transient socket error (GAP-42).
 */
@Injectable()
export class SearchIndexerService {
  private readonly logger = new Logger('SearchIndexerService');

  private readonly running = new Map<string, Promise<void>>();

  private readonly caps: ProjectionCaps = {
    ...DEFAULT_PROJECTION_CAPS,
    maxValueBytes: intEnv(
      'RI_SEARCH_MAX_VALUE_BYTES',
      DEFAULT_PROJECTION_CAPS.maxValueBytes,
    ),
  };

  constructor(
    private readonly databaseClientFactory: DatabaseClientFactory,
    private readonly repository: NativeSearchRepository,
  ) {}

  public build(indexId: string, clientMetadata: ClientMetadata): Promise<void> {
    const existing = this.running.get(indexId);
    if (existing) {
      return existing;
    }

    const task = this.run(indexId, clientMetadata).finally(() => {
      this.running.delete(indexId);
    });
    this.running.set(indexId, task);
    return task;
  }

  public isBuilding(indexId: string): boolean {
    return this.running.has(indexId);
  }

  private async run(
    indexId: string,
    clientMetadata: ClientMetadata,
  ): Promise<void> {
    const index = await this.repository.findIndexById(indexId);
    if (!index) {
      return;
    }

    const maxDocs = intEnv('RI_SEARCH_MAX_INDEX_DOCS', 100_000);
    const maxBytes = intEnv('RI_SEARCH_MAX_INDEX_BYTES', 268_435_456);
    const buildTimeoutMs = intEnv('RI_SEARCH_BUILD_TIMEOUT_MS', 900_000);
    const startedAt = Date.now();

    const stats: SearchIndexStats = {
      docs: 0,
      records: 0,
      terms: 0,
      progress: 0,
      bytes: 0,
    };

    await this.repository.updateStats(indexId, 'building', stats);

    try {
      const client =
        await this.databaseClientFactory.getOrCreateClient(clientMetadata);
      const nodes = await getShards(client);
      const patterns = index.prefixes?.length
        ? index.prefixes.map((prefix) => `${prefix}*`)
        : ['*'];

      const terms = new Set<string>();
      const options: ScanOptions = {
        maxDocs,
        maxBytes,
        startedAt,
        buildTimeoutMs,
        stats,
        terms,
      };

      let stopReason: StopReason = 'none';
      scan: for (const node of nodes) {
        for (const pattern of patterns) {
          const reason = await this.scanNode(node, index, pattern, options);
          if (reason !== 'none') {
            stopReason = reason;
            break scan;
          }
        }
      }

      stats.terms = terms.size;
      stats.progress = 100;

      if (stopReason === 'bytes') {
        const message = `Index size exceeded RI_SEARCH_MAX_INDEX_BYTES (${maxBytes} bytes); narrow prefixes or key type`;
        await this.repository.updateStats(indexId, 'error', stats, message);
        this.logger.warn(
          `Native search index "${index.name}" build stopped: ${message}`,
        );
        return;
      }

      if (stopReason === 'timeout') {
        const message = `Build exceeded RI_SEARCH_BUILD_TIMEOUT_MS (${buildTimeoutMs} ms); index is partial — rebuild or narrow prefixes`;
        await this.repository.updateStats(indexId, 'error', stats, message);
        this.logger.warn(
          `Native search index "${index.name}" build stopped: ${message}`,
        );
        return;
      }

      // Ready: docs cap is a soft stop (the index is still consistent).
      index.status = 'ready';
      index.stats = stats;
      index.version = CURRENT_SEARCH_SCHEMA_VERSION;
      index.lastError = undefined;
      await this.repository.saveIndex(index);

      this.logger.log(
        `Native search index "${index.name}" built: ${stats.docs} docs, ` +
          `${stats.records} records, ${stats.terms} terms, ${stats.bytes} bytes${
            stopReason === 'docs'
              ? ` (stopped at RI_SEARCH_MAX_INDEX_DOCS=${maxDocs})`
              : ''
          }`,
      );
    } catch (error) {
      this.logger.error(
        `Native search index "${index.name}" build failed: ${
          (error as Error)?.message
        }`,
        error,
      );
      await this.repository.updateStats(
        indexId,
        'error',
        stats,
        (error as Error)?.message,
      );
    }
  }

  private async scanNode(
    node: RedisClient,
    index: SearchIndexEntity,
    pattern: string,
    options: ScanOptions,
  ): Promise<StopReason> {
    let cursor = '0';

    do {
      if (Date.now() - options.startedAt > options.buildTimeoutMs) {
        return 'timeout';
      }

      const scanCursor = cursor;
      const [nextCursor, keys] = (await this.withRetry(
        () =>
          node.sendCommand(
            ['SCAN', scanCursor, 'MATCH', pattern, 'COUNT', SCAN_BATCH],
            { replyEncoding: 'utf8' },
          ) as Promise<[string, string[]]>,
        this.retries(),
      )) as [string, string[]];

      cursor = String(nextCursor);
      const batch = (keys ?? []).slice(
        0,
        Math.max(0, options.maxDocs - options.stats.docs),
      );

      if (batch.length) {
        const documents = await this.readBatch(node, batch, index, options);
        const bytes = documents.reduce(
          (sum, document) => sum + Buffer.byteLength(JSON.stringify(document)),
          0,
        );

        await this.repository.upsertDocuments(index.id, documents);

        options.stats.docs += documents.length;
        options.stats.bytes = (options.stats.bytes ?? 0) + bytes;

        if (
          options.stats.docs % PROGRESS_EVERY < documents.length ||
          options.stats.progress === 0
        ) {
          options.stats.progress = Math.min(
            99,
            Math.floor((options.stats.docs / options.maxDocs) * 100),
          );
          await this.repository.updateStats(index.id, 'building', {
            ...options.stats,
          });
        }

        if ((options.stats.bytes ?? 0) > options.maxBytes) {
          return 'bytes';
        }
      }

      if (options.stats.docs >= options.maxDocs) {
        return 'docs';
      }
    } while (cursor !== '0');

    return 'none';
  }

  private readBatch(
    node: RedisClient,
    keys: string[],
    index: SearchIndexEntity,
    options: ScanOptions,
  ): Promise<ProjectedDocument[]> {
    return this.projectKeys(
      node,
      keys,
      index.keyType,
      options.stats,
      options.terms,
    );
  }

  public async projectKeys(
    node: RedisClient,
    keys: string[],
    keyType = 'any',
    stats?: SearchIndexStats,
    terms?: Set<string>,
  ): Promise<ProjectedDocument[]> {
    const retries = this.retries();

    const typeReplies = (await this.withRetry(
      () =>
        node.sendPipeline(
          keys.map((key) => ['TYPE', key]),
          {
            replyEncoding: 'utf8',
          },
        ) as Promise<unknown[]>,
      retries,
    )) as unknown[];

    const ttlReplies = (await this.withRetry(
      () =>
        node.sendPipeline(
          keys.map((key) => ['TTL', key]),
          {
            replyEncoding: 'utf8',
          },
        ) as Promise<unknown[]>,
      retries,
    )) as unknown[];

    interface IndexEntry {
      key: string;
      type: string;
      ttl: number;
    }

    const entries: IndexEntry[] = keys
      .map((key, position) => ({
        key,
        type: this.pipelineValue(typeReplies?.[position]),
        ttl: Number(this.pipelineValue(ttlReplies?.[position]) ?? -1),
      }))
      .filter(
        (entry): entry is IndexEntry =>
          !!entry.type &&
          entry.type !== 'none' &&
          (!keyType || keyType === 'any' || keyType === entry.type),
      );

    const documents: ProjectedDocument[] = [];

    const candidates: Array<{ entry: IndexEntry; command: string[] }> = [];
    entries.forEach((entry) => {
      const command = this.valueCommand(entry.type, entry.key);
      if (command) {
        candidates.push({ entry, command });
      }
    });

    if (!candidates.length) {
      return documents;
    }

    const replies = (await this.withRetry(
      () =>
        node.sendPipeline(
          candidates.map((candidate) => candidate.command) as any,
          { replyEncoding: 'utf8' },
        ) as Promise<unknown[]>,
      retries,
    )) as unknown[];

    candidates.forEach((candidate, position) => {
      const reply = this.pipelineRaw(replies?.[position]);
      if (reply === undefined) {
        return;
      }

      const { entry } = candidate;
      try {
        const document = projectReply(
          entry.key,
          entry.type,
          reply,
          entry.ttl >= 0 ? entry.ttl : null,
          this.caps,
        );

        documents.push(document);
        if (stats) {
          stats.records += document.fields.length;
        }
        if (terms && terms.size < MAX_TERMS) {
          document.text
            .split(/\s+/)
            .filter(Boolean)
            .forEach((term) => {
              if (terms.size < MAX_TERMS) {
                terms.add(term);
              }
            });
        }
      } catch (error) {
        this.logger.warn(
          `Could not project key "${entry.key}" (${entry.type}): ${
            (error as Error)?.message
          }`,
        );
      }
    });

    return documents;
  }

  private retries(): number {
    const value = Number(process.env.RI_SEARCH_SCAN_RETRIES);
    return Number.isFinite(value) && value >= 0 ? value : 2;
  }

  /** Retries a Redis operation a few times to survive transient failovers. */
  private async withRetry<T>(
    fn: () => Promise<T>,
    retries: number,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        if (attempt < retries) {
          await new Promise((resolve) =>
            setTimeout(resolve, 150 * (attempt + 1)),
          );
        }
      }
    }
    throw lastError as Error;
  }

  private pipelineRaw(reply: unknown): unknown {
    if (
      Array.isArray(reply) &&
      reply.length === 2 &&
      (reply[0] === null || reply[0] instanceof Error)
    ) {
      return reply[1];
    }
    return reply;
  }

  private pipelineValue(reply: unknown): string | undefined {
    const raw = this.pipelineRaw(reply);
    return raw === undefined || raw === null ? undefined : String(raw);
  }

  private valueCommand(type: string, key: string): string[] | undefined {
    switch (type) {
      case 'string':
        return ['GET', key];
      case 'hash':
        return ['HGETALL', key];
      case 'json':
        return ['JSON.GET', key];
      case 'set':
        return ['SMEMBERS', key];
      case 'zset':
        return ['ZRANGE', key, '0', '-1', 'WITHSCORES'];
      case 'list':
        return ['LRANGE', key, '0', '127'];
      case 'stream':
        return ['XRANGE', key, '-', '+', 'COUNT', '32'];
      default:
        return undefined;
    }
  }
}
