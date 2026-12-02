import { useEffect, useMemo } from 'react'
import { useAppSelector, useAppDispatch } from 'uiSrc/slices/hooks'

import {
  redisearchListSelector,
  fetchRedisearchListAction,
} from 'uiSrc/slices/browser/redisearch'
import {
  fetchSearchIndexesAction,
  searchIndexesSelector,
} from 'uiSrc/slices/search/searchIndexes'
import { connectedInstanceSelector } from 'uiSrc/slices/instances/instances'
import { bufferToString, stringToBuffer } from 'uiSrc/utils'
import { useSearchCapabilities } from '../useSearchCapabilities'

export const useRedisearchListData = () => {
  const dispatch = useAppDispatch()
  const rqeList = useAppSelector(redisearchListSelector)
  const nativeList = useAppSelector(searchIndexesSelector)
  const { id: instanceId, host: instanceHost } = useAppSelector(
    connectedInstanceSelector,
  )
  const { capabilities } = useSearchCapabilities()
  const isNative = capabilities?.engine === 'native'
  // Do not fetch the list before the engine is known, otherwise a first
  // (RQE) request is fired and immediately superseded by a native one.
  const engineReady = !!capabilities

  const nativeIndexes = nativeList?.data ?? []
  const nativeLoading = nativeList?.loading ?? false
  const data = useMemo(
    () =>
      isNative
        ? nativeIndexes.map((index) => stringToBuffer(index.name))
        : rqeList.data,
    [isNative, nativeIndexes, rqeList.data],
  )
  const loading = isNative ? nativeLoading : rqeList.loading
  const error = isNative ? (nativeList?.error ?? '') : rqeList.error
  // Which instance the native list was loaded for (see slice AsyncState).
  const nativeLoadedFor = nativeList?.instanceId ?? null

  const stringData = useMemo(
    () => data.map((index) => bufferToString(index)),
    [data],
  )

  useEffect(() => {
    if (!instanceHost || !engineReady) {
      return
    }

    // Native list is loaded once per database — re-dispatching on every mount
    // would flip the shared `loading` flag on, which unmounts the page that
    // mounted this hook and loops (the Search-tab request loop).
    if (isNative && nativeLoadedFor === instanceId) {
      return
    }

    dispatch(
      isNative ? fetchSearchIndexesAction() : fetchRedisearchListAction(),
    )
  }, [
    dispatch,
    instanceHost,
    isNative,
    engineReady,
    nativeLoadedFor,
    instanceId,
  ])

  // True once the list for the *current* instance has been loaded. Consumers
  // must use this instead of `loading === false` to avoid treating the initial
  // empty state as "no indexes" (which caused query deep-links to bounce back).
  const loaded = isNative
    ? nativeLoadedFor === instanceId
    : !rqeList.loading && rqeList.data !== undefined

  return {
    loading,
    error,
    data,
    stringData,
    loaded,
  }
}
