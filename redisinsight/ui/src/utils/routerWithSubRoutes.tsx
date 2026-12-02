import React, { useEffect } from 'react'
import { Redirect, Route } from 'react-router-dom'
import { useAppSelector } from 'uiSrc/slices/hooks'
import { userSettingsSelector } from 'uiSrc/slices/user/user-settings'
import { appFeatureFlagsFeaturesSelector } from 'uiSrc/slices/app/features'
import { authSelector } from 'uiSrc/slices/auth/auth'
import { buildAuthLoginUrl } from 'uiSrc/constants/api'
import { IRoute, FeatureFlags, Pages } from 'uiSrc/constants'

/**
 * Full-page redirect to the IdP login endpoint.
 *
 * A full page load (instead of a router redirect) is required so the IdP
 * cookies are applied, and so the browser follows the backend 302 to the IdP.
 */
const AuthRedirect = ({ returnTo }: { returnTo: string }) => {
  useEffect(() => {
    window.location.href = buildAuthLoginUrl(returnTo)
  }, [returnTo])

  return null
}

const PrivateRoute = (route: IRoute) => {
  const { path, exact, routes, featureFlag, redirect } = route
  const { [featureFlag as FeatureFlags]: feature } = useAppSelector(
    appFeatureFlagsFeaturesSelector,
  )
  const { isShowConceptsPopup: haveToAcceptAgreements } =
    useAppSelector(userSettingsSelector)
  const { authEnabled, user } = useAppSelector(authSelector)

  return (
    <Route
      path={path}
      exact={exact}
      render={(props) => {
        // OIDC mode: an unauthenticated user must complete the IdP login before
        // any protected route renders. In single-user mode `authEnabled` is
        // false and the app behaves exactly as before.
        if (authEnabled && !user) {
          // Do not carry the current path across login: a different user must
          // not be dropped on the previous user's tab.
          return <AuthRedirect returnTo="/" />
        }

        if (redirect) {
          return (
            <Redirect
              to={{
                search: props.location.search,
                pathname: redirect(props?.match?.params),
              }}
            />
          )
        }

        if (haveToAcceptAgreements) {
          return <Redirect to="/" />
        }

        return feature?.flag === false ? (
          <Redirect to={Pages.notFound} />
        ) : (
          // pass the sub-routes down to keep nesting
          // @ts-ignore
          <route.component {...props} routes={routes} />
        )
      }}
    />
  )
}

const RouteWithSubRoutes = (route: IRoute) => {
  const { isAvailableWithoutAgreements, featureFlag, path, exact, routes } =
    route

  return !isAvailableWithoutAgreements || featureFlag ? (
    PrivateRoute(route)
  ) : (
    <Route
      path={path}
      exact={exact}
      render={(props) => (
        // pass the sub-routes down to keep nesting
        // @ts-ignore
        <route.component {...props} routes={routes} />
      )}
    />
  )
}

export default RouteWithSubRoutes
