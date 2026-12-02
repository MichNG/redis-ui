import {
  BadRequestException,
  NotFoundException,
  RequestTimeoutException,
} from '@nestjs/common';
import { NativeSearchEngine } from 'src/modules/search/native-search.engine';

describe('NativeSearchEngine', () => {
  const repository = {
    findIndexes: jest.fn(),
    findIndex: jest.fn(),
    findIndexById: jest.fn(),
    createIndex: jest.fn(),
    saveIndex: jest.fn(),
    updateStats: jest.fn(),
    deleteIndex: jest.fn(),
    clearDocuments: jest.fn(),
    upsertDocuments: jest.fn(),
    countDocuments: jest.fn(),
    queryDocuments: jest.fn(),
    suggestTokens: jest.fn(),
  };

  const indexer = {
    build: jest.fn().mockResolvedValue(undefined),
    projectKeys: jest.fn().mockResolvedValue([]),
  };

  const databaseClientFactory = {
    getOrCreateClient: jest.fn(),
  };

  const clientMetadata = { databaseId: 'db-1' } as any;

  let engine: NativeSearchEngine;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.RI_SEARCH_REQUIRE_NOTIFICATIONS = 'false';
    engine = new NativeSearchEngine(
      repository as any,
      indexer as any,
      databaseClientFactory as any,
    );
  });

  afterAll(() => {
    delete process.env.RI_SEARCH_REQUIRE_NOTIFICATIONS;
  });

  it('reports native capabilities', () => {
    const capabilities = engine.capabilities();

    expect(capabilities.engine).toBe('native');
    expect(capabilities.supports.fullText).toBe(true);
    expect(capabilities.supports.aggregate).toBe(false);
  });

  it('returns documents with fields for a native query', async () => {
    repository.findIndex.mockResolvedValue({
      id: 'ix-1',
      name: 'idx',
      status: 'ready',
    });
    repository.queryDocuments.mockResolvedValue([
      [
        {
          keyName: 'user:1',
          keyType: 'hash',
          ttl: 10,
          fields: [{ name: 'email', type: 'text', value: 'a@example.com' }],
        },
      ],
      1,
    ]);

    const result: any = await engine.query('db-1', {
      index: 'idx',
      query: '@email:example.com',
      offset: 0,
      limit: 10,
    });

    expect(result.total).toBe(1);
    expect(result.documents[0].key).toBe('user:1');
    expect(result.documents[0].fields[0].value).toBe('a@example.com');
    expect(repository.queryDocuments).toHaveBeenCalledWith(
      'ix-1',
      expect.any(Array),
      0,
      10,
      undefined,
      [],
    );
  });

  it('scores documents by term frequency and ranks by relevance (GAP-07)', async () => {
    repository.findIndex.mockResolvedValue({ id: 'ix-1', name: 'idx' });
    repository.queryDocuments.mockResolvedValue([
      [
        {
          keyName: 'user:1',
          keyType: 'hash',
          ttl: null,
          tokens: ' quick brown fox ',
          fields: [],
        },
        {
          keyName: 'user:2',
          keyType: 'hash',
          ttl: null,
          tokens: ' quick fox ',
          fields: [],
        },
      ],
      2,
    ]);

    const result: any = await engine.query('db-1', {
      index: 'idx',
      query: 'quick brown',
      offset: 0,
      limit: 10,
    });

    expect(result.documents[0].score).toBe(2);
    expect(result.documents[1].score).toBe(1);
  });

  it('returns prefix suggestions from the repository (GAP-13)', async () => {
    repository.findIndex.mockResolvedValue({ id: 'ix-1', name: 'idx' });
    repository.suggestTokens.mockResolvedValue(['wireless', 'wired']);

    const result = await engine.suggest({ databaseId: 'db-1' } as any, {
      index: 'idx',
      prefix: 'wir',
      limit: 5,
    });

    expect(repository.suggestTokens).toHaveBeenCalledWith('ix-1', 'wir', 5);
    expect(result.suggestions).toEqual(['wireless', 'wired']);
  });

  it('passes the sort option through to the repository (GAP-01)', async () => {
    repository.findIndex.mockResolvedValue({ id: 'ix-1', name: 'idx' });
    repository.queryDocuments.mockResolvedValue([[], 0]);

    await engine.query('db-1', {
      index: 'idx',
      query: '*',
      offset: 0,
      limit: 10,
      sort: { field: 'price', dir: 'desc' },
    });

    expect(repository.queryDocuments).toHaveBeenCalledWith(
      'ix-1',
      [],
      0,
      10,
      {
        field: 'price',
        dir: 'desc',
      },
      [],
    );
  });

  it('maps an unsupported FT query to a 400 (GAP-05)', async () => {
    repository.findIndex.mockResolvedValue({ id: 'ix-1', name: 'idx' });

    await expect(
      engine.query('db-1', {
        index: 'idx',
        query: '*=>[KNN 5 @embedding $vec]',
        offset: 0,
        limit: 10,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repository.queryDocuments).not.toHaveBeenCalled();
  });

  it('pages through documents for export', async () => {
    repository.findIndex.mockResolvedValue({ id: 'ix-1', name: 'idx' });
    repository.queryDocuments
      .mockResolvedValueOnce([
        [
          { keyName: 'a', keyType: 'hash', ttl: null, fields: [] },
          { keyName: 'b', keyType: 'hash', ttl: null, fields: [] },
        ],
        3,
      ])
      .mockResolvedValueOnce([
        [{ keyName: 'c', keyType: 'hash', ttl: null, fields: [] }],
        3,
      ]);

    const documents = await engine.exportDocuments('db-1', 'idx', '*', 100);

    expect(documents.map((document) => document.key)).toEqual(['a', 'b', 'c']);
    expect(repository.queryDocuments).toHaveBeenCalledTimes(2);
  });

  it('throws 404 for an unknown index', async () => {
    repository.findIndex.mockResolvedValue(null);

    await expect(
      engine.query('db-1', {
        index: 'missing',
        query: '*',
        offset: 0,
        limit: 10,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('creates an index and kicks off the builder', async () => {
    repository.findIndex.mockResolvedValue(null);
    repository.createIndex.mockResolvedValue({
      id: 'ix-1',
      name: 'idx',
      engine: 'native',
      prefixes: ['user:'],
      keyType: 'hash',
      schema: [],
      status: 'building',
      stats: { docs: 0, records: 0, terms: 0, progress: 0 },
    });

    const result = await engine.createIndex(
      'db-1',
      { name: 'idx', prefixes: ['user:'], keyType: 'hash', schema: [] },
      clientMetadata,
    );

    expect(result.name).toBe('idx');
    expect(indexer.build).toHaveBeenCalledWith('ix-1', clientMetadata);
  });

  it('flags indexes built with an older schema version as stale (GAP-40)', async () => {
    repository.findIndexes.mockResolvedValue([
      {
        name: 'old',
        status: 'ready',
        version: 1,
        prefixes: [],
        schema: [],
        stats: { docs: 1, records: 1, terms: 1 },
      },
      {
        name: 'new',
        status: 'ready',
        version: 2,
        prefixes: [],
        schema: [],
        stats: { docs: 1, records: 1, terms: 1 },
      },
    ]);

    const result = await engine.listIndexes('db-1');

    expect(result.find((index) => index.name === 'old')?.status).toBe('stale');
    expect(result.find((index) => index.name === 'new')?.status).toBe('ready');
  });

  it('times out a slow native query with 408 (GAP-11)', async () => {
    process.env.RI_SEARCH_QUERY_TIMEOUT_MS = '10';
    repository.findIndex.mockResolvedValue({ id: 'ix-1', name: 'idx' });
    repository.queryDocuments.mockReturnValue(
      new Promise((resolve) => setTimeout(() => resolve([[], 0]), 100)),
    );

    await expect(
      engine.query('db-1', { index: 'idx', query: '*', offset: 0, limit: 10 }),
    ).rejects.toBeInstanceOf(RequestTimeoutException);

    delete process.env.RI_SEARCH_QUERY_TIMEOUT_MS;
  });
});
