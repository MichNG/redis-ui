import {
  RbacAction,
  RbacResource,
  RbacSubjectType,
  SubjectMatchMode,
} from 'src/modules/rbac/rbac.constants';

/**
 * A Redis instance the caller is acting on. RBAC scope is keyed on the
 * instance's *identity*, never on host:port, so decisions survive Sentinel
 * failover (the master address changes, the instance id does not).
 */
export interface AccessTarget {
  databaseId?: string;
  databaseName?: string;
  tags?: string[];
}

/** Per-request input to the authorization function. Mirrors kafka-ui's AccessContext. */
export interface AccessContext {
  resource: RbacResource;
  actions: RbacAction[];
  target?: AccessTarget;
  /** Value the permission's `value` regex is matched against (key, channel, command...). */
  value?: string;
  /**
   * Skip the instance-scope filter.
   *
   * Used by collection endpoints (`GET /api/databases`), which have no single
   * instance to scope against. They must ask "could this principal ever see
   * *some* instance?" and then filter the result set per item. Without this, a
   * name/tag-scoped user would be denied the whole list even though they are
   * entitled to a subset of it -- a 403 where a filtered 200 is correct.
   */
  ignoreScope?: boolean;
  /**
   * Logical DB index the request targets (`ri-db-index`), when the caller
   * supplied one. Undefined means "the instance default".
   */
  index?: number;
}

/** The authenticated caller. */
export interface Principal {
  username: string;
  /** Raw claim values from the IdP, e.g. ["/sentinel-alpha/ri-alpha-admin"]. */
  groups: string[];
  /** Full claim set, so future subject types (email/tenant) need no plumbing change. */
  claims?: Record<string, unknown>;
}

export interface RbacScope {
  /** "*" | exact instance id | exact/glob instance name | "re:<regex>" | tag name. */
  databases?: string[];
  /** Tags are the scalable scoping primitive for a growing Sentinel fleet. */
  tags?: string[];
  /**
   * Logical Redis database indexes this role may use (the `SELECT`-able DBs).
   *
   * A Redis instance can expose several numbered keyspaces; access to the
   * instance does not automatically mean access to every keyspace. An empty or
   * absent list means "no index restriction"; a non-empty list is an allow-list.
   */
  indexes?: number[];
}

export interface RbacSubject {
  provider: string;
  type: RbacSubjectType;
  value: string;
  match?: SubjectMatchMode;
}

export interface RbacPermission {
  resource: RbacResource;
  /** Full-match regex over the context value; absent means "any value". */
  value?: string;
  actions: RbacAction[];
}

export interface RbacRole {
  name: string;
  scope?: RbacScope;
  subjects: RbacSubject[];
  permissions: RbacPermission[];
}

export interface RbacPolicy {
  enabled: boolean;
  groupClaim: string;
  groupNormalization: {
    stripLeadingSlash: boolean;
    lowercase: boolean;
  };
  failClosed: boolean;
  roles: RbacRole[];
}

/** A compiled permission: the regex is pre-compiled at load time (fail-fast). */
export interface CompiledPermission extends RbacPermission {
  valuePattern?: RegExp;
}

export interface CompiledRole extends RbacRole {
  permissions: CompiledPermission[];
}

export interface CompiledPolicy extends RbacPolicy {
  roles: CompiledRole[];
}

export interface EffectivePermission {
  resource: RbacResource;
  actions: RbacAction[];
  value?: string;
  scope: RbacScope;
  role: string;
}

export interface RbacDenyEvent {
  at: string;
  username: string;
  groups: string[];
  resource: string;
  requiredActions: string[];
  grantedActions: string[];
  target?: AccessTarget;
  value?: string;
  reason: string;
}
