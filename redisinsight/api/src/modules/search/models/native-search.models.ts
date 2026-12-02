export type NativeFieldType = 'text' | 'tag' | 'numeric' | 'geo' | 'vector';

/**
 * Bumped whenever the persisted projection changes shape (e.g. the `tokens`
 * column added for full-text). Indexes built with an older version are shown as
 * `stale` and must be rebuilt (GAP-40).
 */
export const CURRENT_SEARCH_SCHEMA_VERSION = 2;

export interface SearchFieldDefinition {
  name: string;
  type: NativeFieldType;
  weight?: number;
}

export interface SearchIndexStats {
  docs: number;
  records: number;
  terms: number;
  progress?: number;
  bytes?: number;
}

export interface StoredSearchField {
  name: string;
  type: string;
  value: string;
  truncated?: boolean;
}

export interface ProjectedDocument {
  keyName: string;
  keyType: string;
  ttl: number | null;
  sizeBytes: number | null;
  fields: StoredSearchField[];
  text: string;
  /** Space-wrapped stemmed tokens used for word-level matching. */
  tokens: string;
  fieldText: string;
  tags: Record<string, string[]>;
  numerics: Record<string, number>;
  hash: string;
}
