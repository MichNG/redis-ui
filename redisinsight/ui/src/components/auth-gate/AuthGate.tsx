import React, { ReactNode, useEffect } from 'react'
import { useAppSelector } from 'uiSrc/slices/hooks'
import { authSelector } from 'uiSrc/slices/auth/auth'
import { buildAuthLoginUrl } from 'uiSrc/constants/api'

/**
 * App-level authentication gate.
 *
 * Route-level guards are not sufficient on their own: some routes are
 * deliberately rendered outside `PrivateRoute` (the home page is available
 * before the user agreements are accepted), and `/api/auth/me` is a *public*
 * endpoint that answers `200 {user: null}` rather than 401 — so nothing in the
 * HTTP layer triggers a redirect for an anonymous caller.
 *
 * The consequence, observed in practice, was that after signing out the UI
 * remained fully usable and merely *looked* signed in. This gate closes that
 * hole: whenever OIDC is enabled and the identity probe has completed without
 * a user, the browser is sent to the IdP login endpoint regardless of route.
 *
 * In single-user mode `authEnabled` stays false and this component is inert.
 */
export const AuthGate = ({ children }: { children?: ReactNode }) => {
  const { authEnabled, authChecked, user } = useAppSelector(authSelector)

  const mustAuthenticate = authEnabled && authChecked && !user

  useEffect(() => {
    if (mustAuthenticate) {
      window.location.href = buildAuthLoginUrl()
    }
  }, [mustAuthenticate])

  if (mustAuthenticate) {
    // Nothing is rendered while the browser navigates, so no protected data
    // (or stale identity) is ever painted.
    return null
  }

  return <>{children}</>
}

export default AuthGate
