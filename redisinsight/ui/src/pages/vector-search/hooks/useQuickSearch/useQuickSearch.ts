import { useCallback, useState } from 'react'
import { useParams } from 'react-router-dom'

import { apiService } from 'uiSrc/services'
import { ApiEndpoints } from 'uiSrc/constants'
import { getUrl, isStatusSuccessful } from 'uiSrc/utils'

export interface QuickSearchDocument {
  key: string
  type?: string
  ttl?: number | null
  fields?: Array<{ name: string; type?: string; value: string }>
}

export interface QuickSearchResult {
  cursor: string
  scanned: number
  total: number
  truncated: boolean
  documents: QuickSearchDocument[]
}

export interface UseQuickSearchResult {
  run: (params: {
    pattern?: string
    valueQuery?: string
    count?: number
  }) => Promise<void>
  loading: boolean
  error: string
  result: QuickSearchResult | null
}

const EMPTY_RESULT: QuickSearchResult = {
  cursor: '0',
  scanned: 0,
  total: 0,
  truncated: false,
  documents: [],
}

/**
 * Ad-hoc "search keys and values without an index" via POST /search/scan.
 * Cheap enough to run on demand; repeated searches should use an index.
 */
export const useQuickSearch = (): UseQuickSearchResult => {
  const { instanceId } = useParams<{ instanceId: string }>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<QuickSearchResult | null>(null)

  const run = useCallback(
    async ({
      pattern,
      valueQuery,
      count,
    }: {
      pattern?: string
      valueQuery?: string
      count?: number
    }) => {
      if (!instanceId) return

      setLoading(true)
      setError('')
      try {
        const { data, status } = await apiService.post<QuickSearchResult>(
          getUrl(instanceId, ApiEndpoints.SEARCH_SCAN),
          {
            pattern: pattern || '*',
            valueQuery: valueQuery || undefined,
            valueMode: 'contains',
            count: count ?? 20,
            scanBudget: 10000,
          },
        )

        if (isStatusSuccessful(status)) {
          setResult(data)
        } else {
          setError('Search request failed')
        }
      } catch (err) {
        setError((err as Error)?.message || 'Could not run the ad-hoc search')
        setResult(EMPTY_RESULT)
      } finally {
        setLoading(false)
      }
    },
    [instanceId],
  )

  return { run, loading, error, result }
}
