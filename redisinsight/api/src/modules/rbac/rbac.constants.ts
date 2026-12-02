/**
 * RBAC vocabulary for RedisInsight.
 *
 * The (resource x action) matrix is the direct analogue of Kafka UI's
 * `Resource` enum + per-resource `*Action` enums, but expressed for Redis
 * rather than Kafka. Keeping it as a single frozen table lets the policy
 * validator reject typos at boot instead of at request time.
 */

export const RBAC_RESOURCES = {
  app_config: ['view', 'edit'],
  database: [
    'view',
    'connect',
    'create',
    'edit',
    'delete',
    'test',
    'export',
    'import',
  ],
  sentinel: ['view', 'discover', 'create'],
  certificate: ['view', 'create', 'delete'],
  browser: ['view', 'create', 'edit', 'delete'],
  // Search workspace / query engine. Kept separate from `browser` because
  // "may search an index" and "may read/write keys" are different grants:
  // a viewer may be allowed to query an index but not to create or drop it.
  search: [
    'view',
    'query',
    'create',
    'delete',
    'rebuild',
    'explain',
    'profile',
    'export',
    'save_query',
  ],
  workbench: ['view', 'execute'],
  pubsub: ['view', 'publish'],
  profiler: ['view', 'start', 'stop'],
  // `edit` matters: RESET and CONFIG SET mutate the server, and without a
  // distinct action a read-only role could still clear the slow log.
  slowlog: ['view', 'edit'],
  analysis: ['view', 'create', 'delete'],
  cluster_monitor: ['view'],
  bulk_actions: ['view', 'create', 'delete', 'download'],
  rdi: ['view', 'deploy', 'delete'],
  redis_enterprise: ['view', 'edit'],
  tag: ['view', 'edit'],
  notification: ['view', 'edit'],
  audit: ['view'],
} as const;

export type RbacResource = keyof typeof RBAC_RESOURCES;

export const RBAC_RESOURCE_NAMES = Object.keys(
  RBAC_RESOURCES,
) as RbacResource[];

export type RbacAction = string;

export const ALL_ACTIONS = 'ALL';

/**
 * Subject matching modes.
 *
 * Keycloak emits either a flat group name (`ri-admin`, with `full.path=false`)
 * or a path (`/sentinel-alpha/ri-alpha-admin`, with `full.path=true`). Which one
 * is right depends on whether the deployment needs parent context to survive.
 * Rather than hard-coding one convention, the policy declares how to interpret
 * each subject value.
 */
export const SUBJECT_MATCH_MODES = [
  'exact',
  'path',
  'leaf',
  'glob',
  'regex',
] as const;

export type SubjectMatchMode = (typeof SUBJECT_MATCH_MODES)[number];

export const DEFAULT_SUBJECT_MATCH: SubjectMatchMode = 'exact';

export const RBAC_SUBJECT_TYPES = ['group', 'user'] as const;

export type RbacSubjectType = (typeof RBAC_SUBJECT_TYPES)[number];

export const REGEX_SCOPE_PREFIX = 're:';

export const RBAC_DENY_AUDIT_LIMIT = 200;
