import { projectReply } from 'src/modules/search/native/projection';

describe('projectReply (NativeEngine)', () => {
  it('projects a hash into fields, lowercased text and numerics', () => {
    const document = projectReply(
      'user:1',
      'hash',
      ['email', 'Alice@Example.com', 'age', '42'],
      120,
    );

    expect(document.keyName).toBe('user:1');
    expect(document.keyType).toBe('hash');
    expect(document.ttl).toBe(120);
    expect(document.fields).toEqual([
      { name: 'email', type: 'text', value: 'Alice@Example.com' },
      { name: 'age', type: 'text', value: '42' },
    ]);
    expect(document.text).toBe('alice@example.com 42');
    expect(document.numerics).toEqual({ age: 42 });
    expect(document.hash).toHaveLength(64);
  });

  it('flattens JSON leaves by path', () => {
    const document = projectReply(
      'doc:1',
      'json',
      JSON.stringify({ title: 'Hello', nested: { price: 1999 } }),
    );

    expect(document.fields.map((field) => field.name)).toEqual([
      'title',
      'nested.price',
    ]);
    expect(document.numerics['nested.price']).toBe(1999);
  });

  it('truncates oversized values and flags them', () => {
    const document = projectReply('big', 'string', 'x'.repeat(100), null, {
      maxValueBytes: 10,
      maxFields: 256,
      maxLeaves: 512,
      maxDepth: 8,
    });

    expect(document.fields[0].value).toHaveLength(10);
    expect(document.fields[0].truncated).toBe(true);
  });

  it('caps the number of hash fields', () => {
    const flat: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      flat.push(`f${index}`, `v${index}`);
    }

    const document = projectReply('h', 'hash', flat, null, {
      maxValueBytes: 1024,
      maxFields: 5,
      maxLeaves: 512,
      maxDepth: 8,
    });

    expect(document.fields).toHaveLength(5);
  });
});
