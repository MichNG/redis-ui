import { ApiEndpoints } from 'uiSrc/constants'
import { apiService } from 'uiSrc/services'
import { isStatusSuccessful } from 'uiSrc/utils'
import {
  AuthConfigResponse,
  AuthLogoutResponse,
  AuthMeResponse,
} from 'uiSrc/slices/interfaces/auth'

/**
 * Typed wrappers around the OIDC auth endpoints.
 *
 * They go through the shared `apiService` axios instance so the existing
 * request interceptors (window id, CSRF, db index) and the response
 * interceptors (401/403 handling) stay in one place. No generated
 * `api-client` code is touched.
 */

export async function getAuthConfig(): Promise<AuthConfigResponse | null> {
  const { data, status } = await apiService.get<AuthConfigResponse>(
    ApiEndpoints.AUTH_CONFIG,
  )

  return isStatusSuccessful(status) ? data : null
}

export async function getAuthMe(): Promise<AuthMeResponse | null> {
  const { data, status } = await apiService.get<AuthMeResponse>(
    ApiEndpoints.AUTH_ME,
  )

  return isStatusSuccessful(status) ? data : null
}

export async function logoutAuth(): Promise<AuthLogoutResponse | null> {
  const { data, status } = await apiService.post<AuthLogoutResponse>(
    ApiEndpoints.AUTH_LOGOUT,
  )

  return isStatusSuccessful(status) ? data : null
}
