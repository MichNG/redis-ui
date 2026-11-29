import { createSlice, PayloadAction } from '@reduxjs/toolkit'
import { AxiosError } from 'axios'

import { getApiErrorMessage } from 'uiSrc/utils'
import {
  getAuthConfig,
  getAuthMe,
  logoutAuth,
} from 'uiSrc/services/auth/authService'
import { AuthConfigResponse, AuthMeResponse, StateAuth } from '../interfaces'
import { AppDispatch, RootState } from '../store'

export const initialState: StateAuth = {
  authEnabled: false,
  rbacEnabled: false,
  user: null,
  permissions: [],
  loading: false,
  error: '',
  authChecked: false,
}

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    setAuthInitialState: () => initialState,
    loadAuthConfig: (state) => {
      state.loading = true
      state.error = ''
    },
    loadAuthConfigSuccess: (
      state,
      { payload }: PayloadAction<AuthConfigResponse>,
    ) => {
      state.loading = false
      state.authEnabled = payload.authEnabled
      state.rbacEnabled = payload.rbacEnabled
      state.error = ''
    },
    loadAuthConfigFailure: (state, { payload }: PayloadAction<string>) => {
      state.loading = false
      state.error = payload
    },
    loadAuthMe: (state) => {
      state.loading = true
      state.error = ''
    },
    loadAuthMeSuccess: (state, { payload }: PayloadAction<AuthMeResponse>) => {
      state.loading = false
      state.authEnabled = payload.authEnabled
      state.rbacEnabled = payload.rbacEnabled
      state.user = payload.user
      state.permissions = payload.permissions ?? []
      state.error = ''
      state.authChecked = true
    },
    loadAuthMeFailure: (state, { payload }: PayloadAction<string>) => {
      state.loading = false
      state.error = payload
      state.user = null
      state.permissions = []
      state.authChecked = true
    },
    /**
     * The server session has ended.
     *
     * `authEnabled` is intentionally NOT reset: the app still knows it is an
     * OIDC deployment, so the gate must send the browser to the login page
     * instead of rendering a UI that merely *looks* signed in.
     */
    authLogoutSuccess: (state) => {
      state.loading = false
      state.error = ''
      state.user = null
      state.permissions = []
      state.authChecked = true
    },
    authLogout: (state) => {
      state.loading = true
    },
    authLogoutFailure: (state, { payload }: PayloadAction<string>) => {
      state.loading = false
      state.error = payload
    },
  },
})

export const {
  setAuthInitialState,
  loadAuthConfig,
  loadAuthConfigSuccess,
  loadAuthConfigFailure,
  loadAuthMe,
  loadAuthMeSuccess,
  loadAuthMeFailure,
  authLogout,
  authLogoutSuccess,
  authLogoutFailure,
} = authSlice.actions

// Selectors
export const authSelector = (state: RootState) => state.auth
export const isAuthEnabledSelector = (state: RootState) =>
  state.auth.authEnabled
export const isRbacEnabledSelector = (state: RootState) =>
  state.auth.rbacEnabled
export const authUserSelector = (state: RootState) => state.auth.user
export const authPermissionsSelector = (state: RootState) =>
  state.auth.permissions

// The reducer
export default authSlice.reducer

/**
 * Fetch the public auth capability probe (`GET /api/auth/config`).
 *
 * Never throws: bootstrap must not fail when auth is misconfigured on the
 * backend; the failure is surfaced through the slice `error` instead.
 */
export function fetchAuthConfig(
  onSuccessAction?: (data: AuthConfigResponse) => void,
  onFailAction?: () => void,
) {
  return async (dispatch: AppDispatch) => {
    dispatch(loadAuthConfig())

    try {
      const data = await getAuthConfig()

      if (data) {
        dispatch(loadAuthConfigSuccess(data))
        onSuccessAction?.(data)
        return
      }

      dispatch(loadAuthConfigFailure('Failed to fetch auth config'))
      onFailAction?.()
    } catch (error) {
      dispatch(loadAuthConfigFailure(getApiErrorMessage(error as AxiosError)))
      onFailAction?.()
    }
  }
}

/**
 * Fetch the current identity and effective permissions (`GET /api/auth/me`).
 *
 * In OIDC mode an unauthenticated call returns 401, which the `apiService`
 * interceptor turns into the redirect to the IdP login endpoint.
 */
export function fetchAuthMe(
  onSuccessAction?: (data: AuthMeResponse) => void,
  onFailAction?: () => void,
) {
  return async (dispatch: AppDispatch) => {
    dispatch(loadAuthMe())

    try {
      const data = await getAuthMe()

      if (data) {
        dispatch(loadAuthMeSuccess(data))
        onSuccessAction?.(data)
        return
      }

      dispatch(loadAuthMeFailure('Failed to fetch auth profile'))
      onFailAction?.()
    } catch (error) {
      dispatch(loadAuthMeFailure(getApiErrorMessage(error as AxiosError)))
      onFailAction?.()
    }
  }
}

/**
 * End the server session (`POST /api/auth/logout`), clear the local auth state
 * and hand the IdP logout URL back to the caller so the browser can be sent
 * there (a full page load).
 *
 * On success the state is marked as *checked with no user*, which makes the
 * app-level gate send the browser to the login page even if the IdP redirect
 * never happens — the UI must never render as if a session still existed.
 */
export function logoutAuthAction(
  onCompleteAction?: (logoutUrl: string | null) => void,
) {
  return async (dispatch: AppDispatch) => {
    dispatch(authLogout())

    try {
      const data = await logoutAuth()
      dispatch(authLogoutSuccess())
      onCompleteAction?.(data?.logoutUrl ?? null)
    } catch (error) {
      dispatch(authLogoutFailure(getApiErrorMessage(error as AxiosError)))
      // The session may or may not still be alive; drop the local identity
      // regardless and let the gate re-authenticate from scratch.
      dispatch(authLogoutSuccess())
      onCompleteAction?.(null)
    }
  }
}
