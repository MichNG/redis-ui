import { createHash } from 'crypto';
import {
  ProjectedDocument,
  StoredSearchField,
} from 'src/modules/search/models/native-search.models';
import { tokenString } from 'src/modules/search/native/text-processing';

export interface ProjectionCaps {
  maxValueBytes: number;
  maxFields: number;
  maxLeaves: number;
  maxDepth: number;
}

export const DEFAULT_PROJECTION_CAPS: ProjectionCaps = {
  maxValueBytes: 8192,
  maxFields: 256,
  maxLeaves: 512,
  maxDepth: 8,
};

const NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;

const truncate = (
  raw: unknown,
  maxBytes: number,
): { value: string; truncated: boolean } => {
  const value =
    raw === null || raw === undefined
      ? ''
      : Buffer.isBuffer(raw)
        ? raw.toString('utf8')
        : typeof raw === 'string'
          ? raw
          : JSON.stringify(raw);

  if (Buffer.byteLength(value, 'utf8') <= maxBytes) {
    return { value, truncated: false };
  }

  return {
    value: Buffer.from(value, 'utf8').subarray(0, maxBytes).toString('utf8'),
    truncated: true,
  };
};

const addField = (
  fields: StoredSearchField[],
  name: string,
  raw: unknown,
  caps: ProjectionCaps,
): void => {
  if (fields.length >= caps.maxFields) {
    return;
  }
  const { value, truncated } = truncate(raw, caps.maxValueBytes);
  fields.push({ name, type: 'text', value, truncated: truncated || undefined });
};

const flattenJson = (
  value: unknown,
  path: string,
  depth: number,
  fields: StoredSearchField[],
  caps: ProjectionCaps,
): void => {
  if (fields.length >= caps.maxLeaves || depth > caps.maxDepth) {
    return;
  }

  if (value === null || value === undefined) {
    return;
  }

  if (typeof value === 'object' && !Array.isArray(value)) {
    Object.entries(value as Record<string, unknown>).forEach(([key, child]) => {
      flattenJson(
        child,
        path ? `${path}.${key}` : key,
        depth + 1,
        fields,
        caps,
      );
    });
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((child, index) => {
      flattenJson(child, `${path}[${index}]`, depth + 1, fields, caps);
    });
    return;
  }

  addField(fields, path || 'value', value, caps);
};

const finalize = (
  keyName: string,
  keyType: string,
  fields: StoredSearchField[],
  ttl: number | null,
  caps: ProjectionCaps,
): ProjectedDocument => {
  const textParts: string[] = [];
  const fieldTextParts: string[] = [];
  const numerics: Record<string, number> = {};

  fields.forEach((field) => {
    textParts.push(field.value);
    fieldTextParts.push(`${field.name}=${field.value}`);
    if (NUMERIC_RE.test(field.value)) {
      numerics[field.name] = Number(field.value);
    }
  });

  return {
    keyName,
    keyType,
    ttl,
    sizeBytes: null,
    fields,
    text: textParts
      .join(' ')
      .toLowerCase()
      .slice(0, caps.maxValueBytes * 4),
    tokens: tokenString(textParts.join(' ')),
    // Wrapped in \u0001 so tag queries can match a whole `field=value` part
    // exactly (avoids `tier=pro` matching `tier=product` — see GAP-08).
    fieldText: `\u0001${fieldTextParts.join('\u0001')}\u0001`
      .toLowerCase()
      .slice(0, caps.maxValueBytes * 8),
    tags: {},
    numerics,
    hash: createHash('sha256').update(JSON.stringify(fields)).digest('hex'),
  };
};

/**
 * Turns a raw Redis value reply into the columns we persist for the native
 * index. Deliberately lossy: caps keep a single huge hash/JSON from exhausting
 * the SQLite page cache, and every truncation is flagged on the field.
 */
export const projectReply = (
  keyName: string,
  keyType: string,
  reply: unknown,
  ttl: number | null = null,
  caps: ProjectionCaps = DEFAULT_PROJECTION_CAPS,
): ProjectedDocument => {
  const fields: StoredSearchField[] = [];

  switch (keyType) {
    case 'string': {
      addField(fields, 'value', reply, caps);
      break;
    }
    case 'hash': {
      const flat = Array.isArray(reply) ? reply : [];
      for (let index = 0; index + 1 < flat.length; index += 2) {
        addField(fields, String(flat[index]), flat[index + 1], caps);
      }
      break;
    }
    case 'json': {
      if (reply !== null && reply !== undefined) {
        try {
          const parsed = typeof reply === 'string' ? JSON.parse(reply) : reply;
          flattenJson(parsed, '', 0, fields, caps);
        } catch {
          addField(fields, 'value', reply, caps);
        }
      }
      break;
    }
    case 'set': {
      (Array.isArray(reply) ? reply : []).forEach((member, index) => {
        addField(fields, `member:${index}`, member, caps);
      });
      break;
    }
    case 'zset': {
      const flat = Array.isArray(reply) ? reply : [];
      for (let index = 0; index + 1 < flat.length; index += 2) {
        addField(fields, `member:${index / 2}`, flat[index], caps);
        addField(fields, `score:${index / 2}`, flat[index + 1], caps);
      }
      break;
    }
    case 'list': {
      (Array.isArray(reply) ? reply : []).forEach((member, index) => {
        addField(fields, `item:${index}`, member, caps);
      });
      break;
    }
    case 'stream': {
      const entries = Array.isArray(reply) ? reply : [];
      entries.forEach((entry, index) => {
        const [id, values] = Array.isArray(entry) ? entry : [entry, []];
        addField(fields, `id:${index}`, id, caps);
        const flat = Array.isArray(values) ? values : [];
        for (let pos = 0; pos + 1 < flat.length; pos += 2) {
          addField(
            fields,
            `${String(flat[pos])}:${index}`,
            flat[pos + 1],
            caps,
          );
        }
      });
      break;
    }
    default:
      break;
  }

  return finalize(keyName, keyType, fields, ttl, caps);
};
