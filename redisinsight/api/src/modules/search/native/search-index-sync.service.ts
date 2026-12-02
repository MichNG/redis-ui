import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ClientContext, ClientMetadata } from 'src/common/models';
import { DatabaseClientFactory } from 'src/modules/database/providers/database.client.factory';
import { NativeSearchRepository } from 'src/modules/search/repositories/native-search.repository';
import { SearchIndexerService } from 'src/modules/search/native/search-indexer.service';
import { SearchIndexEntity } from 'src/modules/search/entities/search-index.entity';

/** Events after which a key's document must be (re)projected. */
export const MUTATION_EVENTS = new Set([
  'set',
  'setrange',
  'append',
  'incrby',
  'decrby',
  'incrbyfloat',
  'getset',
  'mset',
  'hset',
  'hmset',
  'hdel',
  'hincrby',
  'hincrbyfloat',
  'lpush',
  'rpush',
  'lpop',
  'rpop',
  'lset',
  'linsert',
  'lrem',
  'ltrim',
  'sadd',
  'srem',
  'spop',
  'smove',
  'zadd',
  'zincrby',
  'zrem',
  'zremrangebyscore',
  'zremrangebyrank',
  'json.set',
  'json.arrappend',
  'json.arrinsert',
  'json.arrtrim',
  'json.numincrby',
  'json.strappend',
  'xadd',
  'xdel',
  'xtrim',
  'expire',
  'persist',
]);

/** Events after which the key no longer exists and its document must go. */
export const DELETE_EVENTS = new Set([
  'del',
  'unlink',
  'expired',
  'evicted',
  'rename_from',
]);

const KEYSPACE_PREFIX = '__keyspace@';

/** Extracts the key name from `__keyspace@<db>__:<key>`. */
export const parseKeyspaceChannel = (channel: string): string | null => {
  if (!channel?.startsWith(KEYSPACE_PREFIX)) {
    return null;
  }
  const separator = channel.indexOf(':', KEYSPACE_PREFIX.length);
  if (separator === -1) {
    return null;
  }
  return channel.slice(separator + 1);
};

/** True when `key` belongs to the index (prefix match; empty prefixes = all). */
export const indexMatchesKey = (
  index: Pick<SearchIndexEntity, 'prefixes'>,
  key: string,
): boolean => {
  const prefixes = index.prefixes ?? [];
  if (!prefixes.length) {
    return true;
  }
  return prefixes.some((prefix) => key.startsWith(prefix));
};

/**
 * Keeps native search indexes in sync with the keyspace via keyspace
 * notifications (`__keyspace@<db>__:*`).
 *
 * Design notes:
 *  - Inert until a native index exists, so it is safe to enable by default.
 *  - Subscribes with a **dedicated** client (distinct `uniqueId`) so the shared
 *    client pool never enters subscriber mode.
 *  - Per-key debounce coalesces bursts (e.g. a pipeline of HSETs).
 *  - Every failure is caught and logged; the index degrades to "rebuild on
 *    demand" rather than taking the API down.
 *  - Disable with `RI_SEARCH_INCREMENTAL=false`; also skipped under NODE_ENV=test.
 */
@Injectable()
export class SearchIndexSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('SearchIndexSyncService');

  private readonly subscribers = new Map<string, any>();

  private readonly debounce = new Map<string, NodeJS.Timeout>();

  private readonly indexesByDb = new Map<string, SearchIndexEntity[]>();

  private started = false;

  constructor(
    private readonly repository: NativeSearchRepository,
    private readonly databaseClientFactory: DatabaseClientFactory,
    private readonly indexer: SearchIndexerService,
  ) {}

  public async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') {
      return;
    }
    if (process.env.RI_SEARCH_INCREMENTAL === 'false') {
      this.logger.log(
        'Incremental search sync disabled (RI_SEARCH_INCREMENTAL=false)',
      );
      return;
    }

    // Defer so app bootstrap finishes and connections are ready.
    setTimeout(() => {
      void this.bootstrap().catch((error) =>
        this.logger.warn(
          `Search sync bootstrap skipped: ${(error as Error)?.message}`,
        ),
      );
    }, 5000);
  }

  public async onModuleDestroy(): Promise<void> {
    this.debounce.forEach((timer) => clearTimeout(timer));
    this.debounce.clear();
    await Promise.all(
      Array.from(this.subscribers.entries()).map(
        async ([databaseId, client]) => {
          try {
            await client.pUnsubscribe(`${KEYSPACE_PREFIX}*:*`);
            await client.disconnect();
          } catch (error) {
            this.logger.debug(
              `Failed to stop subscriber for ${databaseId}: ${
                (error as Error)?.message
              }`,
            );
          }
        },
      ),
    );
    this.subscribers.clear();
  }

  private async bootstrap(): Promise<void> {
    const indexes = await this.repository.findAllIndexes();
    const byDb = new Map<string, SearchIndexEntity[]>();
    indexes.forEach((index) => {
      const list = byDb.get(index.databaseId) ?? [];
      list.push(index);
      byDb.set(index.databaseId, list);
    });

    for (const [databaseId, list] of byDb.entries()) {
      this.indexesByDb.set(databaseId, list);
      await this.ensureWatching(databaseId);
    }
    this.started = true;
  }

  /** Idempotently subscribe to a database's keyspace notification channel. */
  public async ensureWatching(databaseId: string): Promise<void> {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.RI_SEARCH_INCREMENTAL === 'false'
    ) {
      return;
    }
    if (this.subscribers.has(databaseId)) {
      return;
    }

    try {
      const client = await this.databaseClientFactory.getOrCreateClient(
        this.clientMetadata(databaseId, 'search-sync-subscriber'),
      );

      client.on(
        'pmessage',
        (_pattern: string, channel: string, event: string) => {
          this.onKeyspaceEvent(databaseId, channel, event);
        },
      );

      // `__keyspace@<db>__:*` — one logical DB per channel prefix.
      const db = await this.safeDbIndex(client);
      await client.pSubscribe(`${KEYSPACE_PREFIX}${db}__:*`);
      this.subscribers.set(databaseId, client);
      this.logger.log(
        `Search sync watching keyspace for database ${databaseId} (db ${db})`,
      );
    } catch (error) {
      this.logger.warn(
        `Search sync could not subscribe for database ${databaseId}: ${
          (error as Error)?.message
        }`,
      );
    }
  }

  /** Called by NativeSearchEngine after creating/rebuilding an index. */
  public watch(databaseId: string, index?: SearchIndexEntity): void {
    if (index) {
      const list = this.indexesByDb.get(databaseId) ?? [];
      if (!list.some((item) => item.id === index.id)) {
        list.push(index);
        this.indexesByDb.set(databaseId, list);
      }
    }
    void this.ensureWatching(databaseId);
  }

  public forget(indexId: string): void {
    this.indexesByDb.forEach((list, databaseId) => {
      const next = list.filter((index) => index.id !== indexId);
      if (next.length) {
        this.indexesByDb.set(databaseId, next);
      } else {
        this.indexesByDb.delete(databaseId);
      }
    });
  }

  private onKeyspaceEvent(
    databaseId: string,
    channel: string,
    event: string,
  ): void {
    const key = parseKeyspaceChannel(channel);
    if (!key) {
      return;
    }
    const normalized = (event || '').toLowerCase();
    const isDelete = DELETE_EVENTS.has(normalized);
    if (!isDelete && !MUTATION_EVENTS.has(normalized)) {
      return;
    }

    const indexes = (this.indexesByDb.get(databaseId) ?? []).filter((index) =>
      indexMatchesKey(index, key),
    );
    if (!indexes.length) {
      return;
    }

    const debounceKey = `${databaseId}:${key}`;
    const existing = this.debounce.get(debounceKey);
    if (existing) {
      clearTimeout(existing);
    }

    const timer = setTimeout(() => {
      this.debounce.delete(debounceKey);
      void this.applyKey(databaseId, key, indexes, isDelete);
    }, 150);
    // Do not keep the event loop alive solely for a pending sync.
    timer.unref?.();
    this.debounce.set(debounceKey, timer);
  }

  private async applyKey(
    databaseId: string,
    key: string,
    indexes: SearchIndexEntity[],
    isDelete: boolean,
  ): Promise<void> {
    try {
      if (isDelete) {
        await Promise.all(
          indexes.map((index) => this.repository.deleteDocument(index.id, key)),
        );
        return;
      }

      const client = await this.databaseClientFactory.getOrCreateClient(
        this.clientMetadata(databaseId, 'search-sync-worker'),
      );
      const nodes = [client];

      for (const index of indexes) {
        const documents = await this.indexer.projectKeys(
          nodes[0],
          [key],
          index.keyType,
        );
        if (documents.length) {
          await this.repository.upsertDocuments(index.id, documents);
        } else {
          await this.repository.deleteDocument(index.id, key);
        }
      }
    } catch (error) {
      this.logger.debug(
        `Search sync failed for key ${key}: ${(error as Error)?.message}`,
      );
    }
  }

  private async safeDbIndex(client: any): Promise<number> {
    try {
      return await client.getCurrentDbIndex();
    } catch {
      return 0;
    }
  }

  private clientMetadata(databaseId: string, uniqueId: string): ClientMetadata {
    const metadata = new ClientMetadata();
    metadata.databaseId = databaseId;
    metadata.context = ClientContext.Common;
    metadata.uniqueId = uniqueId;
    metadata.sessionMetadata = {
      userId: 'search-sync',
      accountId: 'search-sync',
      sessionId: 'search-sync',
    } as any;
    return metadata;
  }
}
