import React, { useCallback, useMemo, useState } from 'react'
import { useHistory, useParams } from 'react-router-dom'

import { EmptyButton } from 'uiSrc/components/base/forms/buttons'
import { Pages, BrowserStorageItem } from 'uiSrc/constants'
import { localStorageService } from 'uiSrc/services'
import { useAppDispatch } from 'uiSrc/slices/hooks'
import { changeSearchMode } from 'uiSrc/slices/browser/keys'
import { SearchMode } from 'uiSrc/slices/interfaces/keys'

import * as S from './NativeSearchResults.styles'

export interface NativeSearchField {
  name: string
  type?: string
  value: string
  truncated?: boolean
}

export interface NativeSearchDocument {
  key: string
  type?: string
  ttl?: number | null
  fields: NativeSearchField[]
}

export interface NativeSearchResult {
  total: number
  offset?: number
  limit?: number
  documents: NativeSearchDocument[]
  truncated?: boolean
  executionMs?: number
  warnings?: string[]
}

export interface NativeSearchResultsProps {
  result: NativeSearchResult | null
  error?: string | null
  query: string
  indexName: string
  processing?: boolean
  onSaveQuery?: () => void
}

/** Extracts searchable terms from an FT.SEARCH-like query for highlighting. */
export const extractTerms = (query: string): string[] => {
  const cleaned = (query ?? '')
    .replace(/FT\.SEARCH\s+\S+/i, ' ')
    .replace(/[(){}"[\]|]/g, ' ')
    .replace(/\b(?:AND|OR|NOT)\b/gi, ' ')

  const terms = cleaned
    .split(/\s+/)
    .map((token) =>
      token
        .replace(/^[-~@]?[^:]*:/, '')
        .replace(/^[-~]/, '')
        .trim()
        .toLowerCase(),
    )
    .filter((token) => token.length >= 2 && !/^\d+$/.test(token))

  return Array.from(new Set(terms))
}

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const NativeSearchResults = ({
  result,
  error,
  query,
  indexName,
  processing = false,
  onSaveQuery,
}: NativeSearchResultsProps) => {
  const [view, setView] = useState<'table' | 'text'>('table')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const dispatch = useAppDispatch()
  const history = useHistory()
  const { instanceId } = useParams<{ instanceId: string }>()

  const terms = useMemo(() => extractTerms(query), [query])

  const highlight = useCallback(
    (value: string): React.ReactNode => {
      if (!terms.length || !value) {
        return value
      }
      const matcher = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'ig')
      const termSet = new Set(terms)
      return value.split(matcher).map((part, index) =>
        termSet.has(part.toLowerCase()) ? (
          // eslint-disable-next-line react/no-array-index-key
          <mark key={index} data-testid="match-highlight">
            {part}
          </mark>
        ) : (
          // eslint-disable-next-line react/no-array-index-key
          <React.Fragment key={index}>{part}</React.Fragment>
        ),
      )
    },
    [terms],
  )

  const toggleRow = useCallback((key: string) => {
    setExpanded((previous) => ({ ...previous, [key]: !previous[key] }))
  }, [])

  const handleCopy = useCallback(async (key: string) => {
    try {
      await navigator.clipboard?.writeText(key)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey(null), 1500)
    } catch {
      // Clipboard may be unavailable (insecure context); silently ignore.
    }
  }, [])

  const handleOpenInBrowse = useCallback(
    (key: string) => {
      if (!instanceId) return
      localStorageService.set(
        BrowserStorageItem.browserSearchMode,
        SearchMode.Redisearch,
      )
      dispatch(changeSearchMode(SearchMode.Redisearch))
      const search = new URLSearchParams()
      search.set('browseIndex', indexName)
      search.set('browseKey', key)
      history.push({
        pathname: Pages.browser(instanceId),
        search: search.toString(),
      })
    },
    [dispatch, history, instanceId, indexName],
  )

  const documents = result?.documents ?? []

  return (
    <S.Container data-testid="native-search-results">
      <S.Toolbar>
        <S.Summary data-testid="native-search-summary">
          {result
            ? `Found ${result.total} document${result.total === 1 ? '' : 's'}${
                result.truncated ? ' · truncated' : ''
              }`
            : processing
              ? 'Searching…'
              : 'No results yet'}
        </S.Summary>
        <S.ToolbarActions>
          <EmptyButton
            data-testid="btn-results-table"
            onClick={() => setView('table')}
            disabled={view === 'table'}
          >
            Table
          </EmptyButton>
          <EmptyButton
            data-testid="btn-results-text"
            onClick={() => setView('text')}
            disabled={view === 'text'}
          >
            Text
          </EmptyButton>
          {onSaveQuery && (
            <EmptyButton
              data-testid="btn-save-query-results"
              onClick={onSaveQuery}
              disabled={!query?.trim()}
            >
              Save query
            </EmptyButton>
          )}
        </S.ToolbarActions>
      </S.Toolbar>

      {error && <S.Error data-testid="native-search-error">{error}</S.Error>}

      {!error && !result && (
        <S.Empty data-testid="native-search-empty">
          {processing ? 'Searching…' : 'Run a query to see documents.'}
        </S.Empty>
      )}

      {!error && result && view === 'text' && (
        <S.Pre data-testid="native-search-json">
          {JSON.stringify(result, null, 2)}
        </S.Pre>
      )}

      {!error && result && view === 'table' && (
        <S.TableScroll>
          <S.Table>
            <thead>
              <tr>
                <th>Key</th>
                <th>Type</th>
                <th>TTL</th>
                <th>Fields</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {documents.length === 0 && (
                <tr>
                  <td colSpan={5} data-testid="native-search-no-rows">
                    No documents match the query.
                  </td>
                </tr>
              )}
              {documents.map((document) => {
                const isOpen = !!expanded[document.key]
                return (
                  <React.Fragment key={document.key}>
                    <tr data-testid={`native-result-row-${document.key}`}>
                      <td data-testid={`native-result-key-${document.key}`}>
                        {document.key}
                      </td>
                      <td>{document.type ?? '—'}</td>
                      <td>{document.ttl ?? '—'}</td>
                      <td>
                        {document.fields.slice(0, 2).map((field) => (
                          <div key={field.name}>
                            <strong>{field.name}</strong>=
                            <span>{highlight(field.value)}</span>
                          </div>
                        ))}
                      </td>
                      <td>
                        <S.RowActions>
                          <EmptyButton
                            data-testid={`native-result-expand-${document.key}`}
                            onClick={() => toggleRow(document.key)}
                          >
                            {isOpen ? 'Hide fields' : 'Show fields'}
                          </EmptyButton>
                          <EmptyButton
                            data-testid={`native-result-copy-${document.key}`}
                            onClick={() => handleCopy(document.key)}
                          >
                            {copiedKey === document.key ? 'Copied' : 'Copy key'}
                          </EmptyButton>
                          <EmptyButton
                            data-testid={`native-result-browse-${document.key}`}
                            onClick={() => handleOpenInBrowse(document.key)}
                          >
                            Open in Browse
                          </EmptyButton>
                        </S.RowActions>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr data-testid={`native-result-fields-${document.key}`}>
                        <td colSpan={5}>
                          <S.FieldsGrid>
                            {document.fields.map((field) => (
                              <div
                                key={field.name}
                                data-testid={`native-result-field-${document.key}-${field.name}`}
                              >
                                <strong>{field.name}</strong> ={' '}
                                {highlight(field.value)}
                                {field.truncated ? ' …' : ''}
                              </div>
                            ))}
                          </S.FieldsGrid>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                )
              })}
            </tbody>
          </S.Table>
        </S.TableScroll>
      )}

      {!!result?.warnings?.length && (
        <S.Warnings data-testid="native-search-warnings">
          {result.warnings.map((warning) => (
            <div key={warning}>{warning}</div>
          ))}
        </S.Warnings>
      )}
    </S.Container>
  )
}
