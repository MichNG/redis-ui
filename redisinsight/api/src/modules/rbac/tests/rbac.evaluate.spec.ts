import {
  escapeRegExp,
  globToRegExp,
  normalizeGroupName,
  compilePolicy,
} from 'src/modules/rbac/rbac.policy';
import {
  effectivePermissionsOf,
  evaluateAccess,
  requiresTargetLookup,
  rolesOf,
  tagScopeValues,
} from 'src/modules/rbac/rbac.evaluate';
import { CompiledPolicy, Principal } from 'src/modules/rbac/models/rbac.models';

/**
 * Table-driven tests for the authorization engine.
 *
 * These fixtures are the canonical definition of the semantics: the frontend
 * permission mirror is expected to satisfy the same table, which is how
 * client/server drift is detected.
 */

const principal = (username: string, groups: string[]): Principal => ({
  username,
  groups,
});

const policyOf = (roles: unknown[]): CompiledPolicy =>
  compilePolicy({ enabled: true, failClosed: true, roles } as never);

describe('rbac.policy helpers', () => {
  describe('normalizeGroupName', () => {
    it('strips the leading slash Keycloak adds with full.path=true', () => {
      expect(normalizeGroupName('/ri-admin')).toBe('ri-admin');
    });

    it('keeps interior path separators because they carry scope', () => {
      expect(normalizeGroupName('/sentinel-alpha/ri-alpha-admin')).toBe(
        'sentinel-alpha/ri-alpha-admin',
      );
    });

    it('can lowercase when the IdP is case-inconsistent', () => {
      expect(normalizeGroupName('/RI-Admin', true, true)).toBe('ri-admin');
    });
  });

  describe('globToRegExp', () => {
    it('matches a trailing wildcard', () => {
      expect(globToRegExp('prod-*').test('prod-eu')).toBe(true);
      expect(globToRegExp('prod-*').test('staging-eu')).toBe(false);
    });

    it('matches a leading wildcard over a nested group path', () => {
      // The case that motivates `match: "glob"`: a nested Keycloak group.
      expect(globToRegExp('*/ri-admin').test('team-a/ri-admin')).toBe(true);
    });

    it('escapes regex metacharacters in the literal part', () => {
      expect(escapeRegExp('a.b+c')).toBe('a\\.b\\+c');
      expect(globToRegExp('a.b').test('axb')).toBe(false);
    });
  });
});

describe('compilePolicy validation (fail-fast at boot)', () => {
  const role = (over: Record<string, unknown>) => ({
    name: 'r',
    subjects: [{ provider: 'oidc', type: 'group', value: '/g' }],
    permissions: [{ resource: 'database', actions: ['view'] }],
    ...over,
  });

  it('expands ALL to every action of the resource', () => {
    const policy = policyOf([
      role({ permissions: [{ resource: 'database', actions: ['ALL'] }] }),
    ]);
    expect(policy.roles[0].permissions[0].actions).toEqual(
      expect.arrayContaining(['view', 'create', 'edit', 'delete', 'connect']),
    );
  });

  it('rejects an unknown resource', () => {
    expect(() =>
      policyOf([
        role({ permissions: [{ resource: 'nope', actions: ['view'] }] }),
      ]),
    ).toThrow(/unknown resource/i);
  });

  it('rejects an unknown action for a known resource', () => {
    expect(() =>
      policyOf([
        role({ permissions: [{ resource: 'database', actions: ['fly'] }] }),
      ]),
    ).toThrow(/unknown action/i);
  });

  it('rejects an unknown subject match mode', () => {
    expect(() =>
      policyOf([
        role({
          subjects: [
            { provider: 'oidc', type: 'group', value: '/g', match: 'fuzzy' },
          ],
        }),
      ]),
    ).toThrow(/subject\.match/);
  });

  it('rejects an uncompilable value regex', () => {
    expect(() =>
      policyOf([
        role({
          permissions: [
            { resource: 'browser', value: '([', actions: ['view'] },
          ],
        }),
      ]),
    ).toThrow(/invalid value regex/i);
  });

  it('rejects duplicate role names', () => {
    expect(() => policyOf([role({}), role({})])).toThrow(
      /duplicate role name/i,
    );
  });

  it('requires at least one subject and one permission', () => {
    expect(() => policyOf([role({ subjects: [] })])).toThrow(
      /at least one subject/,
    );
    expect(() => policyOf([role({ permissions: [] })])).toThrow(
      /at least one permission/,
    );
  });
});

describe('evaluateAccess', () => {
  it('allows everything when RBAC is disabled (legacy mode)', () => {
    const policy = compilePolicy({ enabled: false, roles: [] } as never);
    const result = evaluateAccess(policy, undefined, {
      resource: 'database',
      actions: ['delete'],
    });
    expect(result.allowed).toBe(true);
    expect(result.reason).toBe('rbac-disabled');
  });

  it('fails closed for an unknown principal', () => {
    const policy = policyOf([
      {
        name: 'admin',
        scope: { databases: ['*'] },
        subjects: [{ provider: 'oidc', type: 'group', value: '/ri-admin' }],
        permissions: [{ resource: 'database', actions: ['view'] }],
      },
    ]);
    const result = evaluateAccess(policy, undefined, {
      resource: 'database',
      actions: ['view'],
    });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('no-principal');
  });

  it('denies a principal that matches no role', () => {
    const policy = policyOf([
      {
        name: 'admin',
        scope: { databases: ['*'] },
        subjects: [{ provider: 'oidc', type: 'group', value: '/ri-admin' }],
        permissions: [{ resource: 'database', actions: ['view'] }],
      },
    ]);
    const result = evaluateAccess(policy, principal('erin', []), {
      resource: 'database',
      actions: ['view'],
    });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('no-role-for-principal');
  });

  describe('subject matching modes', () => {
    const policyFor = (match?: string, value = '/ri-admin') =>
      policyOf([
        {
          name: 'admin',
          scope: { databases: ['*'] },
          subjects: [{ provider: 'oidc', type: 'group', value, match }],
          permissions: [{ resource: 'database', actions: ['view'] }],
        },
      ]);

    it('exact: matches a full path claim', () => {
      const result = evaluateAccess(
        policyFor('exact'),
        principal('alice', ['/ri-admin']),
        {
          resource: 'database',
          actions: ['view'],
        },
      );
      expect(result.allowed).toBe(true);
    });

    it('exact: rejects a nested group whose leaf happens to match', () => {
      const result = evaluateAccess(
        policyFor('exact'),
        principal('dave', ['/other/ri-admin']),
        {
          resource: 'database',
          actions: ['view'],
        },
      );
      expect(result.allowed).toBe(false);
    });

    it('path: accepts the full path and the bare name', () => {
      // Keycloak emits the full group path when full.path=true.
      const full = policyFor('path', '/sentinel-alpha/ri-alpha-admin');
      expect(
        evaluateAccess(
          full,
          principal('dave', ['/sentinel-alpha/ri-alpha-admin']),
          {
            resource: 'database',
            actions: ['view'],
          },
        ).allowed,
      ).toBe(true);

      // The same grant can also be expressed with just the role segment.
      const bare = policyFor('path', 'ri-alpha-admin');
      expect(
        evaluateAccess(
          bare,
          principal('dave', ['/sentinel-alpha/ri-alpha-admin']),
          {
            resource: 'database',
            actions: ['view'],
          },
        ).allowed,
      ).toBe(true);
    });

    it('leaf: ignores the parent path entirely', () => {
      const result = evaluateAccess(
        policyFor('leaf', 'ri-admin'),
        principal('x', ['/any/parent/ri-admin']),
        { resource: 'database', actions: ['view'] },
      );
      expect(result.allowed).toBe(true);
    });

    it('glob: matches a nested path with a leading wildcard', () => {
      const result = evaluateAccess(
        policyFor('glob', '*/ri-admin'),
        principal('x', ['team-a/ri-admin']),
        { resource: 'database', actions: ['view'] },
      );
      expect(result.allowed).toBe(true);
    });

    it('regex: applies the raw pattern to the raw claim', () => {
      const result = evaluateAccess(
        policyFor('regex', '^/team-[ab]/'),
        principal('x', ['/team-a/ri-admin']),
        { resource: 'database', actions: ['view'] },
      );
      expect(result.allowed).toBe(true);
    });
  });

  describe('scope matching', () => {
    const scoped = (scope: Record<string, unknown>) =>
      policyOf([
        {
          name: 'scoped',
          scope,
          subjects: [{ provider: 'oidc', type: 'group', value: '/g' }],
          permissions: [{ resource: 'database', actions: ['view'] }],
        },
      ]);
    const who = principal('u', ['/g']);
    const ctx = (target: Record<string, unknown>) => ({
      resource: 'database' as const,
      actions: ['view'],
      target: target as never,
    });

    it('wildcard allows every instance', () => {
      expect(
        evaluateAccess(
          scoped({ databases: ['*'] }),
          who,
          ctx({ databaseName: 'anything' }),
        ).allowed,
      ).toBe(true);
    });

    it('matches an exact instance name (case-insensitively)', () => {
      expect(
        evaluateAccess(
          scoped({ databases: ['sentinel-alpha'] }),
          who,
          ctx({ databaseName: 'Sentinel-Alpha' }),
        ).allowed,
      ).toBe(true);
    });

    it('matches a glob instance name', () => {
      expect(
        evaluateAccess(
          scoped({ databases: ['prod-*'] }),
          who,
          ctx({ databaseName: 'prod-eu-1' }),
        ).allowed,
      ).toBe(true);
      expect(
        evaluateAccess(
          scoped({ databases: ['prod-*'] }),
          who,
          ctx({ databaseName: 'dev-eu-1' }),
        ).allowed,
      ).toBe(false);
    });

    it('matches a re: prefixed regex against the id or name', () => {
      expect(
        evaluateAccess(
          scoped({ databases: ['re:^sentinel-(alpha|beta)$'] }),
          who,
          ctx({ databaseName: 'sentinel-beta' }),
        ).allowed,
      ).toBe(true);
    });

    it('matches an exact instance id', () => {
      expect(
        evaluateAccess(
          scoped({ databases: ['abc-123'] }),
          who,
          ctx({ databaseId: 'abc-123' }),
        ).allowed,
      ).toBe(true);
    });

    it('matches by tag (the scalable primitive for a growing fleet)', () => {
      expect(
        evaluateAccess(
          scoped({ tags: ['production'] }),
          who,
          ctx({ tags: ['Production', 'eu'] }),
        ).allowed,
      ).toBe(true);
    });

    it('denies a different instance', () => {
      const result = evaluateAccess(
        scoped({ databases: ['sentinel-alpha'] }),
        who,
        ctx({ databaseName: 'sentinel-beta' }),
      );
      expect(result.allowed).toBe(false);
      expect(result.reason).toBe('no-permission-match');
    });

    it('ignoreScope: lets collection endpoints check the grant without a target', () => {
      const scopedToAlpha = policyOf([
        {
          name: 'workspace_admin',
          scope: { databases: ['sentinel-alpha'] },
          subjects: [{ provider: 'oidc', type: 'group', value: '/g' }],
          permissions: [{ resource: 'database', actions: ['view'] }],
        },
      ]);
      const subject = principal('u', ['/g']);

      // Without a concrete instance the scoped role cannot be evaluated...
      expect(
        evaluateAccess(scopedToAlpha, subject, {
          resource: 'database',
          actions: ['view'],
        }).allowed,
      ).toBe(false);

      // ...but a collection route may ask "could this principal see anything?"
      // and then filter the result set per item.
      expect(
        evaluateAccess(scopedToAlpha, subject, {
          resource: 'database',
          actions: ['view'],
          ignoreScope: true,
        }).allowed,
      ).toBe(true);
    });

    it('treats app_config as scope-exempt', () => {
      const result = evaluateAccess(
        scoped({ databases: ['sentinel-alpha'] }),
        who,
        {
          resource: 'app_config',
          actions: ['edit'],
          target: { databaseName: 'other' },
        },
      );
      // The role grants no app_config permission, so this is a permission
      // mismatch rather than a scope mismatch.
      expect(result.reason).toBe('no-permission-match');
    });
  });

  describe('action semantics (union of grants + containsAll)', () => {
    it('grants when a single permission covers all required actions', () => {
      const policy = policyOf([
        {
          name: 'r',
          scope: { databases: ['*'] },
          subjects: [{ provider: 'oidc', type: 'group', value: '/g' }],
          permissions: [{ resource: 'database', actions: ['view', 'edit'] }],
        },
      ]);
      expect(
        evaluateAccess(policy, principal('u', ['/g']), {
          resource: 'database',
          actions: ['view', 'edit'],
        }).allowed,
      ).toBe(true);
    });

    it('grants when two permissions jointly cover the required actions', () => {
      const policy = policyOf([
        {
          name: 'r',
          scope: { databases: ['*'] },
          subjects: [{ provider: 'oidc', type: 'group', value: '/g' }],
          permissions: [
            { resource: 'database', actions: ['view'] },
            { resource: 'database', actions: ['edit'] },
          ],
        },
      ]);
      expect(
        evaluateAccess(policy, principal('u', ['/g']), {
          resource: 'database',
          actions: ['view', 'edit'],
        }).allowed,
      ).toBe(true);
    });

    it('denies when one required action is missing', () => {
      const policy = policyOf([
        {
          name: 'r',
          scope: { databases: ['*'] },
          subjects: [{ provider: 'oidc', type: 'group', value: '/g' }],
          permissions: [{ resource: 'database', actions: ['view'] }],
        },
      ]);
      const result = evaluateAccess(policy, principal('u', ['/g']), {
        resource: 'database',
        actions: ['view', 'delete'],
      });
      expect(result.allowed).toBe(false);
      expect(result.reason).toBe('missing-required-action');
      expect(result.grantedActions).toEqual(['view']);
    });

    it('unions grants across two matching roles', () => {
      const policy = policyOf([
        {
          name: 'a',
          scope: { databases: ['*'] },
          subjects: [{ provider: 'oidc', type: 'group', value: '/g1' }],
          permissions: [{ resource: 'database', actions: ['view'] }],
        },
        {
          name: 'b',
          scope: { databases: ['*'] },
          subjects: [{ provider: 'oidc', type: 'group', value: '/g2' }],
          permissions: [{ resource: 'database', actions: ['delete'] }],
        },
      ]);
      const result = evaluateAccess(policy, principal('u', ['/g1', '/g2']), {
        resource: 'database',
        actions: ['view', 'delete'],
      });
      expect(result.allowed).toBe(true);
      expect(result.matchedRoles.sort()).toEqual(['a', 'b']);
    });
  });

  describe('value regex (full match, as in kafka-ui)', () => {
    const policy = policyOf([
      {
        name: 'r',
        scope: { databases: ['*'] },
        subjects: [{ provider: 'oidc', type: 'group', value: '/g' }],
        permissions: [
          { resource: 'browser', value: 'prod:.*', actions: ['view'] },
        ],
      },
    ]);
    const who = principal('u', ['/g']);

    it('matches a full value', () => {
      expect(
        evaluateAccess(policy, who, {
          resource: 'browser',
          actions: ['view'],
          value: 'prod:1',
        }).allowed,
      ).toBe(true);
    });

    it('does not match a partial value (anchored, unlike RegExp.test)', () => {
      expect(
        evaluateAccess(policy, who, {
          resource: 'browser',
          actions: ['view'],
          value: 'xprod:1',
        }).allowed,
      ).toBe(false);
    });

    it('applies no value restriction when the context has no value', () => {
      expect(
        evaluateAccess(policy, who, { resource: 'browser', actions: ['view'] })
          .allowed,
      ).toBe(true);
    });
  });
});

describe('tagScopeValues', () => {
  it('emits both the key and the key:value form', () => {
    expect(tagScopeValues([{ key: 'env', value: 'production' }])).toEqual([
      'env',
      'env:production',
    ]);
  });

  it('skips malformed tags and empty values', () => {
    expect(tagScopeValues([{ value: 'orphan' }, { key: 'env' }])).toEqual([
      'env',
    ]);
    expect(tagScopeValues(undefined)).toEqual([]);
  });
});

describe('frontend-mirror helpers', () => {
  const policy = policyOf([
    {
      name: 'viewer',
      scope: { databases: ['*'] },
      subjects: [{ provider: 'oidc', type: 'group', value: '/ri-viewer' }],
      permissions: [{ resource: 'database', actions: ['view', 'connect'] }],
    },
    {
      name: 'workspace_admin',
      scope: { databases: ['sentinel-alpha'] },
      subjects: [
        {
          provider: 'oidc',
          type: 'group',
          value: '/sentinel-alpha/ri-alpha-admin',
          match: 'path',
        },
      ],
      permissions: [{ resource: 'database', actions: ['ALL'] }],
    },
  ]);

  it('reports the roles of a principal', () => {
    expect(rolesOf(policy, principal('bob', ['/ri-viewer']))).toEqual([
      'viewer',
    ]);
    expect(rolesOf(policy, principal('erin', []))).toEqual([]);
  });

  it('reports effective permissions with their scope', () => {
    const permissions = effectivePermissionsOf(
      policy,
      principal('dave', ['/sentinel-alpha/ri-alpha-admin']),
    );
    expect(permissions).toHaveLength(1);
    expect(permissions[0].role).toBe('workspace_admin');
    expect(permissions[0].scope).toEqual({ databases: ['sentinel-alpha'] });
  });

  it('detects when a target lookup is required', () => {
    expect(requiresTargetLookup(policy)).toBe(true);
    expect(
      requiresTargetLookup(
        policyOf([
          {
            name: 'r',
            scope: { databases: ['*'] },
            subjects: [{ provider: 'oidc', type: 'group', value: '/g' }],
            permissions: [{ resource: 'database', actions: ['view'] }],
          },
        ]),
      ),
    ).toBe(false);
  });
});

describe('index scope (logical Redis DB allow-list)', () => {
  const policyOfIndexes = (indexes?: number[]) =>
    policyOf([
      {
        name: 'indexed',
        scope: { databases: ['*'], ...(indexes ? { indexes } : {}) },
        subjects: [{ provider: 'oidc', type: 'group', value: '/g' }],
        permissions: [{ resource: 'browser', actions: ['view'] }],
      },
    ]);
  const who = principal('u', ['/g']);
  const ctx = (index?: number) => ({
    resource: 'browser' as const,
    actions: ['view'],
    index,
  });

  it('allows an index on the allow-list', () => {
    expect(evaluateAccess(policyOfIndexes([0, 3]), who, ctx(0)).allowed).toBe(
      true,
    );
    expect(evaluateAccess(policyOfIndexes([0, 3]), who, ctx(3)).allowed).toBe(
      true,
    );
  });

  it('denies an index outside the allow-list', () => {
    const result = evaluateAccess(policyOfIndexes([0, 3]), who, ctx(5));
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('no-permission-match');
  });

  it('leaves the role unrestricted when it declares no indexes', () => {
    expect(evaluateAccess(policyOfIndexes(), who, ctx(15)).allowed).toBe(true);
  });

  it('applies no index filter when the request names no index', () => {
    expect(
      evaluateAccess(policyOfIndexes([0]), who, ctx(undefined)).allowed,
    ).toBe(true);
  });

  it('lets several roles jointly permit several indexes', () => {
    const policy = policyOf([
      {
        name: 'a',
        scope: { databases: ['*'], indexes: [0] },
        subjects: [{ provider: 'oidc', type: 'group', value: '/g1' }],
        permissions: [{ resource: 'browser', actions: ['view'] }],
      },
      {
        name: 'b',
        scope: { databases: ['*'], indexes: [3] },
        subjects: [{ provider: 'oidc', type: 'group', value: '/g2' }],
        permissions: [{ resource: 'browser', actions: ['view'] }],
      },
    ]);
    const both = principal('u', ['/g1', '/g2']);
    expect(evaluateAccess(policy, both, ctx(0)).allowed).toBe(true);
    expect(evaluateAccess(policy, both, ctx(3)).allowed).toBe(true);
    expect(evaluateAccess(policy, both, ctx(7)).allowed).toBe(false);
  });

  it('rejects a malformed indexes scope at boot', () => {
    expect(() => policyOfIndexes([-1])).toThrow(/non-negative integers/);
    expect(() =>
      policyOf([
        {
          name: 'bad',
          scope: { databases: ['*'], indexes: ['0' as unknown as number] },
          subjects: [{ provider: 'oidc', type: 'group', value: '/g' }],
          permissions: [{ resource: 'browser', actions: ['view'] }],
        },
      ]),
    ).toThrow(/non-negative integers/);
  });
});
