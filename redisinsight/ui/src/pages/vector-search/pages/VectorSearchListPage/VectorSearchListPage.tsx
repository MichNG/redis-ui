import React, { useState } from 'react'

import { CallOut } from 'uiSrc/components/base/display'
import { QuickSearch } from '../../components/quick-search'
import {
  useRedisInstanceCompatibility,
  useSearchCapabilities,
} from '../../hooks'
import { UpgradeRedisBanner } from '../../components/upgrade-redis-banner'
import { ListHeader } from './components/ListHeader'
import { ListContent } from './components/list-content'

import * as S from './VectorSearchListPage.styles'

/**
 * Vector Search List Page.
 * Displays the list of search indexes with a header (title, info popover,
 * create-index dropdown) and a table of index data.
 * Shows an upgrade banner when the Redis version is below the minimum supported.
 */
export const VectorSearchListPage = () => {
  const { hasSupportedVersion } = useRedisInstanceCompatibility()
  const { capabilities } = useSearchCapabilities()
  const [search, setSearch] = useState('')

  return (
    <S.PageLayout data-testid="vector-search--list--page">
      {hasSupportedVersion === false && <UpgradeRedisBanner />}

      {capabilities?.engine === 'native' && (
        <CallOut variant="notice" data-testid="search-engine-native-banner">
          Redis Query Engine is not available for this database. The built-in
          search index is used instead; indexes are built from existing keys.
        </CallOut>
      )}

      <QuickSearch />

      <ListHeader search={search} onSearchChange={setSearch} />
      <ListContent search={search} />
    </S.PageLayout>
  )
}
