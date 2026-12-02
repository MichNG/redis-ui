import { processTokens, stem, tokenize, tokenString } from './text-processing';

describe('text-processing (native full-text)', () => {
  it('tokenizes into lowercase alphanumeric words', () => {
    expect(tokenize('Hello, World! 42-times')).toEqual([
      'hello',
      'world',
      '42',
      'times',
    ]);
  });

  it('removes stop words and single characters', () => {
    expect(processTokens('the quick brown fox and a dog')).toEqual([
      'quick',
      'brown',
      'fox',
      'dog',
    ]);
  });

  it('stems plural, -ing and -ed forms consistently', () => {
    expect(stem('products')).toBe(stem('product'));
    expect(stem('searching')).toBe(stem('search'));
    expect(stem('delivered')).toBe(stem('deliver'));
    expect(stem('wireless')).toBe('wireless');
  });

  it('builds a space-wrapped token string', () => {
    expect(tokenString('Wireless Mouse')).toBe(' wireless mous ');
  });

  it('is idempotent for short words', () => {
    expect(stem('pro')).toBe('pro');
    expect(stem('a')).toBe('a');
  });
});
