import { useState, useEffect } from 'react'
import { useAppSelector } from 'uiSrc/slices/hooks'

import { connectedInstanceSelector } from 'uiSrc/slices/instances/instances'
import { apiService } from 'uiSrc/services'
import { ApiEndpoints } from 'uiSrc/constants'
import { getUrl, isStatusSuccessful } from 'uiSrc/utils'
import { SearchIndexSummary } from 'uiSrc/slices/search/searchIndexes'

import { IndexListRow } from '../../components/index-list/IndexList.types'
import { FieldTypes } from 'uiSrc/pages/browser/components/create-redisearch-index/constants'
import { useSearchCapabilities } from '../useSearchCapabilities'
import {
  fetchAllIndexesInfo,
  transformIndexListRows,
} from './useIndexListData.utils'

const transformSummaryRow = (index: SearchIndexSummary): IndexListRow => ({
  id: index.name,
  name: index.name,
  prefixes: index.prefixes ?? [],
  fieldTypes: (index.types ?? []) as FieldTypes[],
  numDocs: index.docs ?? 0,
  numRecords: index.records ?? 0,
  numTerms: index.terms ?? 0,
  numFields: index.fields ?? 0,
  engine: index.engine,
  status: index.status,
})

export interface UseIndexListDataResult {
  data: IndexListRow[]
  loading: boolean
}

/**
 * Hook for fetching index information for multiple indexes.
 * Multi-index counterpart of useIndexInfo — fetches info for all
 * provided index names in parallel and returns IndexListRow[].
 */
export const useIndexListData = (
  indexNames: string[],
): UseIndexListDataResult => {
  const [data, setData] = useState<IndexListRow[]>([])
  const [loading, setLoading] = useState(false)

  const connectedInstance = useAppSelector(connectedInstanceSelector)
  const instanceId = connectedInstance?.id
  const { capabilities } = useSearchCapabilities()
  const isNative = capabilities?.engine === 'native'

  const indexNamesKey = JSON.stringify(indexNames)

  useEffect(() => {
    const names: string[] = JSON.parse(indexNamesKey)

    if (!instanceId || (!isNative && names.length === 0)) {
      setData([])
      setLoading(false)
      return undefined
    }

    const controller = new AbortController()

    setLoading(true)

    if (isNative) {
      apiService
        .get<SearchIndexSummary[]>(
          getUrl(instanceId, ApiEndpoints.SEARCH_INDEXES),
          { signal: controller.signal },
        )
        .then(({ data, status }) => {
          if (controller.signal.aborted) return
          setData(
            isStatusSuccessful(status) ? data.map(transformSummaryRow) : [],
          )
          setLoading(false)
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setData([])
            setLoading(false)
          }
        })

      return () => controller.abort()
    }

    fetchAllIndexesInfo(instanceId, names, controller.signal).then(
      (results) => {
        if (controller.signal.aborted) return

        setData(transformIndexListRows(names, results))
        setLoading(false)
      },
    )

    return () => {
      controller.abort()
    }
  }, [instanceId, indexNamesKey, isNative])

  return { loading, data }
}
