import React, { useMemo } from 'react'
import { useAppSelector } from 'uiSrc/slices/hooks'

import { BulkActionsType } from 'uiSrc/constants'
import { selectedBulkActionsSelector } from 'uiSrc/slices/browser/bulkActions'

import {
  getMatchType,
  sendEventTelemetry,
  TelemetryEvent,
} from 'uiSrc/telemetry'
import { connectedInstanceSelector } from 'uiSrc/slices/instances/instances'
import { DEFAULT_SEARCH_MATCH } from 'uiSrc/constants/api'
import { keysSelector } from 'uiSrc/slices/browser/keys'
import { PermissionAction, PermissionResource } from 'uiSrc/constants'
import { useInstancePermissions } from 'uiSrc/components/hooks/useInstancePermissions'
import { TabInfo } from 'uiSrc/components/base/layout/tabs'
import { Text } from 'uiSrc/components/base/text'
import { useTranslation } from 'uiSrc/i18n'

import { StyledTabs } from './BulkActionsTabs.styles'

export interface Props {
  onChangeType: (id: BulkActionsType) => void
}

const BulkActionsTabs = (props: Props) => {
  const { onChangeType } = props
  const { t } = useTranslation()
  const { id: instanceId } = useAppSelector(connectedInstanceSelector)
  const { filter, search } = useAppSelector(keysSelector)
  const { type } = useAppSelector(selectedBulkActionsSelector)
  const { canOnInstance } = useInstancePermissions()

  // Whole-feature tabs: hidden when the role cannot perform that bulk action.
  const canDelete = canOnInstance(
    PermissionResource.BulkActions,
    PermissionAction.Delete,
  )
  const canUpload = canOnInstance(
    PermissionResource.BulkActions,
    PermissionAction.Create,
  )

  const onSelectedTabChanged = (id: string) => {
    const eventData: Record<string, any> = {
      databaseId: instanceId,
      action: id,
    }

    if (id === BulkActionsType.Delete) {
      eventData.filter = {
        match:
          search && search !== DEFAULT_SEARCH_MATCH
            ? getMatchType(search)
            : DEFAULT_SEARCH_MATCH,
        type: filter,
      }
    }

    sendEventTelemetry({
      event: TelemetryEvent.BULK_ACTIONS_OPENED,
      eventData,
    })
    onChangeType(id as BulkActionsType)
  }

  const tabs: TabInfo[] = useMemo(() => {
    const allTabs: TabInfo[] = [
      {
        value: BulkActionsType.Delete,
        label: <Text size="S">{t('browser.bulkActions.tab.deleteKeys')}</Text>,
        content: null,
      },
      {
        value: BulkActionsType.Upload,
        label: <Text size="S">{t('browser.bulkActions.tab.uploadData')}</Text>,
        content: null,
      },
    ]

    return allTabs.filter((tab) => {
      if (tab.value === BulkActionsType.Delete) {
        return canDelete
      }
      if (tab.value === BulkActionsType.Upload) {
        return canUpload
      }
      return true
    })
  }, [t, canDelete, canUpload])

  return (
    <StyledTabs
      tabs={tabs}
      value={type ?? undefined}
      onChange={onSelectedTabChanged}
      data-testid="bulk-actions-tabs"
    />
  )
}

export default BulkActionsTabs
