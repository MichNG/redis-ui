import React, { useCallback, useState } from 'react'

import { Text } from 'uiSrc/components/base/text'
import TextInput from 'uiSrc/components/base/inputs/TextInput'
import { PrimaryButton } from 'uiSrc/components/base/forms/buttons'

import { useQuickSearch } from '../../hooks/useQuickSearch'
import * as S from './QuickSearch.styles'

/**
 * Ad-hoc "search keys and values without an index" panel.
 *
 * Uses POST /search/scan so a user can find keys by name and, optionally, by a
 * substring of their values before deciding to build a persistent index.
 */
export const QuickSearch = () => {
  const { run, loading, error, result } = useQuickSearch()
  const [pattern, setPattern] = useState('')
  const [valueQuery, setValueQuery] = useState('')

  const handleRun = useCallback(() => {
    run({ pattern: pattern || '*', valueQuery, count: 20 })
  }, [run, pattern, valueQuery])

  return (
    <S.Panel data-testid="quick-search-panel">
      <Text size="m" variant="semiBold">
        Quick search (no index)
      </Text>
      <Text size="s" color="secondary">
        Find keys by name and, optionally, by a value substring. For repeated
        searches create an index below.
      </Text>

      <S.Controls>
        <S.FieldInput>
          <TextInput
            name="quick-search-pattern"
            value={pattern}
            onChange={setPattern}
            placeholder="Key pattern, e.g. user:*"
            data-testid="quick-search-pattern"
          />
        </S.FieldInput>
        <S.FieldInput>
          <TextInput
            name="quick-search-value"
            value={valueQuery}
            onChange={setValueQuery}
            placeholder="Value contains…"
            data-testid="quick-search-value"
          />
        </S.FieldInput>
        <PrimaryButton
          onClick={handleRun}
          loading={loading}
          disabled={loading}
          data-testid="quick-search-run"
        >
          Search
        </PrimaryButton>
      </S.Controls>

      {error && (
        <Text size="s" color="secondary" data-testid="quick-search-error">
          {error}
        </Text>
      )}

      {result && (
        <S.Results data-testid="quick-search-results">
          <Text size="xs" color="secondary">
            Scanned {result.scanned} keys · found {result.total}
            {result.truncated ? ' · truncated (narrow the pattern/value)' : ''}
          </Text>

          {result.documents.length === 0 && (
            <Text size="s" color="secondary" data-testid="quick-search-empty">
              No matching keys.
            </Text>
          )}

          {result.documents.map((document) => (
            <S.ResultRow
              key={document.key}
              data-testid={`quick-search-result-${document.key}`}
            >
              <Text size="s" variant="semiBold">
                {document.key}
              </Text>
              {document.type && (
                <Text size="xs" color="secondary">
                  {document.type}
                </Text>
              )}
              <Text size="xs" color="secondary">
                {(document.fields ?? [])
                  .slice(0, 3)
                  .map((field) => `${field.name}=${field.value}`)
                  .join(', ')}
              </Text>
            </S.ResultRow>
          ))}
        </S.Results>
      )}
    </S.Panel>
  )
}
