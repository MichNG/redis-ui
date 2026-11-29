import { useCallback, useMemo } from 'react'
import { useParams } from 'react-router-dom'

import { useAppSelector } from 'uiSrc/slices/hooks'
import { connectedInstanceSelector } from 'uiSrc/slices/instances/instances'
import { AuthUser, PermissionTarget } from 'uiSrc/slices/interfaces'
import { tagScopeValues, allowedIndexesFor } from 'uiSrc/utils/permissions'
import { usePermissions } from './usePermissions'

/**
 * Permission target for the currently connected Redis instance.
 *
 * Every instance-scoped `can(...)` check must be evaluated against the same
 * `{ databaseId, databaseName, tags }` triple, otherwise a role scoped to
 * specific instances/tags would be evaluated inconsistently across the UI.
 * Centralising it here keeps the client mirror of the server scope matching
 * (`uiSrc/utils/permissions`) in one place.
 */
export const usePermissionTarget = (): PermissionTarget => {
  const { instanceId } = useParams<{ instanceId?: string }>()
  const connectedInstance = useAppSelector(connectedInstanceSelector)

  return useMemo(
    () => ({
      databaseId: connectedInstance?.id ?? instanceId,
      databaseName: connectedInstance?.name,
      tags: tagScopeValues(connectedInstance?.tags),
    }),
    [connectedInstance, instanceId],
  )
}

export interface UseInstancePermissions {
  /**
   * Raw permission check (see `usePermissions`). Prefer `canOnInstance` for
   * controls that act on the database the user currently has open.
   */
  can: (
    resource: string,
    action: string | string[],
    target?: PermissionTarget,
  ) => boolean
  /**
   * Permission check bound to the connected instance, optionally narrowed to a
   * single target value (a key name, a channel, a command...).
   */
  canOnInstance: (
    resource: string,
    action: string | string[],
    targetValue?: string,
  ) => boolean
  permissionTarget: PermissionTarget
  isRbacEnabled: boolean
  user: AuthUser | null
  /**
   * Logical DB indexes the caller may use on the connected instance for a
   * resource (`undefined` = unrestricted). Lets the DB-index selector offer
   * only indexes the server will accept.
   */
  allowedIndexes: (resource?: string) => number[] | undefined
}

/**
 * Convenience wrapper around `usePermissions` for controls on the open
 * database. Collapses the repeated
 * `can(resource, action, { databaseId, databaseName, tags })` pattern into a
 * single `canOnInstance(resource, action)` call.
 *
 * When RBAC is disabled (single-user mode) `can` always returns `true`, so
 * every gated control stays exactly as it is today.
 */
export const useInstancePermissions = (): UseInstancePermissions => {
  const { can, isRbacEnabled, user, permissions } = usePermissions()
  const permissionTarget = usePermissionTarget()

  const canOnInstance = useCallback(
    (resource: string, action: string | string[], targetValue?: string) =>
      can(resource, action, { ...permissionTarget, targetValue }),
    [can, permissionTarget],
  )

  const allowedIndexes = useCallback(
    (resource = 'browser') =>
      allowedIndexesFor(permissions, isRbacEnabled, resource, permissionTarget),
    [permissions, isRbacEnabled, permissionTarget],
  )

  return {
    can,
    canOnInstance,
    permissionTarget,
    isRbacEnabled,
    user,
    allowedIndexes,
  }
}
