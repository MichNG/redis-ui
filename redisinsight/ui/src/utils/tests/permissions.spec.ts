import { hasPermission, fullMatch } from 'uiSrc/utils/permissions'
import { AuthPermission } from 'uiSrc/slices/interfaces/auth'

const buildPermission = (
  overrides: Partial<AuthPermission> = {},
): AuthPermission => ({
  resource: 'database',
  actions: ['view'],
  scope: {},
  role: 'ri-admin',
  ...overrides,
})

describe('permissions util (client mirror of the server evaluation)', () => {
  describe('hasPermission', () => {
    it('allows everything when RBAC is disabled', () => {
      expect(hasPermission([], false, 'database', 'view')).toBe(true)
      expect(
        hasPermission(undefined, false, 'browser', 'delete', {
          databaseId: 'any',
        }),
      ).toBe(true)
    })

    it('denies when RBAC is enabled but there are no permissions', () => {
      expect(hasPermission([], true, 'database', 'view')).toBe(false)
      expect(hasPermission(undefined, true, 'database', 'view')).toBe(false)
    })

    it('denies a resource/action without a matching grant', () => {
      const permissions = [buildPermission()]

      expect(hasPermission(permissions, true, 'database', 'delete')).toBe(false)
      expect(hasPermission(permissions, true, 'workbench', 'view')).toBe(false)
    })

    it('grants through the "*" scope', () => {
      const permissions = [
        buildPermission({ scope: { databases: ['*'] } }),
      ]

      expect(
        hasPermission(permissions, true, 'database', 'view', {
          databaseId: 'f4f9b1e0-0000-0000-0000-000000000000',
          databaseName: 'anything',
        }),
      ).toBe(true)
    })

    it('grants on an exact database id', () => {
      const permissions = [
        buildPermission({ scope: { databases: ['db-id-1'] } }),
      ]

      expect(
        hasPermission(permissions, true, 'database', 'view', {
          databaseId: 'db-id-1',
        }),
      ).toBe(true)
      expect(
        hasPermission(permissions, true, 'database', 'view', {
          databaseId: 'db-id-2',
        }),
      ).toBe(false)
    })

    it('grants on a glob database name (case-insensitive)', () => {
      const permissions = [
        buildPermission({ scope: { databases: ['prod-*'] } }),
      ]

      expect(
        hasPermission(permissions, true, 'database', 'view', {
          databaseName: 'Prod-01',
        }),
      ).toBe(true)
      expect(
        hasPermission(permissions, true, 'database', 'view', {
          databaseName: 'staging-01',
        }),
      ).toBe(false)
    })

    it('grants on a "re:" regex scope entry', () => {
      const permissions = [
        buildPermission({
          scope: { databases: ['re:^sentinel-(alpha|beta)$'] },
        }),
      ]

      expect(
        hasPermission(permissions, true, 'database', 'view', {
          databaseName: 'sentinel-alpha',
        }),
      ).toBe(true)
      expect(
        hasPermission(permissions, true, 'database', 'view', {
          databaseName: 'sentinel-gamma',
        }),
      ).toBe(false)
    })

    it('grants when a scope tag intersects the target tags (case-insensitive)', () => {
      const permissions = [
        buildPermission({ scope: { tags: ['Environment:Production'] } }),
      ]

      expect(
        hasPermission(permissions, true, 'database', 'view', {
          databaseId: 'unrelated',
          databaseName: 'unrelated',
          tags: ['environment:production'],
        }),
      ).toBe(true)
      expect(
        hasPermission(permissions, true, 'database', 'view', {
          databaseId: 'unrelated',
          tags: ['environment:staging'],
        }),
      ).toBe(false)
    })

    it('requires every action (containsAll) across the union of grants', () => {
      const permissions = [
        buildPermission({ actions: ['view'] }),
        buildPermission({ actions: ['connect'], scope: { databases: ['*'] } }),
      ]

      expect(
        hasPermission(permissions, true, 'database', ['view', 'connect']),
      ).toBe(true)
      expect(
        hasPermission(permissions, true, 'database', [
          'view',
          'connect',
          'delete',
        ]),
      ).toBe(false)
    })

    it('exempts app_config from scope matching', () => {
      const permissions = [
        buildPermission({
          resource: 'app_config',
          actions: ['view'],
          scope: { databases: ['some-db'] },
        }),
      ]

      expect(
        hasPermission(permissions, true, 'app_config', 'view', {
          databaseId: 'another-db',
        }),
      ).toBe(true)
    })

    it('applies full-match semantics to a permission value', () => {
      const permissions = [
        buildPermission({
          resource: 'browser',
          actions: ['view'],
          value: 'user:.*',
          scope: { databases: ['*'] },
        }),
      ]

      expect(
        hasPermission(permissions, true, 'browser', 'view', {
          targetValue: 'user:1',
        }),
      ).toBe(true)
      expect(
        hasPermission(permissions, true, 'browser', 'view', {
          targetValue: 'admin:1',
        }),
      ).toBe(false)
    })
  })

  describe('fullMatch', () => {
    it('requires the whole value to match', () => {
      expect(fullMatch('prod-.*', 'prod-1')).toBe(true)
      expect(fullMatch('prod', 'prod-1')).toBe(false)
    })

    it('does not throw on an invalid pattern', () => {
      expect(fullMatch('(', 'anything')).toBe(false)
    })
  })
})
