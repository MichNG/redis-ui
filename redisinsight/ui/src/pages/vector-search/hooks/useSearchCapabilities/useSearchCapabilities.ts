import { useEffect } from 'react'
import { useAppDispatch, useAppSelector } from 'uiSrc/slices/hooks'
import {
  fetchSearchCapabilitiesAction,
  searchCapabilitiesSelector,
  SearchCapabilities,
} from 'uiSrc/slices/search/searchIndexes'
import { connectedInstanceSelector } from 'uiSrc/slices/instances/instances'

export interface UseSearchCapabilitiesResult {
  capabilities: SearchCapabilities | null
  loading: boolean
  error: string
}

export const useSearchCapabilities = (): UseSearchCapabilitiesResult => {
  const dispatch = useAppDispatch()
  const { id: instanceId } = useAppSelector(connectedInstanceSelector)
  const {
    data,
    loading,
    error,
    instanceId: loadedFor,
  } = useAppSelector(searchCapabilitiesSelector)

  // Fetch capabilities at most once per database. Without the `loadedFor`
  // guard every component that calls this hook re-dispatched on mount; because
  // the router gates on the shared `loading` flag, that re-dispatch unmounted
  // the whole search tree, remounted it, and dispatched again — an infinite
  // request loop (capabilities + indexes). Guarding by instance makes the fetch
  // idempotent while still refreshing when the selected database changes.
  useEffect(() => {
    if (!instanceId || loadedFor === instanceId) {
      return
    }
    dispatch(fetchSearchCapabilitiesAction())
  }, [dispatch, instanceId, loadedFor])

  return {
    capabilities: data ?? null,
    loading: loading ?? false,
    error: error ?? '',
  }
}
