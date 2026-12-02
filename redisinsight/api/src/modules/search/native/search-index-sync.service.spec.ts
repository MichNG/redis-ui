import {
  DELETE_EVENTS,
  MUTATION_EVENTS,
  SearchIndexSyncService,
  indexMatchesKey,
  parseKeyspaceChannel,
} from 'src/modules/search/native/search-index-sync.service';

describe('SearchIndexSyncService helpers', () => {
  it('extracts the key from a keyspace channel', () => {
    expect(parseKeyspaceChannel('__keyspace@0__:user:1')).toBe('user:1');
    expect(parseKeyspaceChannel('__keyspace@3__:a:b:c')).toBe('a:b:c');
  });

  it('returns null for non-keyspace channels', () => {
    expect(parseKeyspaceChannel('__keyevent@0__:set')).toBeNull();
    expect(parseKeyspaceChannel('random')).toBeNull();
  });

  it('classifies mutation vs delete events', () => {
    expect(MUTATION_EVENTS.has('hset')).toBe(true);
    expect(MUTATION_EVENTS.has('json.set')).toBe(true);
    expect(DELETE_EVENTS.has('del')).toBe(true);
    expect(DELETE_EVENTS.has('expired')).toBe(true);
    expect(MUTATION_EVENTS.has('del')).toBe(false);
  });

  it('matches keys against index prefixes', () => {
    expect(indexMatchesKey({ prefixes: [] }, 'anything')).toBe(true);
    expect(indexMatchesKey({ prefixes: ['user:'] }, 'user:1')).toBe(true);
    expect(indexMatchesKey({ prefixes: ['user:'] }, 'order:1')).toBe(false);
    expect(indexMatchesKey({ prefixes: ['a:', 'b:'] }, 'b:2')).toBe(true);
  });
});

describe('SearchIndexSyncService event flow', () => {
  const repository = {
    deleteDocument: jest.fn(),
    upsertDocuments: jest.fn(),
  } as any;
  const indexer = {
    projectKeys: jest.fn(),
  } as any;

  const handlers: Record<string, Function> = {};
  const fakeClient = {
    on: (event: string, handler: Function) => {
      handlers[event] = handler;
    },
    pSubscribe: jest.fn().mockResolvedValue(undefined),
    getCurrentDbIndex: jest.fn().mockResolvedValue(0),
    disconnect: jest.fn(),
    pUnsubscribe: jest.fn(),
  };
  const factory = {
    getOrCreateClient: jest.fn().mockResolvedValue(fakeClient),
  } as any;

  const index = {
    id: 'ix-1',
    databaseId: 'db-1',
    prefixes: ['user:'],
    keyType: 'hash',
  } as any;

  let service: SearchIndexSyncService;

  beforeAll(() => {
    jest.useFakeTimers();
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    Object.keys(handlers).forEach((key) => delete handlers[key]);
    service = new SearchIndexSyncService(repository, factory, indexer);
    service.watch('db-1', index);
  });

  const enableSync = async () => {
    const previous = process.env.NODE_ENV;
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete (process.env as any).NODE_ENV;
    try {
      await service.ensureWatching('db-1');
    } finally {
      process.env.NODE_ENV = previous;
    }
  };

  it('re-projects a mutated key into the matching index', async () => {
    await enableSync();
    indexer.projectKeys.mockResolvedValue([{ keyName: 'user:1' }]);

    handlers.pmessage('__keyspace@0__:*', '__keyspace@0__:user:1', 'hset');
    jest.advanceTimersByTime(200);
    await Promise.resolve();
    await Promise.resolve();

    expect(repository.upsertDocuments).toHaveBeenCalledWith('ix-1', [
      { keyName: 'user:1' },
    ]);
  });

  it('deletes the document on a delete event', async () => {
    await enableSync();

    handlers.pmessage('__keyspace@0__:*', '__keyspace@0__:user:1', 'del');
    jest.advanceTimersByTime(200);
    await Promise.resolve();

    expect(repository.deleteDocument).toHaveBeenCalledWith('ix-1', 'user:1');
    expect(repository.upsertDocuments).not.toHaveBeenCalled();
  });

  it('ignores keys outside the index prefixes', async () => {
    await enableSync();

    handlers.pmessage('__keyspace@0__:*', '__keyspace@0__:order:1', 'hset');
    jest.advanceTimersByTime(200);
    await Promise.resolve();

    expect(repository.upsertDocuments).not.toHaveBeenCalled();
  });

  it('ignores unrelated events', async () => {
    await enableSync();

    handlers.pmessage('__keyspace@0__:*', '__keyspace@0__:user:1', 'ping');
    jest.advanceTimersByTime(200);
    await Promise.resolve();

    expect(repository.upsertDocuments).not.toHaveBeenCalled();
  });
});
