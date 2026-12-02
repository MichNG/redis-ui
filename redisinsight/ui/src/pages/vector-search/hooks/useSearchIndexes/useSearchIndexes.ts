import { useEffect } from 'react'
import { useAppDispatch, useAppSelector } from 'uiSrc/slices/hooks'
import {
  fetchSearchIndexesAction,
  searchIndexesSelector,
  SearchIndexSummary,
} from 'uiSrc/slices/search/searchIndexes'
import { connectedInstanceSelector } from 'uiSrc/slices/instances/instances'

export interface UseSearchIndexesResult {
  indexes: SearchIndexSummary[]
  loading: boolean
  error: string
}

export const useSearchIndexes = (): UseSearchIndexesResult => {
  const dispatch = useAppDispatch()
  const { id: instanceId } = useAppSelector(connectedInstanceSelector)
  const {
    data,
    loading,
    error,
    instanceId: loadedFor,
  } = useAppSelector(searchIndexesSelector)

  // Same idempotency guard as useSearchCapabilities: fetch once per database.
  useEffect(() => {
    if (!instanceId || loadedFor === instanceId) {
      return
    }
    dispatch(fetchSearchIndexesAction())
  }, [dispatch, instanceId, loadedFor])

  return { indexes: data ?? [], loading: loading ?? false, error: error ?? '' }
}
