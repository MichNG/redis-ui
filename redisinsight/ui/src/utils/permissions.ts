import { AuthPermission, PermissionTarget } from 'uiSrc/slices/interfaces/auth'

/**
 * Client-side mirror of the server RBAC evaluation
 * (`redisinsight/api/src/modules/rbac/rbac.evaluate.ts`).
 *
 * The UI never re-implements the policy file: it evaluates the *effective*
 * permission list returned by `GET /api/auth/me`. The semantics below are kept
 * deliberately identical to the server so the two cannot diverge:
 *
 * - allow-only, no deny rules;
 * - union of grants across every matching permission (all roles merged
 *   server-side);
 * - `containsAll` for a multi-action requirement;
 * - full-match regex on a permission `value`;
 * - `app_config` is scope-exempt (global settings are not instance-scoped).
 */

/** A scope entry that matches any target. */
export const ALL_SCOPE = '*'

/** Prefix marking a scope entry as a regular expression. */
export const REGEX_SCOPE_PREFIX = 're:'

/** Resources that are not scoped to a Redis instance (mirrors the server). */
export const SCOPE_EXEMPT_RESOURCES: string[] = ['app_config']

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Converts a shell-style glob (`prod-*`) into an anchored RegExp. */
export const globToRegExp = (glob: string): RegExp =>
  new RegExp(`^${glob.split('*').map(escapeRegExp).join('.*')}$`)

const safeRegExp = (pattern: string): RegExp | null => {
  try {
    return new RegExp(pattern)
  } catch {
    return null
  }
}

/**
 * Full-match semantics for a permission `value`: the pattern must consume the
 * whole target, exactly like the server's `^(?:value)$` compilation.
 */
export const fullMatch = (value: string, targetValue: string): boolean => {
  try {
    return new RegExp(`^(?:${value})$`).test(targetValue)
  } catch {
    return false
  }
}

/**
 * Scope matching, mirroring `scopeMatches` on the server.
 *
 * Entries: `"*"`, an exact instance id, an exact/glob instance name, or
 * `re:<regex>`. Matching is case-insensitive for names and case-sensitive for
 * ids. A missing/empty scope means "no instance restriction".
 */
export const scopeMatches = (
  scope: AuthPermission['scope'] | null | undefined,
  target?: PermissionTarget,
): boolean => {
  const databases = scope?.databases ?? []
  const tags = scope?.tags ?? []

  if (databases.length === 0 && tags.length === 0) {
    return true
  }

  const name = target?.databaseName?.toLowerCase()
  const id = target?.databaseId

  for (const entry of databases) {
    if (entry === ALL_SCOPE) {
      return true
    }

    if (entry.startsWith(REGEX_SCOPE_PREFIX)) {
      const pattern = safeRegExp(entry.slice(REGEX_SCOPE_PREFIX.length))
      if (
        pattern &&
        ((id && pattern.test(id)) || (name && pattern.test(name)))
      ) {
        return true
      }
      continue
    }

    if (id && entry === id) {
      return true
    }

    if (name) {
      const expected = entry.toLowerCase()
      if (
        expected === name ||
        (entry.includes('*') && globToRegExp(expected).test(name))
      ) {
        return true
      }
    }
  }

  if (tags.length && target?.tags?.length) {
    const targetTags = target.tags.map((tag) => tag.toLowerCase())
    if (tags.some((tag) => targetTags.includes(tag.toLowerCase()))) {
      return true
    }
  }

  return false
}

const getTargetValue = (target?: PermissionTarget): string | undefined =>
  target?.targetValue ?? target?.databaseName

/**
 * Pure permission check.
 *
 * @param permissions effective permissions from `GET /api/auth/me`
 * @param rbacEnabled whether RBAC is enforced (disabled -> everything allowed)
 * @param resource    resource to check (see `PermissionResource`)
 * @param action      one action, or several that must all be granted
 * @param target      optional instance/value the permission is evaluated against
 */
export const hasPermission = (
  permissions: AuthPermission[] | null | undefined,
  rbacEnabled: boolean,
  resource: string,
  action: string | string[],
  target?: PermissionTarget,
): boolean => {
  // Legacy / single-user mode: no policy is enforced.
  if (!rbacEnabled) {
    return true
  }

  // Fail-closed: an authenticated caller with no effective permissions gets
  // nothing (mirrors the server's "no principal" / "no role" outcomes).
  if (!permissions?.length) {
    return false
  }

  const required = (Array.isArray(action) ? action : [action]).map((entry) =>
    entry.toLowerCase(),
  )

  const granted = new Set<string>()
  const targetValue = getTargetValue(target)

  for (const permission of permissions) {
    if (permission.resource !== resource) {
      continue
    }

    if (
      !SCOPE_EXEMPT_RESOURCES.includes(resource) &&
      !scopeMatches(permission.scope, target)
    ) {
      continue
    }

    if (
      targetValue !== undefined &&
      permission.value !== undefined &&
      !fullMatch(permission.value, targetValue)
    ) {
      continue
    }

    permission.actions?.forEach((entry) => granted.add(entry.toLowerCase()))
  }

  return required.every((entry) => granted.has(entry))
}

/**
 * Flattens key/value tags into the strings a scope may match.
 *
 * Mirrors `tagScopeValues` on the server (`api/src/modules/rbac/rbac.evaluate.ts`)
 * exactly: both `key` and `key:value` are emitted, so a scope entry can target a
 * whole tag class (`"env"`) or one specific value (`"env:production"`).
 *
 * Parity here matters: if the client were stricter than the server it would hide
 * instances the user is actually entitled to.
 */
export const tagScopeValues = (
  tags?: Array<{ key?: string; value?: string }> | null,
): string[] => {
  const values: string[] = []
  ;(tags ?? []).forEach((tag) => {
    if (!tag?.key) {
      return
    }
    values.push(String(tag.key))
    if (tag.value !== undefined && tag.value !== null && tag.value !== '') {
      values.push(`${tag.key}:${tag.value}`)
    }
  })
  return values
}

/**
 * Logical Redis DB indexes the caller may use for a resource.
 *
 * Mirrors the server's index filter: a grant that declares no `indexes` is not
 * index-restricted, so if ANY applicable grant is unrestricted the answer is
 * "no restriction" (`undefined`). Otherwise the union of the declared
 * allow-lists is returned, so several roles can jointly permit several indexes.
 *
 * Used to keep the DB-index selector honest: it must not offer an index the
 * server will refuse.
 */
export const allowedIndexesFor = (
  permissions: AuthPermission[],
  isRbacEnabled: boolean,
  resource: string,
  target?: PermissionTarget,
): number[] | undefined => {
  // RBAC off (single-user mode): never restrict.
  if (!isRbacEnabled) {
    return undefined
  }

  const applicable = permissions.filter(
    (permission) =>
      permission.resource === resource &&
      scopeMatches(permission.scope, target),
  )

  if (applicable.length === 0) {
    return undefined
  }

  // An unrestricted grant wins: the server would not filter the index for it.
  if (applicable.some((permission) => !permission.scope?.indexes?.length)) {
    return undefined
  }

  const union = new Set<number>()
  applicable.forEach((permission) =>
    permission.scope.indexes?.forEach((index) => union.add(index)),
  )

  return Array.from(union).sort((a, b) => a - b)
}
