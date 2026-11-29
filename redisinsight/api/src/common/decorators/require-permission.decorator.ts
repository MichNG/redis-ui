import { SetMetadata, applyDecorators } from '@nestjs/common';
import { RbacAction, RbacResource } from 'src/modules/rbac/rbac.constants';

export const REQUIRED_PERMISSIONS_KEY = 'ri:required-permissions';

export interface RequiredPermission {
  resource: RbacResource;
  actions: RbacAction[];
  /**
   * Optional value the permission's regex is matched against. When omitted the
   * guard derives it from the request (e.g. a key name or command) or passes
   * `undefined`, which means "no value restriction".
   */
  value?: string;
  /**
   * Collection endpoints should set this: the route has no single instance to
   * scope against, so the guard only checks that the principal could be
   * granted the action at all, and the handler narrows the result set per item.
   */
  ignoreScope?: boolean;
}

/**
 * Declares the permissions a route requires.
 *
 * Follows the repo's existing `@DatabaseManagement()` decorator shape
 * (`applyDecorators(...)`) so it is additive: annotating routes changes nothing
 * until the RBAC guard is active. Evaluation itself lives in the global
 * `PermissionGuard`; this decorator only carries metadata.
 *
 *   @RequirePermissions({ resource: 'database', actions: ['view'] })
 *   @Get(':id')
 */
export const RequirePermissions = (...permissions: RequiredPermission[]) =>
  applyDecorators(SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions));
