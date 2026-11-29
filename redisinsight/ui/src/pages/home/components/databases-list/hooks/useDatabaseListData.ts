import { useMemo, useState, useCallback, useRef } from 'react'
import { useAppSelector } from 'uiSrc/slices/hooks'

import { Instance } from 'uiSrc/slices/interfaces'
import { instancesSelector } from 'uiSrc/slices/instances/instances'
import {
  ColumnDef,
  RowSelectionState,
} from 'uiSrc/components/base/layout/table'
import {
  DatabaseListColumn,
  PermissionResource,
  PermissionAction,
} from 'uiSrc/constants'
import { useTranslation } from 'uiSrc/i18n'
import { usePermissions } from 'uiSrc/components/hooks/usePermissions'
import { tagScopeValues } from 'uiSrc/utils/permissions'

import {
  SELECT_COL_ID,
  BASE_COLUMNS,
  ENABLE_PAGINATION_COUNT,
} from '../DatabasesList.config'

const useDatabaseListData = () => {
  const { t } = useTranslation()
  const { can } = usePermissions()
  const {
    data: instances,
    loading,
    shownColumns,
  } = useAppSelector(instancesSelector)
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const resetRowSelection = useCallback(() => {
    setRowSelection({})
  }, [])

  const paginationEnabledRef = useRef(false)
  paginationEnabledRef.current =
    // Workaround: table breaks if pagination is disabled after it was previously enabled
    paginationEnabledRef.current || instances.length > ENABLE_PAGINATION_COUNT

  const columns: ColumnDef<Instance>[] = useMemo(
    () =>
      BASE_COLUMNS.filter(
        (col) =>
          col.id === SELECT_COL_ID ||
          shownColumns.includes(col.id as DatabaseListColumn),
      ),
    [shownColumns],
  )

  const visibleInstances = useMemo(
    () =>
      instances
        .filter(({ visible = true }) => visible)
        // Defence in depth: the server already filters the list, but a
        // permission-aware UI must not rely on that alone.
        .filter((instance) =>
          can(PermissionResource.Database, PermissionAction.View, {
            databaseId: instance.id,
            databaseName: instance.name,
            tags: tagScopeValues(instance.tags),
          }),
        ),
    [instances, can],
  )

  const selectedInstances = useMemo(
    () => visibleInstances.filter((_instance, index) => rowSelection[index]),
    [rowSelection, visibleInstances],
  )

  const emptyMessage = useMemo(() => {
    if (loading) {
      return t('home.databaseList.loading')
    }
    if (!instances.length) {
      return t('home.databaseList.empty.noInstances')
    }
    return t('home.databaseList.empty.noResults')
  }, [loading, instances.length, t])

  return {
    loading,
    columns,
    visibleInstances,
    selectedInstances,
    paginationEnabled: paginationEnabledRef.current,
    rowSelection,
    emptyMessage,
    setRowSelection,
    resetRowSelection,
  }
}

export default useDatabaseListData
