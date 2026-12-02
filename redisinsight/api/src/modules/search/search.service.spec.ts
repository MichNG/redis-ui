import { SearchService } from 'src/modules/search/search.service';

describe('SearchService (P1/P2)', () => {
  const client = {
    sendCommand: jest.fn(),
    sendPipeline: jest.fn(),
  };

  const databaseClientFactory = {
    getOrCreateClient: jest.fn(),
  };

  const databaseService = {
    get: jest.fn(),
  };

  const rbacService = {
    isEnabled: false,
    can: jest.fn(),
  };

  const nativeEngine = {
    capabilities: jest.fn().mockReturnValue({
      engine: 'native',
      supports: { fullText: true },
      limits: { maxResults: 500 },
    }),
    listIndexes: jest.fn().mockResolvedValue([]),
    query: jest.fn(),
    getIndex: jest.fn(),
    createIndex: jest.fn(),
    deleteIndex: jest.fn(),
    rebuild: jest.fn(),
    scan: jest.fn(),
    exportDocuments: jest.fn(),
  };

  const clientMetadata = {
    databaseId: 'db-1',
    sessionMetadata: { userId: 'u1', accountId: 'a1', sessionId: 's1' },
    context: 'Browser',
  } as any;

  let service: SearchService;

  beforeEach(() => {
    jest.clearAllMocks();
    databaseClientFactory.getOrCreateClient.mockResolvedValue(client);
    databaseService.get.mockResolvedValue({ name: 'db-1', tags: [] });
    rbacService.isEnabled = false;
    rbacService.can.mockReturnValue(true);
    service = new SearchService(
      databaseClientFactory as any,
      databaseService as any,
      rbacService as any,
      nativeEngine as any,
    );
  });

  const mockEngine = (rows: unknown[], commandInfo: unknown = [null]) => {
    client.sendCommand.mockImplementation((args: string[]) => {
      if (args[0] === 'MODULE') return Promise.resolve(rows);
      if (args[0] === 'COMMAND') return Promise.resolve(commandInfo);
      return Promise.resolve([0]);
    });
  };

  describe('capabilities', () => {
    it('reports native when neither MODULE LIST nor COMMAND INFO find the engine', async () => {
      mockEngine([], [null]);

      const result = await service.capabilities(clientMetadata);

      expect(result.engine).toBe('native');
      expect(nativeEngine.capabilities).toHaveBeenCalled();
    });

    it('reports rqe and decodes the module version', async () => {
      mockEngine([['name', 'search', 'ver', 20800]]);

      const result = await service.capabilities(clientMetadata);

      expect(result.engine).toBe('rqe');
      expect(result.version).toBe('2.8.0');
      expect(result.supports.explain).toBe(true);
    });
  });

  describe('export / advanced', () => {
    it('exports native documents as CSV', async () => {
      mockEngine([], [null]);
      nativeEngine.exportDocuments.mockResolvedValue([
        {
          key: 'user:1',
          type: 'hash',
          ttl: 10,
          fields: [{ name: 'email', type: 'text', value: 'a@example.com' }],
        },
      ]);

      const result = await service.export(clientMetadata, {
        index: 'idx:users',
        query: '@email:example.com',
        format: 'csv',
        limit: 100,
      });

      expect(result.filename).toBe('search-idx_users.csv');
      expect(result.contentType).toBe('text/csv');
      expect(result.content).toContain('key,type,ttl,field,value');
      expect(result.content).toContain('user:1,hash,10,email,a@example.com');
    });

    it('exports as JSON when requested', async () => {
      mockEngine([], [null]);
      nativeEngine.exportDocuments.mockResolvedValue([
        { key: 'user:1', type: 'hash', ttl: null, fields: [] },
      ]);

      const result = await service.export(clientMetadata, {
        index: 'idx',
        query: '*',
        format: 'json',
        limit: 10,
      });

      expect(result.contentType).toBe('application/json');
      expect(JSON.parse(result.content)).toHaveLength(1);
    });

    it('rejects aggregate on the native engine with a clear 400', async () => {
      mockEngine([], [null]);

      await expect(
        service.aggregate(clientMetadata, {
          index: 'idx',
          query: '*',
          args: [],
        }),
      ).rejects.toMatchObject({
        message: expect.stringContaining('requires Redis Query Engine'),
      });
    });
  });

  describe('query', () => {
    beforeEach(() => {
      mockEngine([['name', 'search', 'ver', 20800]]);
    });

    it('returns documents with field values and per-key types', async () => {
      client.sendCommand.mockImplementation((args: string[]) => {
        if (args[0] === 'MODULE') {
          return Promise.resolve([['name', 'search', 'ver', 20800]]);
        }
        if (args[0] === 'FT.SEARCH') {
          return Promise.resolve([
            2,
            'user:1',
            ['email', 'a@example.com', 'name', 'Alice'],
            'user:2',
            ['email', 'b@example.com'],
          ]);
        }
        return Promise.resolve([0]);
      });
      client.sendPipeline.mockResolvedValue([
        ['type', 'hash'],
        ['type', 'hash'],
      ]);

      const result: any = await service.query(clientMetadata, {
        index: 'idx:users',
        query: '@email:example.com',
        format: 'documents',
        offset: 0,
        limit: 10,
      });

      expect(result.total).toBe(2);
      expect(result.documents[0]).toEqual(
        expect.objectContaining({
          key: 'user:1',
          type: 'hash',
          fields: [
            { name: 'email', type: 'text', value: 'a@example.com' },
            { name: 'name', type: 'text', value: 'Alice' },
          ],
        }),
      );
      expect(result.truncated).toBe(false);
    });

    it('drops documents the principal may not view (value scope)', async () => {
      rbacService.isEnabled = true;
      rbacService.can.mockImplementation(
        (_principal, _resource, _action, _target, value) =>
          value !== 'secret:1',
      );
      client.sendCommand.mockImplementation((args: string[]) => {
        if (args[0] === 'MODULE') {
          return Promise.resolve([['name', 'search', 'ver', 20800]]);
        }
        if (args[0] === 'FT.SEARCH') {
          return Promise.resolve([
            2,
            'secret:1',
            ['v', 'x'],
            'public:1',
            ['v', 'y'],
          ]);
        }
        return Promise.resolve([0]);
      });
      client.sendPipeline.mockResolvedValue([
        ['type', 'hash'],
        ['type', 'hash'],
      ]);

      const result: any = await service.query(
        clientMetadata,
        {
          index: 'idx',
          query: '*',
          format: 'documents',
          offset: 0,
          limit: 10,
        },
        { claims: {} } as any,
      );

      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].key).toBe('public:1');
    });

    it('adds SORTBY to the RQE FT.SEARCH command when a sort is requested (GAP-01)', async () => {
      const calls: any[] = [];
      client.sendCommand.mockImplementation((args: string[]) => {
        calls.push(args);
        if (args[0] === 'MODULE') {
          return Promise.resolve([['name', 'search', 'ver', 20800]]);
        }
        if (args[0] === 'FT.SEARCH') {
          return Promise.resolve([0]);
        }
        return Promise.resolve([0]);
      });

      await service.query(clientMetadata, {
        index: 'idx',
        query: '*',
        offset: 0,
        limit: 10,
        sort: { field: 'price', dir: 'desc' },
      });

      const ft = calls.find((args) => args[0] === 'FT.SEARCH');
      expect(ft).toEqual(expect.arrayContaining(['SORTBY', 'price', 'DESC']));
    });
  });

  describe('native RBAC total (GAP-09)', () => {
    beforeEach(() => {
      mockEngine([], [null]);
      rbacService.isEnabled = true;
      rbacService.can.mockImplementation(
        (_principal, _resource, _action, _target, value) =>
          value !== 'secret:1',
      );
      nativeEngine.query.mockResolvedValue({
        total: 5,
        offset: 0,
        limit: 10,
        documents: [
          { key: 'secret:1', type: 'hash', fields: [] },
          { key: 'public:1', type: 'hash', fields: [] },
        ],
        truncated: false,
        executionMs: 1,
        warnings: [],
      });
    });

    it('recomputes total and marks truncated after the post-filter', async () => {
      const result: any = await service.query(
        clientMetadata,
        { index: 'idx', query: '*', offset: 0, limit: 10 },
        { claims: {} } as any,
      );

      expect(result.documents).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.truncated).toBe(true);
      expect(result.warnings).toEqual(
        expect.arrayContaining([expect.stringContaining('hidden')]),
      );
    });
  });
});
