import { useState, useEffect, useCallback, useRef } from 'react'
import { useAppSelector } from 'uiSrc/slices/hooks'

import { apiService } from 'uiSrc/services'
import { ApiEndpoints } from 'uiSrc/constants'
import { getUrl, isStatusSuccessful } from 'uiSrc/utils'
import { connectedInstanceSelector } from 'uiSrc/slices/instances/instances'
import { IndexInfoDto } from 'apiClient'
import { SearchIndexDetails } from 'uiSrc/slices/search/searchIndexes'
import { FieldTypes } from 'uiSrc/pages/browser/components/create-redisearch-index/constants'

import { useSearchCapabilities } from '../useSearchCapabilities'
import {
  IndexInfo,
  UseIndexInfoOptions,
  UseIndexInfoResult,
} from './useIndexInfo.types'
import { transformIndexInfo } from './useIndexInfo.utils'

const transformNativeIndexInfo = (data: SearchIndexDetails): IndexInfo => ({
  indexDefinition: {
    keyType: (data.keyType || 'any').toUpperCase(),
    prefixes: data.prefixes ?? [],
  },
  attributes: (data.schema ?? []).map((field) => ({
    identifier: field.name,
    attribute: field.name,
    type: field.type as FieldTypes,
  })),
  numDocs: data.docs ?? 0,
  maxDocId: 0,
  numRecords: data.records ?? 0,
  numTerms: data.terms ?? 0,
})

/**
 * Hook for fetching index information.
 *
 * @param options.indexName - Name of the index to fetch info for
 * @returns { indexInfo, loading, error, refetch }
 */
export const useIndexInfo = ({
  indexName,
}: UseIndexInfoOptions): UseIndexInfoResult => {
  const [indexInfo, setIndexInfo] = useState<IndexInfo | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Only selector needed - get instance ID for API URL
  const connectedInstance = useAppSelector(connectedInstanceSelector)
  const instanceId = connectedInstance?.id
  const { capabilities } = useSearchCapabilities()
  const engine = capabilities?.engine

  // Track the current fetch request to ignore stale responses
  const fetchIdRef = useRef(0)

  const fetchIndexInfo = useCallback(async () => {
    if (!instanceId) {
      return
    }

    // Increment fetch ID to invalidate any in-flight requests
    const currentFetchId = ++fetchIdRef.current

    setLoading(true)
    setError(null)

    try {
      if (engine === 'native') {
        const { data, status } = await apiService.get<SearchIndexDetails>(
          getUrl(
            instanceId,
            ApiEndpoints.SEARCH_INDEXES,
            encodeURIComponent(indexName),
          ),
        )

        if (currentFetchId !== fetchIdRef.current) {
          return
        }

        if (isStatusSuccessful(status)) {
          setIndexInfo(transformNativeIndexInfo(data))
        }
        return
      }

      const { data, status } = await apiService.post<IndexInfoDto>(
        getUrl(instanceId, ApiEndpoints.REDISEARCH_INFO),
        { index: indexName },
      )

      // Ignore response if a newer fetch has been initiated
      if (currentFetchId !== fetchIdRef.current) {
        return
      }

      if (isStatusSuccessful(status)) {
        setIndexInfo(transformIndexInfo(data))
      }
    } catch (err) {
      // Ignore error if a newer fetch has been initiated
      if (currentFetchId !== fetchIdRef.current) {
        return
      }
      setError('Failed to fetch index info')
    } finally {
      // Only update loading state if this is still the current fetch
      if (currentFetchId === fetchIdRef.current) {
        setLoading(false)
      }
    }
  }, [instanceId, indexName, engine])

  useEffect(() => {
    fetchIndexInfo()

    return () => {
      fetchIdRef.current++
    }
  }, [indexName, fetchIndexInfo])

  return { indexInfo, loading, error, refetch: fetchIndexInfo }
}
