import { Injectable, Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import config, { Config } from 'src/utils/config';
import {
  RBAC_DENY_AUDIT_LIMIT,
  RBAC_RESOURCES,
  RbacAction,
  RbacResource,
} from 'src/modules/rbac/rbac.constants';
import { compilePolicy } from 'src/modules/rbac/rbac.policy';
import {
  EvaluationResult,
  effectivePermissionsOf,
  evaluateAccess,
  requiresTargetLookup,
  rolesOf,
  scopeMatches,
  subjectMatches,
} from 'src/modules/rbac/rbac.evaluate';
import {
  AccessContext,
  AccessTarget,
  CompiledPolicy,
  EffectivePermission,
  Principal,
  RbacDenyEvent,
  RbacScope,
  RbacSubject,
} from 'src/modules/rbac/models/rbac.models';

export type { EvaluationResult };

/**
 * RBAC facade.
 *
 * Owns configuration, reload and audit; all decision logic lives in the pure
 * functions of `rbac.evaluate.ts` so it can be tested exhaustively without a
 * Nest runtime.
 */
@Injectable()
export class RbacService {
  private readonly logger = new Logger('RbacService');

  private policy: CompiledPolicy;

  private readonly denyEvents: RbacDenyEvent[] = [];

  constructor() {
    const rbacConfig = config.get('rbac') as Config['rbac'];
    this.policy = compilePolicy(this.resolveRawPolicy(rbacConfig));

    this.logger.log(
      `RBAC ${this.policy.enabled ? 'enabled' : 'disabled'} (roles: ${
        this.policy.roles.length
      }, groupClaim: ${this.policy.groupClaim}, failClosed: ${this.policy.failClosed})`,
    );
  }

  /**
   * Policy source is either an inline JSON document (`RI_RBAC_CONFIG`) or a file
   * (`RI_RBAC_CONFIG_FILE`). The file wins when both are present: it can be
   * updated without regenerating the deployment manifest.
   */
  private resolveRawPolicy(rbacConfig: Config['rbac']): Partial<CompiledPolicy> {
    const file = rbacConfig?.configFile;
    if (file) {
      try {
        return JSON.parse(readFileSync(file, 'utf8'));
      } catch (error) {
        throw new Error(
          `RBAC configuration file "${file}" could not be read or parsed: ${
            (error as Error).message
          }`,
        );
      }
    }

    const inline = rbacConfig?.configInline;
    if (inline) {
      try {
        return typeof inline === 'string' ? JSON.parse(inline) : inline;
      } catch (error) {
        throw new Error(
          `RI_RBAC_CONFIG is not valid JSON: ${(error as Error).message}`,
        );
      }
    }

    return { enabled: rbacConfig?.enabled === true, roles: [] };
  }

  public get isEnabled(): boolean {
    return this.policy.enabled === true;
  }

  public getPolicy(): CompiledPolicy {
    return this.policy;
  }

  /** True when name/tag scopes are in play and the guard must resolve the entity. */
  public get requiresTargetLookup(): boolean {
    return requiresTargetLookup(this.policy);
  }

  /** Re-reads the policy from its configured source. Used on SIGHUP / in tests. */
  public reload(): void {
    const rbacConfig = config.get('rbac') as Config['rbac'];
    this.policy = compilePolicy(this.resolveRawPolicy(rbacConfig));
  }

  // --------------------------------------------------------------- decisions

  public evaluate(principal: Principal, context: AccessContext): EvaluationResult {
    return evaluateAccess(this.policy, principal, context);
  }

  public can(
    principal: Principal | undefined,
    resource: RbacResource,
    action: RbacAction,
    target?: AccessTarget,
    value?: string,
  ): boolean {
    return evaluateAccess(this.policy, principal, {
      resource,
      actions: [action],
      target,
      value,
    }).allowed;
  }

  public subjectMatches(subject: RbacSubject, principal: Principal): boolean {
    return subjectMatches(this.policy, subject, principal);
  }

  public scopeMatches(scope: RbacScope | undefined, target?: AccessTarget): boolean {
    return scopeMatches(scope, target);
  }

  /**
   * Visibility filter for list endpoints.
   *
   * Denying reads with a 403 while still listing everything is an information
   * leak; the RedisInsight equivalent of kafka-ui's `filterViewableTopics`.
   */
  public filterByViewAccess<T extends AccessTarget>(
    principal: Principal | undefined,
    items: T[],
    resource: RbacResource = 'database',
    action: RbacAction = 'view',
  ): T[] {
    if (!this.isEnabled) {
      return items;
    }
    if (!principal) {
      return [];
    }
    return items.filter((item) => this.can(principal, resource, action, item));
  }

  public effectivePermissions(principal: Principal | undefined): EffectivePermission[] {
    return effectivePermissionsOf(this.policy, principal);
  }

  public rolesFor(principal: Principal | undefined): string[] {
    return rolesOf(this.policy, principal);
  }

  /** Human-readable (resource -> allowed actions) matrix. */
  public describe(): Record<string, readonly string[]> {
    return RBAC_RESOURCES;
  }

  // ------------------------------------------------------------------- audit

  public recordDeny(
    principal: Principal | undefined,
    context: AccessContext,
    evaluation: EvaluationResult,
  ): void {
    const event: RbacDenyEvent = {
      at: new Date().toISOString(),
      username: principal?.username ?? '<anonymous>',
      groups: principal?.groups ?? [],
      resource: context.resource,
      requiredActions: context.actions,
      grantedActions: evaluation.grantedActions,
      target: context.target,
      value: context.value,
      reason: evaluation.reason,
    };

    this.denyEvents.push(event);
    if (this.denyEvents.length > RBAC_DENY_AUDIT_LIMIT) {
      this.denyEvents.shift();
    }

    this.logger.warn(
      `rbac.deny user=${event.username} resource=${event.resource} actions=[${event.requiredActions.join(
        ',',
      )}] target=${
        event.target?.databaseName ?? event.target?.databaseId ?? '-'
      } reason=${event.reason} roles=[${evaluation.matchedRoles.join(',')}]`,
    );
  }

  public getDenyEvents(): RbacDenyEvent[] {
    return [...this.denyEvents].reverse();
  }
}
