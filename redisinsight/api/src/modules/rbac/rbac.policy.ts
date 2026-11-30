import { Logger } from '@nestjs/common';
import {
  ALL_ACTIONS,
  DEFAULT_SUBJECT_MATCH,
  RBAC_RESOURCES,
  RBAC_RESOURCE_NAMES,
  RBAC_SUBJECT_TYPES,
  REGEX_SCOPE_PREFIX,
  SUBJECT_MATCH_MODES,
  RbacAction,
  RbacResource,
  RbacSubjectType,
  SubjectMatchMode,
} from 'src/modules/rbac/rbac.constants';
import {
  CompiledPermission,
  CompiledPolicy,
  CompiledRole,
  RbacPermission,
  RbacPolicy,
  RbacRole,
  RbacSubject,
} from 'src/modules/rbac/models/rbac.models';

const logger = new Logger('RbacPolicy');

export const DEFAULT_GROUP_CLAIM = 'groups';

/** Expands the `ALL` shorthand to every action of the resource (done at load, as in kafka-ui). */
export const expandActions = (
  resource: RbacResource,
  actions: RbacAction[],
): RbacAction[] => {
  const allowed = RBAC_RESOURCES[resource] as readonly string[];
  const normalized = actions.map((action) => String(action).toLowerCase());

  if (normalized.includes(ALL_ACTIONS.toLowerCase())) {
    return [...allowed];
  }

  return Array.from(new Set(normalized));
};

export const isKnownResource = (resource: string): resource is RbacResource =>
  RBAC_RESOURCE_NAMES.includes(resource as RbacResource);

/**
 * Normalizes a group claim value.
 *
 * Keycloak with `full.path=true` emits `/team/role`; with `full.path=false` it
 * emits `role`. Stripping the leading slash makes both shapes comparable. Note
 * that the *interior* separators are deliberately kept -- they carry scope.
 */
export const normalizeGroupName = (
  value: string,
  stripLeadingSlash = true,
  lowercase = false,
): string => {
  let result = String(value ?? '').trim();
  if (stripLeadingSlash) {
    result = result.replace(/^\/+/, '');
  }
  result = result.replace(/\/+$/, '');
  return lowercase ? result.toLowerCase() : result;
};

export const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Converts a shell-style glob pattern into an anchored RegExp.
 *
 * Used for scope entries such as `prod-*` and for subject patterns used with
 * `match: "glob"` (for example a leading-`*` wildcard over a nested Keycloak
 * group path).
 */
export const globToRegExp = (glob: string): RegExp => {
  const pattern = glob
    .split('*')
    .map((part) => escapeRegExp(part))
    .join('.*');
  return new RegExp(`^${pattern}$`);
};

export class RbacPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RbacPolicyError';
  }
}

const assert = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new RbacPolicyError(message);
  }
};

const compilePermission = (
  roleName: string,
  permission: RbacPermission,
): CompiledPermission => {
  assert(
    permission && typeof permission === 'object',
    `role "${roleName}": permission must be an object`,
  );
  assert(
    typeof permission.resource === 'string' &&
      isKnownResource(permission.resource),
    `role "${roleName}": unknown resource "${permission.resource}" in permission`,
  );

  const resource = permission.resource as RbacResource;
  const actions = expandActions(
    resource,
    Array.isArray(permission.actions) ? permission.actions : [],
  );

  assert(
    actions.length > 0,
    `role "${roleName}": permission for resource "${resource}" has no actions`,
  );

  const unknownActions = actions.filter(
    (action) =>
      !(RBAC_RESOURCES[resource] as readonly string[]).includes(action),
  );
  assert(
    unknownActions.length === 0,
    `role "${roleName}": unknown action(s) [${unknownActions.join(', ')}] for resource "${resource}"`,
  );

  const compiled: CompiledPermission = { resource, actions };

  if (permission.value !== undefined && permission.value !== null) {
    assert(
      typeof permission.value === 'string',
      `role "${roleName}": permission value must be a string`,
    );
    try {
      // Full-match semantics: the pattern must consume the whole target.
      compiled.valuePattern = new RegExp(`^(?:${permission.value})$`);
    } catch (error) {
      throw new RbacPolicyError(
        `role "${roleName}": invalid value regex "${permission.value}": ${
          (error as Error).message
        }`,
      );
    }
    compiled.value = permission.value;
  }

  return compiled;
};

const compileSubject = (
  roleName: string,
  subject: RbacSubject,
): RbacSubject => {
  assert(
    subject && typeof subject === 'object',
    `role "${roleName}": subject must be an object`,
  );
  assert(
    typeof subject.provider === 'string' && subject.provider.length > 0,
    `role "${roleName}": subject.provider is required`,
  );
  assert(
    RBAC_SUBJECT_TYPES.includes(subject.type as RbacSubjectType),
    `role "${roleName}": subject.type must be one of [${RBAC_SUBJECT_TYPES.join(', ')}]`,
  );
  assert(
    typeof subject.value === 'string' && subject.value.length > 0,
    `role "${roleName}": subject.value is required`,
  );

  const match = (subject.match ?? DEFAULT_SUBJECT_MATCH) as SubjectMatchMode;
  assert(
    SUBJECT_MATCH_MODES.includes(match),
    `role "${roleName}": subject.match must be one of [${SUBJECT_MATCH_MODES.join(', ')}]`,
  );

  if (match === 'regex') {
    try {
      // eslint-disable-next-line no-new
      new RegExp(subject.value);
    } catch (error) {
      throw new RbacPolicyError(
        `role "${roleName}": invalid subject regex "${subject.value}": ${
          (error as Error).message
        }`,
      );
    }
  }

  return { ...subject, match };
};

const compileRole = (role: RbacRole): CompiledRole => {
  assert(role && typeof role === 'object', 'each role must be an object');
  assert(
    typeof role.name === 'string' && role.name.length > 0,
    'each role requires a non-empty name',
  );
  assert(
    Array.isArray(role.subjects) && role.subjects.length > 0,
    `role "${role.name}": at least one subject is required`,
  );
  assert(
    Array.isArray(role.permissions) && role.permissions.length > 0,
    `role "${role.name}": at least one permission is required`,
  );

  const scope = role.scope ?? {};
  if (scope.databases !== undefined) {
    assert(
      Array.isArray(scope.databases),
      `role "${role.name}": scope.databases must be an array`,
    );
    scope.databases.forEach((entry) => {
      assert(
        typeof entry === 'string' && entry.length > 0,
        `role "${role.name}": scope.databases entries must be non-empty strings`,
      );
      if (entry.startsWith(REGEX_SCOPE_PREFIX)) {
        try {
          // eslint-disable-next-line no-new
          new RegExp(entry.slice(REGEX_SCOPE_PREFIX.length));
        } catch (error) {
          throw new RbacPolicyError(
            `role "${role.name}": invalid scope regex "${entry}": ${(error as Error).message}`,
          );
        }
      }
    });
  }
  if (scope.tags !== undefined) {
    assert(
      Array.isArray(scope.tags),
      `role "${role.name}": scope.tags must be an array`,
    );
  }
  if (scope.indexes !== undefined) {
    assert(
      Array.isArray(scope.indexes),
      `role "${role.name}": scope.indexes must be an array of numbers`,
    );
    scope.indexes.forEach((index) => {
      assert(
        Number.isInteger(index) && index >= 0,
        `role "${role.name}": scope.indexes entries must be non-negative integers`,
      );
    });
  }

  return {
    ...role,
    scope,
    subjects: role.subjects.map((subject) =>
      compileSubject(role.name, subject),
    ),
    permissions: role.permissions.map((permission) =>
      compilePermission(role.name, permission),
    ),
  };
};

/**
 * Validates and compiles a policy document.
 *
 * Everything that can be checked statically is checked *here*, at boot: unknown
 * resources/actions, malformed subjects, uncompilable regexes. A policy that
 * cannot be honoured must never be silently downgraded -- a security control
 * that fails open is worse than one that refuses to start.
 */
export const compilePolicy = (
  raw: Partial<RbacPolicy> = {},
): CompiledPolicy => {
  const roles = Array.isArray(raw.roles) ? raw.roles : [];

  const policy: CompiledPolicy = {
    enabled: raw.enabled !== false,
    groupClaim: raw.groupClaim || DEFAULT_GROUP_CLAIM,
    groupNormalization: {
      stripLeadingSlash: raw.groupNormalization?.stripLeadingSlash !== false,
      lowercase: raw.groupNormalization?.lowercase === true,
    },
    failClosed: raw.failClosed !== false,
    roles: roles.map(compileRole),
  };

  const names = policy.roles.map((role) => role.name);
  const duplicates = names.filter(
    (name, index) => names.indexOf(name) !== index,
  );
  assert(
    duplicates.length === 0,
    `duplicate role name(s): ${Array.from(new Set(duplicates)).join(', ')}`,
  );

  if (policy.enabled && policy.roles.length === 0) {
    logger.warn(
      'RBAC is enabled but no roles are configured; with failClosed=true nobody will be authorized',
    );
  }

  return policy;
};

/** Compiled-policy cache keyed by the raw document, so reloads are cheap and idempotent. */
let cachedPolicy: CompiledPolicy | undefined;

export const getCompiledPolicy = (
  raw: Partial<RbacPolicy> | undefined,
): CompiledPolicy => {
  if (!cachedPolicy) {
    cachedPolicy = compilePolicy(raw ?? {});
  }
  return cachedPolicy;
};

export const resetPolicyCacheForTests = (): void => {
  cachedPolicy = undefined;
};
