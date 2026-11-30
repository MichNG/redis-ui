import { Injectable, Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { load as parseYaml } from 'js-yaml';
import config, { Config } from 'src/utils/config';
import { substituteEnvVars } from 'src/utils/env-substitution';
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
    this.policy = compilePolicy(
      this.applyBootstrapAdmins(this.resolveRawPolicy(rbacConfig)),
    );

    this.logger.log(
      `RBAC ${this.policy.enabled ? 'enabled' : 'disabled'} (roles: ${
        this.policy.roles.length
      }, groupClaim: ${this.policy.groupClaim}, failClosed: ${this.policy.failClosed})`,
    );
  }

  /**
   * Policy source is one of:
   *  - a YAML file (`RI_RBAC_CONFIG_FILE`; bare policy or an `rbac:` section),
   *  - a JSON file (`RI_RBAC_CONFIG_FILE`), or
   *  - an inline JSON document (`RI_RBAC_CONFIG`).
   *
   * After loading, `auth.bootstrapGlobalAdmins` (from `RI_AUTH_CONFIG_FILE`) is
   * folded in to seed the built-in `global_admin` role, as Feature Form does.
   */
  private resolveRawPolicy(
    rbacConfig: Config['rbac'],
  ): Partial<CompiledPolicy> {
    const file = rbacConfig?.configFile;
    if (file) {
      let parsed: any;
      try {
        const raw = readFileSync(file, 'utf8');
        // Expand `${...}` placeholders against the environment before parsing.
        const expanded = substituteEnvVars(raw, { source: file });
        parsed = /\.ya?ml$/i.test(file)
          ? parseYaml(expanded)
          : JSON.parse(expanded);
      } catch (error) {
        throw new Error(
          `RBAC configuration file "${file}" could not be read or parsed: ${
            (error as Error).message
          }`,
        );
      }
      // Accept either a bare policy or a document with an `rbac:` section.
      if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.rbac &&
        !parsed.roles
      ) {
        return parsed.rbac;
      }
      return parsed;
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

  /**
   * Feature Form: `auth.bootstrapGlobalAdmins` grants `global_admin` to the
   * listed principals at startup. Those subjects are seeded into the built-in
   * `global_admin` role (created with full permissions if it is absent).
   */
  private applyBootstrapAdmins(
    raw: Partial<CompiledPolicy> | undefined,
  ): Partial<CompiledPolicy> {
    const auth = config.get('auth') as Config['auth'];
    const admins = (auth as any)?.bootstrapGlobalAdmins as
      Array<{ principalType: string; principalID: string }> | undefined;

    if (!Array.isArray(admins) || admins.length === 0) {
      return raw ?? {};
    }

    const document: any = { ...(raw ?? {}) };
    document.roles = Array.isArray(document.roles) ? [...document.roles] : [];

    const index = document.roles.findIndex(
      (entry: any) => entry.name === 'global_admin',
    );
    let role: any;
    if (index >= 0) {
      role = {
        ...document.roles[index],
        subjects: Array.isArray(document.roles[index].subjects)
          ? [...document.roles[index].subjects]
          : [],
      };
      document.roles[index] = role;
    } else {
      role = {
        name: 'global_admin',
        scope: { databases: ['*'] },
        subjects: [],
        permissions: this.globalAdminPermissions(),
      };
      document.roles.push(role);
    }

    const seen = new Set(
      role.subjects.map((subject: any) => `${subject.type}:${subject.value}`),
    );

    for (const admin of admins) {
      const principalID = String(admin?.principalID ?? '').trim();
      if (!principalID) {
        throw new Error(
          'auth.bootstrapGlobalAdmins entries require a non-empty principalID',
        );
      }
      if (admin.principalType === 'service_account') {
        this.logger.warn(
          `bootstrapGlobalAdmins: service_account "${principalID}" is not supported by this fork; skipping`,
        );
        continue;
      }
      if (admin.principalType !== 'user' && admin.principalType !== 'group') {
        throw new Error(
          `auth.bootstrapGlobalAdmins: principalType must be user or group, got "${admin.principalType}"`,
        );
      }
      const key = `${admin.principalType}:${principalID}`;
      if (seen.has(key)) {
        continue;
      }
      role.subjects.push({
        provider: 'oidc',
        type: admin.principalType,
        value: principalID,
        match: 'exact',
      });
      seen.add(key);
    }

    if (role.subjects.length === 0) {
      throw new Error(
        'auth.bootstrapGlobalAdmins produced no usable subjects for global_admin',
      );
    }

    return document;
  }

  /** Every action of every resource — the fixed permission set of `global_admin`. */
  private globalAdminPermissions(): Array<{
    resource: RbacResource;
    actions: RbacAction[];
  }> {
    return (Object.keys(RBAC_RESOURCES) as RbacResource[]).map((resource) => ({
      resource,
      actions: ['ALL'] as RbacAction[],
    }));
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
    this.policy = compilePolicy(
      this.applyBootstrapAdmins(this.resolveRawPolicy(rbacConfig)),
    );
  }

  // --------------------------------------------------------------- decisions

  public evaluate(
    principal: Principal,
    context: AccessContext,
  ): EvaluationResult {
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

  public scopeMatches(
    scope: RbacScope | undefined,
    target?: AccessTarget,
  ): boolean {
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

  public effectivePermissions(
    principal: Principal | undefined,
  ): EffectivePermission[] {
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
