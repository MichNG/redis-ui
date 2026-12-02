import { SearchIndexerService } from 'src/modules/search/native/search-indexer.service';

describe('SearchIndexerService.projectKeys', () => {
  const repository = {} as any;
  const databaseClientFactory = {} as any;

  const node = {
    sendPipeline: jest.fn(),
    sendCommand: jest.fn(),
  };

  let service: SearchIndexerService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SearchIndexerService(databaseClientFactory, repository);
  });

  it('reads types, ttls and values in three pipelines and projects documents', async () => {
    node.sendPipeline
      .mockResolvedValueOnce([
        [null, 'hash'],
        [null, 'string'],
      ])
      .mockResolvedValueOnce([
        [null, 12],
        [null, -1],
      ])
      .mockResolvedValueOnce([
        [null, ['email', 'a@example.com']],
        [null, 'hello world'],
      ]);

    const documents = await service.projectKeys(
      node as any,
      ['user:1', 'greeting'],
      'any',
    );

    expect(documents).toHaveLength(2);
    expect(documents[0].keyName).toBe('user:1');
    expect(documents[0].ttl).toBe(12);
    expect(documents[0].fields[0]).toEqual({
      name: 'email',
      type: 'text',
      value: 'a@example.com',
    });
    expect(documents[1].fields[0].value).toBe('hello world');
    expect(node.sendPipeline).toHaveBeenCalledTimes(3);
  });

  it('skips keys the TYPE pipeline reports as missing', async () => {
    node.sendPipeline
      .mockResolvedValueOnce([
        [null, 'none'],
        [null, 'hash'],
      ])
      .mockResolvedValueOnce([
        [null, -2],
        [null, 5],
      ])
      .mockResolvedValueOnce([[null, ['f', 'v']]]);

    const documents = await service.projectKeys(
      node as any,
      ['gone', 'h:1'],
      'any',
    );

    expect(documents).toHaveLength(1);
    expect(documents[0].keyName).toBe('h:1');
  });
  it('retries a transient pipeline failure during projection (GAP-42)', async () => {
    node.sendPipeline
      .mockRejectedValueOnce(new Error('socket closed'))
      .mockResolvedValueOnce([[null, 'hash']])
      .mockResolvedValueOnce([[null, 5]])
      .mockResolvedValueOnce([[null, ['f', 'v']]]);

    const documents = await service.projectKeys(node as any, ['h:1'], 'any');

    expect(documents).toHaveLength(1);
    expect(documents[0].keyName).toBe('h:1');
    expect(node.sendPipeline).toHaveBeenCalledTimes(4);
  });
});
