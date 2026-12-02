import { stem } from 'src/modules/search/native/text-processing';

export interface CompiledClause {
  sql: string;
  params: Record<string, unknown>;
}

export interface CompiledNativeQuery {
  clauses: CompiledClause[];
  /** Stemmed positive terms, used for relevance ranking (GAP-07). */
  rankTerms: string[];
}

/**
 * Thrown when a query uses a documented Redis Search feature that the built-in
 * engine does not implement (vector/KNN, GEO, fuzzy `%..%`, slop/optional `~`,
 * parenthesis grouping, arbitrary `a|b` OR). Term-prefix `foo*` IS supported.
 */
export class UnsupportedNativeQueryError extends Error {
  constructor(public readonly token: string) {
    super(
      `"${token}" is not supported by the built-in search engine. ` +
        'Use a database with Redis Query Engine for this feature.',
    );
    this.name = 'UnsupportedNativeQueryError';
  }
}

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

/** `fieldText` parts are joined/wrapped with this delimiter (see projection.ts). */
export const FIELD_TEXT_DELIMITER = '\u0001';

const tokenize = (query: string): string[] => {
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;
  let depth = 0;

  const flush = () => {
    if (current) {
      tokens.push(current);
      current = '';
    }
  };

  for (const char of query) {
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
      continue;
    }
    if (!inQuotes && char === '[') {
      depth += 1;
      current += char;
      continue;
    }
    if (!inQuotes && char === ']') {
      depth = Math.max(0, depth - 1);
      current += char;
      continue;
    }
    if (!inQuotes && depth === 0 && /\s/.test(char)) {
      flush();
      continue;
    }
    current += char;
  }
  flush();
  return tokens;
};

const isTermPrefix = (body: string): RegExpMatchArray | null => {
  if (body.startsWith('@') || /^(?:key|prefix):/i.test(body)) {
    return null;
  }
  return body.match(/^([^*?\s]+)\*$/);
};

/**
 * Detects constructs the native engine cannot honour. Returns a human-readable
 * token label, or null when the query is inside the supported subset.
 */
const findUnsupported = (query: string, tokens: string[]): string | null => {
  const unquoted = query.replace(/"[^"]*"/g, ' "" ');

  const checks: Array<[RegExp, string]> = [
    [/=>/, '=> (vector KNN)'],
    [/\bKNN\b/i, 'KNN'],
    [/~/, '~ (slop/optional)'],
    [/%[^%\s]+%/, '%...% (fuzzy)'],
    [/\[[^\]]*\b(?:m|km|mi|ft)\b[^\]]*\]/i, 'GEO range'],
    [/[()]/, '( ) grouping'],
  ];
  for (const [pattern, label] of checks) {
    if (pattern.test(unquoted)) {
      return label;
    }
  }

  const withoutBraces = unquoted.replace(/\{[^}]*\}/g, '');
  if (withoutBraces.includes('|')) {
    return '| (OR)';
  }

  for (const token of tokens) {
    const body = token.startsWith('-') ? token.slice(1) : token;
    if (/^(?:key|prefix):/i.test(body)) {
      continue;
    }
    if (body.startsWith('"')) {
      continue;
    }
    if (/[*?]/.test(body) && !isTermPrefix(body)) {
      return `${body} (wildcard)`;
    }
  }

  return null;
};

/**
 * Compiles the documented NativeEngine subset (§4.4.4 of the design) into
 * parameterised SQL clauses over `search_document`.
 *
 * Supported: bare terms (AND, word-level via stemmed tokens), quoted phrases,
 * `-term`, `term*` (token prefix), `@field:value`, `@field:{a|b}` (exact),
 * `@field:[min max]` incl. open `+inf`/`-inf`, `key:prefix*`, `@type:{hash}`.
 */
export const compileNativeQuery = (query: string): CompiledNativeQuery => {
  const clauses: CompiledClause[] = [];
  const rankTerms: string[] = [];
  const trimmed = (query ?? '').trim();

  if (!trimmed || trimmed === '*') {
    return { clauses, rankTerms };
  }

  const tokens = tokenize(trimmed);
  const unsupported = findUnsupported(trimmed, tokens);
  if (unsupported) {
    throw new UnsupportedNativeQueryError(unsupported);
  }

  let paramIndex = 0;
  const nextParam = () => `q${paramIndex++}`;

  const likeClause = (
    column: string,
    value: string,
    negate = false,
  ): CompiledClause => {
    const name = nextParam();
    return {
      sql: `${column} ${negate ? 'NOT LIKE' : 'LIKE'} :${name} ESCAPE '\\'`,
      params: { [name]: `%${escapeLike(value.toLowerCase())}%` },
    };
  };

  const tokenClause = (term: string, negate = false): CompiledClause => {
    const name = nextParam();
    return {
      sql: `doc.tokens ${negate ? 'NOT LIKE' : 'LIKE'} :${name} ESCAPE '\\'`,
      params: { [name]: `% ${escapeLike(stem(term))} %` },
    };
  };

  tokens.forEach((token) => {
    const negate = token.startsWith('-') && token.length > 1;
    const body = negate ? token.slice(1) : token;

    if (body.startsWith('"') && body.endsWith('"')) {
      const phrase = body.slice(1, -1);
      if (phrase) {
        clauses.push(likeClause('doc.text', phrase, negate));
        if (!negate) {
          phrase
            .toLowerCase()
            .match(/[a-z0-9]+/g)
            ?.forEach((word) => rankTerms.push(stem(word)));
        }
      }
      return;
    }

    const typeMatch = body.match(/^@type:\{(.+)\}$/i);
    if (typeMatch) {
      const types = typeMatch[1]
        .split('|')
        .map((type) => type.trim().toLowerCase())
        .filter(Boolean);
      if (types.length) {
        const name = nextParam();
        clauses.push({
          sql: `LOWER(doc.keyType) IN (${types
            .map((_, index) => `:${name}_${index}`)
            .join(', ')})`,
          params: types.reduce(
            (acc, type, index) => ({
              ...acc,
              [`${name}_${index}`]: type,
            }),
            {},
          ),
        });
      }
      return;
    }

    const tagMatch = body.match(/^@([^:]+):\{(.+)\}$/);
    if (tagMatch) {
      const [, field, rawValues] = tagMatch;
      const values = rawValues
        .split('|')
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
      if (values.length) {
        const params: Record<string, unknown> = {};
        const sql = values
          .map((value) => {
            const name = nextParam();
            // Exact match: the delimiter isolates the whole `field=value` part,
            // so `tier=pro` does not match `tier=product` (GAP-08).
            params[name] = `%${FIELD_TEXT_DELIMITER}${escapeLike(
              `${field.toLowerCase()}=${value}`,
            )}${FIELD_TEXT_DELIMITER}%`;
            return `doc.fieldText LIKE :${name} ESCAPE '\\'`;
          })
          .join(' OR ');
        clauses.push({ sql: `(${sql})`, params });
      }
      return;
    }

    const numericMatch = body.match(/^@([^:]+):\[([^\s\]]+)\s+([^\]]+)\]$/);
    if (numericMatch) {
      const [, field, rawMin, rawMax] = numericMatch;
      const safeField = field.replace(/["\\]/g, '');
      const openMin = /^[+-]?inf(?:inity)?$/i.test(rawMin);
      const openMax = /^[+-]?inf(?:inity)?$/i.test(rawMax);
      const min = openMin ? null : Number(rawMin);
      const max = openMax ? null : Number(rawMax);

      if (
        (!openMin && !Number.isFinite(min as number)) ||
        (!openMax && !Number.isFinite(max as number))
      ) {
        throw new UnsupportedNativeQueryError(body);
      }

      if (openMin && openMax) {
        return;
      }

      const pathName = nextParam();
      const params: Record<string, unknown> = {
        [pathName]: `$."${safeField}"`,
      };
      const expr = `CAST(json_extract(doc.numerics, :${pathName}) AS REAL)`;
      let sql: string;

      if (openMin) {
        const maxName = nextParam();
        params[maxName] = max;
        sql = `${expr} <= :${maxName}`;
      } else if (openMax) {
        const minName = nextParam();
        params[minName] = min;
        sql = `${expr} >= :${minName}`;
      } else {
        const minName = nextParam();
        const maxName = nextParam();
        params[minName] = min;
        params[maxName] = max;
        sql = `${expr} BETWEEN :${minName} AND :${maxName}`;
      }

      clauses.push({ sql, params });
      return;
    }

    const fieldMatch = body.match(/^@([^:]+):(.+)$/);
    if (fieldMatch) {
      const [, field, value] = fieldMatch;
      const name = nextParam();
      clauses.push({
        sql: `doc.fieldText LIKE :${name} ESCAPE '\\'`,
        params: {
          [name]: `%${escapeLike(
            `${field.toLowerCase()}=${value.toLowerCase()}`,
          )}%`,
        },
      });
      return;
    }

    const keyMatch = body.match(/^(?:key|prefix):(.+)$/i);
    if (keyMatch) {
      const prefix = keyMatch[1].replace(/\*$/, '');
      const name = nextParam();
      clauses.push({
        sql: `doc.keyName LIKE :${name}`,
        params: { [name]: `${escapeLike(prefix.toLowerCase())}%` },
      });
      return;
    }

    const prefixTerm = isTermPrefix(body);
    if (prefixTerm) {
      const name = nextParam();
      clauses.push({
        sql: `doc.tokens LIKE :${name} ESCAPE '\\'`,
        params: { [name]: `% ${escapeLike(stem(prefixTerm[1]))}%` },
      });
      return;
    }

    const termStem = stem(body);
    if (termStem) {
      clauses.push(tokenClause(body, negate));
      if (!negate) {
        rankTerms.push(termStem);
      }
    }
  });

  return { clauses, rankTerms: Array.from(new Set(rankTerms)) };
};
