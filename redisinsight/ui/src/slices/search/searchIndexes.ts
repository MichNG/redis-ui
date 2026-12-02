import { AxiosError } from 'axios'
import { createSlice, PayloadAction } from '@reduxjs/toolkit'

import { apiService } from 'uiSrc/services'
import { ApiEndpoints } from 'uiSrc/constants'
import { getApiErrorMessage, getUrl, isStatusSuccessful } from 'uiSrc/utils'
import { addErrorNotification } from '../app/notifications'
import { AppDispatch, RootState } from '../store'

export type SearchEngineKind = 'rqe' | 'native'

export interface SearchCapabilities {
  engine: SearchEngineKind
  version?: string
  supports: Record<string, boolean>
  limits: {
    maxResults: number
    maxScanKeys: number
    maxIndexDocs: number
    maxValueBytes: number
  }
}

export interface SearchIndexSummary {
  name: string
  prefixes: string[]
  types: string[]
  docs: number
  records: number
  terms: number
  fields: number
  engine: SearchEngineKind
  status: 'ready' | 'building' | 'stale' | 'error'
}

export interface SearchIndexDetails extends SearchIndexSummary {
  keyType: string
  lastError?: string
  progress?: number
  createdAt?: string
  schema?: Array<{ name: string; type: string }>
}

export interface CreateSearchIndexPayload {
  name: string
  prefixes?: string[]
  keyType?: string
  schema?: Array<{ name: string; type: string }>
}

interface AsyncState<T> {
  loading: boolean
  error: string
  data: T
  /**
   * Which database instance the loaded `data` belongs to.
   *
   * Capabilities and the index list are per-database, but the slice is global.
   * Tracking the instance id lets the hooks (a) fetch only once per instance
   * instead of on every mount — the request loop fix — and (b) avoid showing
   * one database's capabilities while another is selected.
   */
  instanceId: string | null
}

export interface StateSearchIndexes {
  capabilities: AsyncState<SearchCapabilities | null>
  indexes: AsyncState<SearchIndexSummary[]>
}

export const initialState: StateSearchIndexes = {
  capabilities: { loading: false, error: '', data: null, instanceId: null },
  indexes: { loading: false, error: '', data: [], instanceId: null },
}

const searchIndexesSlice = createSlice({
  name: 'searchIndexes',
  initialState,
  reducers: {
    loadCapabilities: (
      state,
      { payload }: PayloadAction<string | null | undefined>,
    ) => {
      const instanceId = payload ?? null
      // Switching databases invalidates the previously loaded capabilities.
      if (state.capabilities.instanceId !== instanceId) {
        state.capabilities.data = null
      }
      state.capabilities.instanceId = instanceId
      state.capabilities.loading = true
      state.capabilities.error = ''
    },
    loadCapabilitiesSuccess: (
      state,
      { payload }: PayloadAction<SearchCapabilities>,
    ) => {
      state.capabilities.loading = false
      state.capabilities.data = payload
    },
    loadCapabilitiesFailure: (state, { payload }: PayloadAction<string>) => {
      state.capabilities.loading = false
      state.capabilities.error = payload
    },
    loadIndexes: (
      state,
      { payload }: PayloadAction<string | null | undefined>,
    ) => {
      const instanceId = payload ?? null
      if (state.indexes.instanceId !== instanceId) {
        state.indexes.data = []
      }
      state.indexes.instanceId = instanceId
      state.indexes.loading = true
      state.indexes.error = ''
    },
    loadIndexesSuccess: (
      state,
      { payload }: PayloadAction<SearchIndexSummary[]>,
    ) => {
      state.indexes.loading = false
      state.indexes.data = payload
    },
    loadIndexesFailure: (state, { payload }: PayloadAction<string>) => {
      state.indexes.loading = false
      state.indexes.error = payload
    },
  },
})

export const searchCapabilitiesSelector = (state: RootState) =>
  state.search?.indexes?.capabilities ?? initialState.capabilities
export const searchIndexesSelector = (state: RootState) =>
  state.search?.indexes?.indexes ?? initialState.indexes

export const {
  loadCapabilities,
  loadCapabilitiesSuccess,
  loadCapabilitiesFailure,
  loadIndexes,
  loadIndexesSuccess,
  loadIndexesFailure,
} = searchIndexesSlice.actions

export default searchIndexesSlice.reducer

export function fetchSearchCapabilitiesAction(
  onSuccess?: (value: SearchCapabilities) => void,
  onFailed?: () => void,
) {
  return async (dispatch: AppDispatch, stateInit: () => RootState) => {
    try {
      const state = stateInit()
      const instanceId = state.connections.instances.connectedInstance?.id
      if (!instanceId) {
        dispatch(loadCapabilitiesFailure('No database selected'))
        return
      }

      // Records which instance the result belongs to (see AsyncState.instanceId).
      dispatch(loadCapabilities(instanceId))

      const { data, status } = await apiService.get<SearchCapabilities>(
        getUrl(instanceId, ApiEndpoints.SEARCH_CAPABILITIES),
      )

      if (isStatusSuccessful(status)) {
        dispatch(loadCapabilitiesSuccess(data))
        onSuccess?.(data)
      }
    } catch (_err) {
      const error = _err as AxiosError
      const errorMessage = getApiErrorMessage(error)
      dispatch(loadCapabilitiesFailure(errorMessage))
      onFailed?.()
    }
  }
}

export function fetchSearchIndexesAction(
  onSuccess?: (value: SearchIndexSummary[]) => void,
  onFailed?: () => void,
) {
  return async (dispatch: AppDispatch, stateInit: () => RootState) => {
    try {
      const state = stateInit()
      const instanceId = state.connections.instances.connectedInstance?.id
      if (!instanceId) {
        dispatch(loadIndexesFailure('No database selected'))
        return
      }

      dispatch(loadIndexes(instanceId))

      const { data, status } = await apiService.get<SearchIndexSummary[]>(
        getUrl(instanceId, ApiEndpoints.SEARCH_INDEXES),
      )

      if (isStatusSuccessful(status)) {
        dispatch(loadIndexesSuccess(data))
        onSuccess?.(data)
      }
    } catch (_err) {
      const error = _err as AxiosError
      const errorMessage = getApiErrorMessage(error)
      dispatch(loadIndexesFailure(errorMessage))
      onFailed?.()
    }
  }
}

export function createSearchIndexAction(
  dto: CreateSearchIndexPayload,
  onSuccess?: (value: SearchIndexDetails) => void,
  onFailed?: () => void,
) {
  return async (dispatch: AppDispatch, stateInit: () => RootState) => {
    try {
      const state = stateInit()
      const instanceId = state.connections.instances.connectedInstance?.id
      if (!instanceId) {
        return
      }

      const { data, status } = await apiService.post<SearchIndexDetails>(
        getUrl(instanceId, ApiEndpoints.SEARCH_INDEXES),
        dto,
      )

      if (isStatusSuccessful(status)) {
        dispatch(fetchSearchIndexesAction())
        onSuccess?.(data)
      }
    } catch (_err) {
      const error = _err as AxiosError
      dispatch(addErrorNotification(error))
      onFailed?.()
    }
  }
}

export function deleteSearchIndexAction(
  indexName: string,
  onSuccess?: () => Promise<void> | void,
  onFailed?: () => void,
) {
  return async (dispatch: AppDispatch, stateInit: () => RootState) => {
    try {
      const state = stateInit()
      const instanceId = state.connections.instances.connectedInstance?.id
      if (!instanceId) {
        return
      }

      const { status } = await apiService.delete(
        getUrl(
          instanceId,
          ApiEndpoints.SEARCH_INDEXES,
          encodeURIComponent(indexName),
        ),
      )

      if (isStatusSuccessful(status)) {
        dispatch(fetchSearchIndexesAction())
        await onSuccess?.()
      }
    } catch (_err) {
      const error = _err as AxiosError
      dispatch(addErrorNotification(error))
      onFailed?.()
    }
  }
}

export function rebuildSearchIndexAction(
  indexName: string,
  onSuccess?: (value: SearchIndexDetails) => void,
  onFailed?: () => void,
) {
  return async (dispatch: AppDispatch, stateInit: () => RootState) => {
    try {
      const state = stateInit()
      const instanceId = state.connections.instances.connectedInstance?.id
      if (!instanceId) {
        return
      }

      const { data, status } = await apiService.post<SearchIndexDetails>(
        getUrl(
          instanceId,
          ApiEndpoints.SEARCH_INDEXES,
          encodeURIComponent(indexName),
          'rebuild',
        ),
      )

      if (isStatusSuccessful(status)) {
        dispatch(fetchSearchIndexesAction())
        onSuccess?.(data)
      }
    } catch (_err) {
      const error = _err as AxiosError
      dispatch(addErrorNotification(error))
      onFailed?.()
    }
  }
}
