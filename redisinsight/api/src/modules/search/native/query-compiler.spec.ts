import {
  compileNativeQuery,
  UnsupportedNativeQueryError,
} from 'src/modules/search/native/query-compiler';

describe('compileNativeQuery (NativeEngine)', () => {
  it('returns no clauses for * and empty queries', () => {
    expect(compileNativeQuery('*').clauses).toHaveLength(0);
    expect(compileNativeQuery('   ').clauses).toHaveLength(0);
  });

  it('compiles bare terms as AND-ed token clauses and collects rank terms', () => {
    const { clauses, rankTerms } = compileNativeQuery('alpha beta');

    expect(clauses).toHaveLength(2);
    expect(clauses[0].sql).toContain('doc.tokens LIKE');
    expect(clauses[0].params.q0).toBe('% alpha %');
    expect(clauses[1].params.q1).toBe('% beta %');
    expect(rankTerms).toEqual(['alpha', 'beta']);
  });

  it('stems bare terms consistently with the indexer', () => {
    const { clauses } = compileNativeQuery('searching');

    expect(clauses[0].params.q0).toBe('% search %');
  });

  it('compiles a negated term against tokens', () => {
    const { clauses, rankTerms } = compileNativeQuery('-spam');

    expect(clauses[0].sql).toContain('doc.tokens NOT LIKE');
    expect(clauses[0].params.q0).toBe('% spam %');
    expect(rankTerms).toEqual([]);
  });

  it('compiles @field:value against fieldText', () => {
    const { clauses } = compileNativeQuery('@email:example.com');

    expect(clauses[0].sql).toContain('doc.fieldText LIKE');
    expect(clauses[0].params.q0).toBe('%email=example.com%');
  });

  it('compiles @tag:{a|b} as OR of exact field values (GAP-08)', () => {
    const { clauses } = compileNativeQuery('@env:{prod|stage}');

    expect(clauses[0].sql).toContain('OR');
    expect(clauses[0].params.q0).toBe('%\u0001env=prod\u0001%');
    expect(clauses[0].params.q1).toBe('%\u0001env=stage\u0001%');
  });

  it('compiles a closed numeric range with json_extract', () => {
    const { clauses } = compileNativeQuery('@price:[10 20]');

    expect(clauses[0].sql).toContain('json_extract');
    expect(clauses[0].sql).toContain('BETWEEN');
    expect(clauses[0].params.q0).toBe('$."price"');
    expect(clauses[0].params.q1).toBe(10);
    expect(clauses[0].params.q2).toBe(20);
  });

  it('compiles an open lower bound @price:[100 +inf] (GAP-02)', () => {
    const { clauses } = compileNativeQuery('@price:[100 +inf]');

    expect(clauses[0].sql).toContain('>=');
    expect(clauses[0].params.q0).toBe('$."price"');
    expect(clauses[0].params.q1).toBe(100);
  });

  it('compiles an open upper bound @price:[-inf 100] (GAP-02)', () => {
    const { clauses } = compileNativeQuery('@price:[-inf 100]');

    expect(clauses[0].sql).toContain('<=');
    expect(clauses[0].params.q0).toBe('$."price"');
    expect(clauses[0].params.q1).toBe(100);
  });

  it('compiles key: prefix filters', () => {
    const { clauses } = compileNativeQuery('key:user:*');

    expect(clauses[0].sql).toContain('doc.keyName LIKE');
    expect(clauses[0].params.q0).toBe('user:%');
  });

  it('compiles @type:{hash}', () => {
    const { clauses } = compileNativeQuery('@type:{hash}');

    expect(clauses[0].sql).toContain('LOWER(doc.keyType) IN');
    expect(clauses[0].params.q0_0).toBe('hash');
  });

  it('compiles a term prefix wire* as a token-prefix match (F1)', () => {
    const { clauses } = compileNativeQuery('wire*');

    expect(clauses[0].sql).toContain('doc.tokens LIKE');
    expect(clauses[0].params.q0).toBe('% wire%');
  });

  it('escapes LIKE wildcards in user input', () => {
    const { clauses } = compileNativeQuery('100%_done');

    expect(clauses[0].params.q0).toBe('% 100\\%\\_don %');
  });

  describe('unsupported FT constructs raise a 400-mappable error (GAP-05)', () => {
    const cases: Array<[string, string]> = [
      ['*=>[KNN 5 @embedding $vec]', 'KNN'],
      ['@location:[13.4 52.5 10 km]', 'GEO'],
      ['%bluetooth%', 'fuzzy'],
      ['headphones~2', 'slop'],
      ['wi*re', 'wildcard'],
      ['(alpha beta)', 'grouping'],
      ['alpha | beta', 'OR'],
    ];

    it.each(cases)('rejects %s', (query) => {
      expect(() => compileNativeQuery(query)).toThrow(
        UnsupportedNativeQueryError,
      );
    });

    it('does not reject key: prefix wildcards', () => {
      expect(() => compileNativeQuery('key:demo:user:*')).not.toThrow();
    });

    it('does not reject a trailing term prefix', () => {
      expect(() => compileNativeQuery('wire*')).not.toThrow();
    });

    it('does not reject quoted text containing parentheses', () => {
      expect(() => compileNativeQuery('"(alpha beta)"')).not.toThrow();
    });
  });
});
