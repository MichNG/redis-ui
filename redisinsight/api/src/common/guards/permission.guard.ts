import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import {
  REQUIRED_PERMISSIONS_KEY,
  RequiredPermission,
} from 'src/common/decorators/require-permission.decorator';
import { RbacService } from 'src/modules/rbac/rbac.service';
import { AccessTarget, Principal } from 'src/modules/rbac/models/rbac.models';
import { tagScopeValues } from 'src/modules/rbac/rbac.evaluate';
import { DatabaseService } from 'src/modules/database/database.service';
import { SessionMetadata } from 'src/common/models';
import { API_HEADER_DATABASE_INDEX } from 'src/common/constants/api';
import config, { Config } from 'src/utils/config';

/**
 * Global authorization gate.
 *
 * Reads `@RequirePermissions()` metadata and evaluates it against the RBAC
 * policy. Routes without metadata are not restricted by this guard -- the
 * visibility rules for list endpoints belong in the service layer, where the
 * entities (and therefore their names and tags) are actually loaded.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  private readonly logger = new Logger('PermissionGuard');

  constructor(
    private readonly reflector: Reflector,
    private readonly rbacService: RbacService,
    @Optional() private readonly databaseService?: DatabaseService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<RequiredPermission[]>(
      REQUIRED_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!required?.length || !this.rbacService.isEnabled) {
      return true;
    }

    if (context.getType() !== 'http') {
      return true;
    }

    const authConfig = config.get('auth') as Config['auth'];
    if (authConfig?.mode !== 'oidc') {
      // RBAC without an authenticated identity cannot be evaluated; the
      // single-user mode is an explicit, documented bypass.
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const principal = request.res?.locals?.user as Principal | undefined;

    if (!principal) {
      throw new UnauthorizedException('Authentication required');
    }

    const target = await this.resolveTarget(request, principal);
    const index = this.resolveIndex(request);

    for (const permission of required) {
      const accessContext = {
        resource: permission.resource,
        actions: permission.actions,
        target,
        value:
          permission.value ?? this.resolveValue(request, permission.valueFrom),
        ignoreScope: permission.ignoreScope === true,
        index,
      };

      const result = this.rbacService.evaluate(principal, accessContext);

      if (!result.allowed) {
        this.rbacService.recordDeny(principal, accessContext, result);
        throw new ForbiddenException(
          `Access denied: ${permission.resource}.${permission.actions.join(
            '|',
          )} is not granted for this identity`,
        );
      }
    }

    return true;
  }

  /**
   * Logical DB index the request targets.
   *
   * The UI sends it as the `ri-db-index` header (the same header `ClientMetadata`
   * uses to select the keyspace), so index-level scope can be enforced without
   * any change to how requests are built.
   */
  private resolveIndex(request: Request): number | undefined {
    const raw = request.headers?.[API_HEADER_DATABASE_INDEX];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    const index = Number(value);
    return Number.isInteger(index) && index >= 0 ? index : undefined;
  }

  /**
   * Resolves a value target from the request via a dotted path.
   *
   * Guards run after the body-parser middleware, so `body.*` is available even
   * though the guard executes before the handler — which matters because Redis
   * key names live in the request body for most browser endpoints, not in the
   * URL.
   */
  private resolveValue(request: Request, source?: string): string | undefined {
    if (!source) {
      return undefined;
    }

    const [scope, ...rest] = source.split('.');
    const field = rest.join('.');
    if (!field) {
      return undefined;
    }

    const roots: Record<string, unknown> = {
      params: request.params,
      body: request.body,
      query: request.query,
    };

    const root = roots[scope];
    if (root === undefined || root === null) {
      return undefined;
    }

    const value = field
      .split('.')
      .reduce<unknown>(
        (acc, key) =>
          acc === undefined || acc === null
            ? undefined
            : (acc as Record<string, unknown>)[key],
        root,
      );

    return typeof value === 'string' ? value : undefined;
  }

  /**
   * Best-effort resolution of the acted-upon Redis instance.
   *
   * The id is free (route param). Name/tags need a lookup, which is only
   * performed when the loaded policy actually contains name- or tag-based
   * scopes -- see `RbacService.requiresTargetLookup`.
   */
  private async resolveTarget(
    request: Request,
    _principal: Principal,
  ): Promise<AccessTarget | undefined> {
    const params = request.params ?? {};
    const databaseId =
      (params.dbInstance as string) || (params.id as string) || undefined;

    if (!databaseId) {
      return undefined;
    }

    const target: AccessTarget = { databaseId };

    if (!this.rbacService.requiresTargetLookup || !this.databaseService) {
      return target;
    }

    try {
      const sessionMetadata = (request.res?.locals?.session?.data ??
        {}) as unknown as SessionMetadata;
      const database = await this.databaseService.get(
        sessionMetadata,
        databaseId,
      );
      if (database) {
        target.databaseName = database.name;
        target.tags = tagScopeValues(database.tags);
      }
    } catch (error) {
      // A missing/unreadable instance is not an authorization failure; the
      // controller will produce the appropriate 404. Fall back to id-only.
      this.logger.debug(
        `Could not resolve database "${databaseId}" for scope evaluation: ${
          (error as Error).message
        }`,
      );
    }

    return target;
  }
}
