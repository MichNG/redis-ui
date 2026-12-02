import React, { useCallback, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'

import {
  ResizableContainer,
  ResizablePanel,
  ResizablePanelHandle,
} from 'uiSrc/components/base/layout'
import { QueryResultsProvider } from 'uiSrc/components/query/context/query-results.context'
import { QueryResults } from 'uiSrc/components/query/query-results'
import { sendEventTelemetry, TelemetryEvent } from 'uiSrc/telemetry'
import { useAppDispatch } from 'uiSrc/slices/hooks'
import { addMessageNotification } from 'uiSrc/slices/app/notifications'
import { QueryLibraryService } from 'uiSrc/services/query-library/QueryLibraryService'

import {
  getSearchCommandType,
  searchResultsTelemetry,
} from '../../../../utils/telemetry.utils'
import { useQuery } from '../../hooks/useQuery'
import { useSearchCapabilities } from '../../../../hooks/useSearchCapabilities'
import { decodeIndexNameFromUrl } from '../../../../utils'
import { QueryEditorWrapper } from '../../../../components/query-editor'
import { NoSearchResults } from '../../../../components/no-search-results'
import { IndexInfoSidePanel } from '../../../../components/index-info-side-panel'
import { NativeSearchResults } from '../../../../components/native-search-results'
import { SaveQueryModal } from '../../../../components/save-query-modal'
import { queryLibraryNotifications } from '../../../../constants'

import { apiService } from 'uiSrc/services'
import { ApiEndpoints } from 'uiSrc/constants'
import { expandVectorEmbeddings, getUrl } from 'uiSrc/utils'
import { downloadFile } from 'uiSrc/utils/dom/downloadFile'
import { EmptyButton } from 'uiSrc/components/base/forms/buttons'

import { PageContentProps } from './PageContent.types'
import * as S from './PageContent.styles'

export const PageContent = ({
  isIndexPanelOpen,
  onCloseIndexPanel,
}: PageContentProps) => {
  const { instanceId, indexName } = useParams<{
    instanceId: string
    indexName: string
  }>()
  const { capabilities } = useSearchCapabilities()
  const decodedIndexName = decodeIndexNameFromUrl(indexName)
  const isNative = capabilities?.engine === 'native'

  const [exporting, setExporting] = useState(false)
  const [isSaveOpen, setIsSaveOpen] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  const dispatch = useAppDispatch()
  const queryLibraryService = useRef(new QueryLibraryService()).current

  const {
    query,
    setQuery,
    items,
    nativeResult,
    nativeError,
    clearing,
    processing,
    isResultsLoaded,
    activeMode,
    resultsMode,
    scrollDivRef,
    onSubmit,
    onToggleOpen,
    onQueryDelete,
    onAllQueriesDelete,
    onQueryReRun,
    onQueryProfile,
  } = useQuery({ engine: capabilities?.engine, indexName: decodedIndexName })

  const handleSubmit = useCallback(
    (value?: string) => {
      const command = value ?? query
      sendEventTelemetry({
        event: TelemetryEvent.SEARCH_COMMAND_SUBMITTED,
        eventData: {
          databaseId: instanceId,
          command_type: getSearchCommandType(command),
          commands: [command],
        },
      })
      onSubmit(value)
    },
    [instanceId, query, onSubmit],
  )

  const handleExport = useCallback(async () => {
    if (!instanceId || !decodedIndexName) return

    let exportQuery = query.trim()
    const ftMatch = exportQuery.match(/^FT\.SEARCH\s+(\S+)(?:\s+([\s\S]+))?$/i)
    if (ftMatch) {
      exportQuery =
        ftMatch[2]
          ?.replace(/\s+LIMIT\s+\d+\s+\d+/gi, '')
          .replace(/\s+DIALECT\s+\d+/gi, '')
          .trim() || '*'
    }

    setExporting(true)
    try {
      const { data } = await apiService.post<{
        filename: string
        contentType: string
        content: string
      }>(getUrl(instanceId, ApiEndpoints.SEARCH_EXPORT), {
        index: decodedIndexName,
        query: exportQuery || '*',
        format: 'csv',
      })
      downloadFile(data.content, {
        'content-disposition': `attachment;filename="${data.filename}"`,
      } as any)
    } finally {
      setExporting(false)
    }
  }, [instanceId, decodedIndexName, query])

  const handleSaveQuery = useCallback(
    async (name: string) => {
      if (!instanceId || !decodedIndexName) return

      setIsSaving(true)
      try {
        const result = await queryLibraryService.create(instanceId, {
          indexName: decodedIndexName,
          name,
          query: expandVectorEmbeddings(query),
        })

        if (result) {
          sendEventTelemetry({
            event: TelemetryEvent.SEARCH_QUERY_SAVED,
            eventData: { databaseId: instanceId },
          })
          dispatch(
            addMessageNotification(
              queryLibraryNotifications.querySaved(() => setIsSaveOpen(false)),
            ),
          )
          setIsSaveOpen(false)
        }
      } catch {
        dispatch(addMessageNotification(queryLibraryNotifications.saveFailed()))
      } finally {
        setIsSaving(false)
      }
    },
    [instanceId, decodedIndexName, query, dispatch, queryLibraryService],
  )

  const handleAllQueriesDelete = useCallback(() => {
    sendEventTelemetry({
      event: TelemetryEvent.SEARCH_CLEAR_ALL_RESULTS_CLICKED,
      eventData: {
        databaseId: instanceId,
      },
    })
    onAllQueriesDelete()
  }, [instanceId, onAllQueriesDelete])

  return (
    <S.ContentArea>
      <ResizableContainer direction="horizontal">
        <ResizablePanel
          id="editor-results-panel"
          order={1}
          minSize={30}
          defaultSize={isIndexPanelOpen ? 70 : 100}
        >
          <S.EditorResultsArea>
            <S.ExportRow>
              <EmptyButton
                onClick={handleExport}
                disabled={exporting}
                data-testid="btn-export-results"
              >
                {exporting ? 'Exporting…' : 'Export CSV'}
              </EmptyButton>
            </S.ExportRow>
            <ResizableContainer direction="vertical">
              <ResizablePanel
                id="query-editor-panel"
                minSize={10}
                defaultSize={50}
              >
                <QueryEditorWrapper
                  query={query}
                  setQuery={setQuery}
                  onSubmit={handleSubmit}
                  isLoading={processing}
                />
              </ResizablePanel>

              <ResizablePanelHandle
                direction="horizontal"
                data-test-subj="resize-btn-scripting-area-and-results"
              />

              <ResizablePanel
                id="query-results-panel"
                minSize={10}
                maxSize={90}
                defaultSize={50}
              >
                {isNative ? (
                  <NativeSearchResults
                    result={nativeResult}
                    error={nativeError}
                    query={query}
                    indexName={decodedIndexName}
                    processing={processing}
                    onSaveQuery={() => setIsSaveOpen(true)}
                  />
                ) : (
                  <QueryResultsProvider telemetry={searchResultsTelemetry}>
                    <QueryResults
                      items={items}
                      clearing={clearing}
                      processing={processing}
                      isResultsLoaded={isResultsLoaded}
                      activeMode={activeMode}
                      activeResultsMode={resultsMode}
                      scrollDivRef={scrollDivRef}
                      onToggleOpen={onToggleOpen}
                      onQueryReRun={onQueryReRun}
                      onQueryProfile={onQueryProfile}
                      onQueryDelete={onQueryDelete}
                      onAllQueriesDelete={handleAllQueriesDelete}
                      noResultsPlaceholder={
                        <S.NoResultsWrapper align="center" justify="center">
                          <NoSearchResults />
                        </S.NoResultsWrapper>
                      }
                    />
                  </QueryResultsProvider>
                )}
              </ResizablePanel>
            </ResizableContainer>
          </S.EditorResultsArea>
        </ResizablePanel>

        {isIndexPanelOpen && (
          <>
            <ResizablePanelHandle
              direction="vertical"
              data-test-subj="resize-btn-index-panel"
            />

            <ResizablePanel
              id="view-index-panel"
              order={2}
              minSize={15}
              defaultSize={30}
            >
              <IndexInfoSidePanel onClose={onCloseIndexPanel} />
            </ResizablePanel>
          </>
        )}
      </ResizableContainer>

      <SaveQueryModal
        isOpen={isSaveOpen}
        isSaving={isSaving}
        onSave={handleSaveQuery}
        onClose={() => setIsSaveOpen(false)}
      />
    </S.ContentArea>
  )
}
