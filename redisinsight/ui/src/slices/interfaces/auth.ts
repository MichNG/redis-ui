/**
 * Types for the OIDC auth + group-based RBAC backend contract.
 *
 * These mirror the response DTOs of the `/api/auth/*` endpoints. They are
 * declared locally (instead of importing from the generated `apiClient`) so the
 * UI keeps working until the backend OpenAPI spec is regenerated.
 */

export type AuthMode = 'oidc' | 'single-user'

export interface AuthUser {
  username: string
  userId: string
  groups: string[]
  roles: string[]
}

/**
 * Instance restriction attached to an effective permission.
 *
 * `databases` entries are `"*"`, an exact database id, an exact or glob
 * database name, or `re:<regex>`. `tags` matches any of the target's tags.
 * Missing/empty scope means "no instance restriction".
 */
export interface AuthPermissionScope {
  databases?: string[]
  tags?: string[]
  /**
   * Logical Redis DB indexes the grant is limited to.
   *
   * Absent/empty means "no index restriction". A non-empty array is an
   * allow-list, so a role may permit exactly `[0, 3]`.
   */
  indexes?: number[]
}

export interface AuthPermission {
  resource: string
  actions: string[]
  /** Full-match regex over a target value; absent means "any value". */
  value?: string
  scope: AuthPermissionScope
  role: string
}

export interface AuthConfigResponse {
  authMode: AuthMode
  authEnabled: boolean
  rbacEnabled: boolean
  loginUrl: string | null
}

export interface AuthMeResponse {
  authEnabled: boolean
  rbacEnabled: boolean
  user: AuthUser | null
  permissions: AuthPermission[]
}

export interface AuthLogoutResponse {
  ok: boolean
  logoutUrl: string | null
}

export interface StateAuth {
  authEnabled: boolean
  rbacEnabled: boolean
  user: AuthUser | null
  permissions: AuthPermission[]
  loading: boolean
  error: string
  /**
   * True once `/api/auth/me` has answered at least once.
   *
   * The identity probe is public and answers `200 {user: null}` when there is
   * no session, so `authEnabled === true && user === null` is ambiguous until
   * the probe has actually completed. The route/app gate must wait for this
   * flag, otherwise it would redirect during the window between fetching
   * `/api/auth/config` and `/api/auth/me`.
   */
  authChecked: boolean
}

/**
 * Target a permission is evaluated against.
 *
 * `targetValue` is the value a permission's `value` regex is matched against
 * (a key name, a channel, a command...). `databaseId`/`databaseName`/`tags`
 * describe the Redis instance used for scope matching.
 */
export interface PermissionTarget {
  databaseId?: string
  databaseName?: string
  tags?: string[]
  targetValue?: string
}
