/**
 * Lightweight, dependency-free text processing for the built-in (native)
 * search engine: tokenisation, stop-word removal and a small English stemmer.
 *
 * This is intentionally NOT a full Porter/BM25 implementation — it gives the
 * native engine word-level matching and basic stemming so `@field`/bare-term
 * queries behave like Redis Search tokens instead of raw substrings (GAP-06).
 * The same `stem()` is used at index time and query time, so matching is
 * self-consistent regardless of how aggressive the stemmer is.
 */

const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'but',
  'by',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'he',
  'her',
  'his',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'me',
  'my',
  'no',
  'not',
  'of',
  'on',
  'or',
  'our',
  'out',
  'she',
  'so',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'they',
  'this',
  'to',
  'up',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'will',
  'with',
  'you',
  'your',
]);

/** Lowercases and splits text into alphanumeric words. */
export const tokenize = (text: string): string[] =>
  (text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? [];

const SUFFIXES = [
  'ational',
  'fulness',
  'iveness',
  'ousness',
  'ization',
  'ation',
  'ness',
  'ment',
  'able',
  'ible',
  'ance',
  'ence',
  'ing',
  'ion',
  'ity',
  'ive',
  'ly',
  'ed',
  'al',
  'er',
];

/**
 * A small, deterministic English stemmer. Not linguistically perfect, but
 * consistent across indexing and querying (which is what correctness needs).
 */
export const stem = (word: string): string => {
  let value = (word ?? '').toLowerCase();
  if (value.length <= 3) {
    return value;
  }

  // Plurals
  if (value.endsWith('ies') && value.length > 4) {
    value = `${value.slice(0, -3)}y`;
  } else if (value.endsWith('sses')) {
    value = value.slice(0, -2);
  } else if (value.endsWith('ss')) {
    // keep
  } else if (
    value.endsWith('s') &&
    !value.endsWith('us') &&
    !value.endsWith('is')
  ) {
    value = value.slice(0, -1);
  }

  // -ing / -ed
  if (value.endsWith('ing') && value.length > 5) {
    value = value.slice(0, -3);
  } else if (value.endsWith('ed') && value.length > 4) {
    value = value.slice(0, -2);
  }

  // Common derivational suffixes (single pass)
  for (const suffix of SUFFIXES) {
    if (value.endsWith(suffix) && value.length - suffix.length >= 3) {
      value = value.slice(0, -suffix.length);
      break;
    }
  }

  // Drop a trailing silent 'e' (wireless is unaffected; mobile -> mobil)
  if (value.endsWith('e') && value.length > 4) {
    value = value.slice(0, -1);
  }

  return value;
};

/** Tokenises, drops stop words / single chars, and stems each token. */
export const processTokens = (text: string): string[] =>
  tokenize(text)
    .filter((token) => token.length > 1 && !STOPWORDS.has(token))
    .map(stem);

/**
 * Space-wrapped stemmed token stream used for exact token / token-prefix
 * matching. Every token is surrounded by spaces, so ` t ` cannot match inside
 * another word.
 */
export const tokenString = (text: string): string =>
  ` ${processTokens(text).join(' ')} `;
