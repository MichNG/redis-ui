import {
  REGEX_SCOPE_PREFIX,
  RbacResource,
} from 'src/modules/rbac/rbac.constants';
import { globToRegExp, normalizeGroupName } from 'src/modules/rbac/rbac.policy';
import {
  AccessContext,
  AccessTarget,
  CompiledPolicy,
  CompiledRole,
  EffectivePermission,
  Principal,
  RbacScope,
  RbacSubject,
} from 'src/modules/rbac/models/rbac.models';

export interface EvaluationResult {
  allowed: boolean;
  grantedActions: string[];
  matchedRoles: string[];
  reason: string;
}

/**
 * Resources that are not scoped to a Redis instance.
 *
 * Ported from kafka-ui, where APPLICATIONCONFIG is exempt from the cluster
 * filter: global application settings are not a per-cluster concept.
 */
export const SCOPE_EXEMPT_RESOURCES: RbacResource[] = ['app_config'];

/**
 * The authorization engine, as pure functions.
 *
 * Everything here is I/O-free so it can be exhaustively unit-tested, and so the
 * exact same table-driven fixtures can be replayed against the frontend mirror
 * to prove the client and the server agree.
 */

export const normalizeValue = (policy: CompiledPolicy, value: string): string =>
  normalizeGroupName(
    value,
    policy.groupNormalization.stripLeadingSlash,
    policy.groupNormalization.lowercase,
  );

export interface TagLike {
  key?: string;
  value?: string;
}

/**
 * Flattens RedisInsight's key/value tags into the strings a scope can match.
 *
 * Both `key` and `key:value` are emitted, so a scope entry may target a whole
 * tag class (`"env"`) or one specific value (`"env:production"`). Tags are the
 * scalable scoping primitive: a fleet of Sentinel clusters is described by
 * attributes, not by an ever-growing list of instance names.
 */
export const tagScopeValues = (tags?: TagLike[]): string[] => {
  const values: string[] = [];
  (tags ?? []).forEach((tag) => {
    if (!tag?.key) {
      return;
    }
    values.push(String(tag.key));
    if (tag.value !== undefined && tag.value !== null && tag.value !== '') {
      values.push(`${tag.key}:${tag.value}`);
    }
  });
  return values;
};

const claimValues = (
  policy: CompiledPolicy,
  principal: Principal,
  claim: string,
): string[] => {
  const raw =
    principal.claims?.[claim] ??
    (claim === policy.groupClaim ? principal.groups : undefined);

  if (Array.isArray(raw)) {
    return raw.map((entry) => String(entry));
  }
  if (typeof raw === 'string') {
    // Some Keycloak mappers flatten multiple groups into one delimited string.
    return raw
      .split(/[,\s]+/)
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
  return [];
};

const userValues = (principal: Principal): string[] => {
  const claims = principal.claims ?? {};
  return [principal.username, claims.email, claims.preferred_username]
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value);
};

const leaf = (value: string): string => {
  const parts = value.split('/');
  return parts[parts.length - 1];
};

/**
 * Subject matching.
 *
 * kafka-ui compares an IdP group value to a role name by exact string equality,
 * which breaks the moment the IdP emits *paths* (`/team/role`) instead of plain
 * names. The binding here is explicit data, and the interpretation is chosen
 * per subject.
 */
export const subjectMatches = (
  policy: CompiledPolicy,
  subject: RbacSubject,
  principal: Principal,
): boolean => {
  const values =
    subject.type === 'group'
      ? claimValues(policy, principal, policy.groupClaim)
      : userValues(principal);

  const mode = subject.match ?? 'exact';

  return values.some((value) => {
    const actual = normalizeValue(policy, value);
    const expected = normalizeValue(policy, subject.value);

    switch (mode) {
      case 'exact':
        return actual === expected;
      case 'path':
        // "/sentinel-alpha/ri-alpha-admin" satisfies both the full path and
        // the bare "ri-alpha-admin".
        return actual === expected || actual.endsWith(`/${expected}`);
      case 'leaf':
        return leaf(actual) === leaf(expected);
      case 'glob':
        return globToRegExp(expected).test(actual);
      case 'regex':
        return new RegExp(subject.value).test(value);
      default:
        return false;
    }
  });
};

export const roleMatches = (
  policy: CompiledPolicy,
  role: CompiledRole,
  principal: Principal,
): boolean =>
  role.subjects.some((subject) => {
    if (subject.provider !== 'oidc' && subject.provider !== 'oauth') {
      // Only OIDC/OAuth providers are resolvable here; an unknown provider
      // never matches rather than throwing at request time.
      return false;
    }
    return subjectMatches(policy, subject, principal);
  });

/**
 * Scope matching, replacing kafka-ui's `role.clusters.contains(name)`.
 *
 * Entries: "*" | exact instance id | exact/glob instance name | "re:<regex>" |
 * a tag name. Matching on *identity* (id/name/tag) rather than host:port is
 * what keeps decisions stable across a Sentinel failover.
 */
export const scopeMatches = (
  scope: RbacScope | undefined,
  target?: AccessTarget,
): boolean => {
  if (!scope || (!scope.databases?.length && !scope.tags?.length)) {
    // No scope declared means "no instance restriction".
    return true;
  }

  const databases = scope.databases ?? [];
  const tags = scope.tags ?? [];
  const name = target?.databaseName?.toLowerCase();
  const id = target?.databaseId;

  for (const entry of databases) {
    if (entry === '*') {
      return true;
    }
    if (entry.startsWith(REGEX_SCOPE_PREFIX)) {
      const pattern = new RegExp(entry.slice(REGEX_SCOPE_PREFIX.length));
      if ((id && pattern.test(id)) || (name && pattern.test(name))) {
        return true;
      }
      continue;
    }
    if (id && entry === id) {
      return true;
    }
    if (name) {
      const expected = entry.toLowerCase();
      if (
        expected === name ||
        (entry.includes('*') && globToRegExp(expected).test(name))
      ) {
        return true;
      }
    }
  }

  if (tags.length && target?.tags?.length) {
    const targetTags = target.tags.map((tag) => tag.toLowerCase());
    if (tags.some((tag) => targetTags.includes(tag.toLowerCase()))) {
      return true;
    }
  }

  return false;
};

/**
 * The authorization core.
 *
 * Semantics preserved from kafka-ui's `isAccessible`: allow-only (no deny
 * rules, no ordering), a union of grants across every matching role, and
 * `containsAll` over the required actions -- several permissions may jointly
 * satisfy a multi-action requirement.
 */
export const evaluateAccess = (
  policy: CompiledPolicy,
  principal: Principal | undefined,
  context: AccessContext,
): EvaluationResult => {
  if (!policy.enabled) {
    return {
      allowed: true,
      grantedActions: [],
      matchedRoles: [],
      reason: 'rbac-disabled',
    };
  }

  if (!principal) {
    // Fail-closed: an authenticated-but-unknown principal gets nothing.
    return {
      allowed: false,
      grantedActions: [],
      matchedRoles: [],
      reason: 'no-principal',
    };
  }

  const required = context.actions.map((action) => action.toLowerCase());
  const granted = new Set<string>();
  const matchedRoles: string[] = [];
  let sawRole = false;

  for (const role of policy.roles) {
    if (!roleMatches(policy, role, principal)) {
      continue;
    }
    sawRole = true;

    if (
      !SCOPE_EXEMPT_RESOURCES.includes(context.resource) &&
      !context.ignoreScope &&
      !scopeMatches(role.scope, context.target)
    ) {
      continue;
    }

    // Index allow-list. Only applied when the request actually names an index
    // AND the role declares one, so roles without `indexes` stay unrestricted.
    if (
      context.index !== undefined &&
      role.scope?.indexes?.length &&
      !role.scope.indexes.includes(context.index)
    ) {
      continue;
    }

    matchedRoles.push(role.name);

    for (const permission of role.permissions) {
      if (permission.resource !== context.resource) {
        continue;
      }
      if (
        context.value !== undefined &&
        permission.valuePattern !== undefined &&
        !permission.valuePattern.test(context.value)
      ) {
        continue;
      }
      permission.actions.forEach((action) => granted.add(action.toLowerCase()));
    }
  }

  const grantedActions = Array.from(granted);
  const allowed = required.every((action) => granted.has(action));

  if (allowed) {
    return { allowed: true, grantedActions, matchedRoles, reason: 'granted' };
  }

  return {
    allowed: false,
    grantedActions,
    matchedRoles,
    reason: !sawRole
      ? 'no-role-for-principal'
      : grantedActions.length === 0
        ? 'no-permission-match'
        : 'missing-required-action',
  };
};

export const effectivePermissionsOf = (
  policy: CompiledPolicy,
  principal: Principal | undefined,
): EffectivePermission[] => {
  if (!policy.enabled || !principal) {
    return [];
  }

  const result: EffectivePermission[] = [];

  for (const role of policy.roles) {
    if (!roleMatches(policy, role, principal)) {
      continue;
    }
    for (const permission of role.permissions) {
      result.push({
        resource: permission.resource,
        actions: permission.actions.map((action) => action.toLowerCase()),
        value: permission.value,
        scope: role.scope ?? {},
        role: role.name,
      });
    }
  }

  return result;
};

export const rolesOf = (
  policy: CompiledPolicy,
  principal: Principal | undefined,
): string[] => {
  if (!policy.enabled || !principal) {
    return [];
  }
  return policy.roles
    .filter((role) => roleMatches(policy, role, principal))
    .map((role) => role.name);
};

/**
 * True when at least one role is scoped by a name- or tag-based rule.
 *
 * The guard can derive a database *id* from route params for free, but a
 * name/tag scope needs the entity. Precomputing this keeps the common case
 * (id-only or "*" scopes) free of a database lookup on every request.
 */
export const requiresTargetLookup = (policy: CompiledPolicy): boolean => {
  if (!policy.enabled) {
    return false;
  }
  const uuidLike =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return policy.roles.some((role) => {
    const scope = role.scope;
    if (!scope) {
      return false;
    }
    if (scope.tags?.length) {
      return true;
    }
    return (scope.databases ?? []).some(
      (entry) =>
        entry !== '*' &&
        !entry.startsWith(REGEX_SCOPE_PREFIX) &&
        !uuidLike.test(entry),
    );
  });
};
