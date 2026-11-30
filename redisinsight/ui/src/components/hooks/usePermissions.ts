import { useCallback } from 'react'
import { useAppSelector } from 'uiSrc/slices/hooks'
import { authSelector } from 'uiSrc/slices/auth/auth'
import { hasPermission } from 'uiSrc/utils/permissions'
import {
  AuthPermission,
  AuthUser,
  PermissionTarget,
} from 'uiSrc/slices/interfaces'

export interface UsePermissions {
  can: (
    resource: string,
    action: string | string[],
    target?: PermissionTarget,
  ) => boolean
  isRbacEnabled: boolean
  user: AuthUser | null
  /** Raw effective grants from `GET /api/auth/me`, for scope-aware helpers. */
  permissions: AuthPermission[]
}

/**
 * Permission-aware UI helper.
 *
 * `can` mirrors the server evaluation exactly (see `uiSrc/utils/permissions`)
 * over the effective permission list returned by `GET /api/auth/me`. When RBAC
 * is disabled it always returns `true`, so single-user mode is unaffected.
 */
export const usePermissions = (): UsePermissions => {
  const { rbacEnabled, user, permissions } = useAppSelector(authSelector)

  const can = useCallback(
    (resource: string, action: string | string[], target?: PermissionTarget) =>
      hasPermission(permissions, rbacEnabled, resource, action, target),
    [permissions, rbacEnabled],
  )

  return { can, isRbacEnabled: rbacEnabled, user, permissions }
}
