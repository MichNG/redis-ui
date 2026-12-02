/**
 * Permission vocabulary shared with the backend RBAC engine.
 *
 * Mirrors `redisinsight/api/src/modules/rbac/rbac.constants.ts` so the client
 * and the server speak the exact same resource/action strings. `ALL` is
 * expanded server-side before the effective permission list reaches the UI, so
 * it is never part of a client-side check.
 */
export enum PermissionResource {
  AppConfig = 'app_config',
  Database = 'database',
  Sentinel = 'sentinel',
  Certificate = 'certificate',
  Browser = 'browser',
  Search = 'search',
  Workbench = 'workbench',
  PubSub = 'pubsub',
  Profiler = 'profiler',
  Slowlog = 'slowlog',
  Analysis = 'analysis',
  ClusterMonitor = 'cluster_monitor',
  BulkActions = 'bulk_actions',
  Rdi = 'rdi',
  RedisEnterprise = 'redis_enterprise',
  Tag = 'tag',
  Notification = 'notification',
  Audit = 'audit',
}

export enum PermissionAction {
  View = 'view',
  Edit = 'edit',
  Connect = 'connect',
  Create = 'create',
  Delete = 'delete',
  Test = 'test',
  Export = 'export',
  Import = 'import',
  Execute = 'execute',
  Publish = 'publish',
  Start = 'start',
  Stop = 'stop',
  Download = 'download',
  Deploy = 'deploy',
  Discover = 'discover',
  Query = 'query',
  Rebuild = 'rebuild',
  Explain = 'explain',
  Profile = 'profile',
  SaveQuery = 'save_query',
}

export interface TabPermission {
  resource: PermissionResource
  action: PermissionAction
}
