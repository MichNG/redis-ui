import React, { useState } from 'react'
import { useAppSelector } from 'uiSrc/slices/hooks'

import { Environment } from 'apiClient'
import {
  initialKeyInfo,
  keysSelector,
  selectedKeyDataSelector,
} from 'uiSrc/slices/browser/keys'
import { connectedInstanceSelector } from 'uiSrc/slices/instances/instances'
import { RedisResponseBuffer } from 'uiSrc/slices/interfaces'
import {
  getBasedOnViewTypeEvent,
  sendEventTelemetry,
  TelemetryEvent,
} from 'uiSrc/telemetry'
import { formatLongName } from 'uiSrc/utils'

import { PermissionAction, PermissionResource } from 'uiSrc/constants'
import { DeleteIcon } from 'uiSrc/components/base/icons'
import {
  DestructiveButton,
  IconButton,
} from 'uiSrc/components/base/forms/buttons'
import { ConfirmationPopover, RiTooltip } from 'uiSrc/components'
import { useDatabaseEnvironment } from 'uiSrc/components/hooks/useDatabaseEnvironment'
import { useInstancePermissions } from 'uiSrc/components/hooks/useInstancePermissions'
import { useTranslation } from 'uiSrc/i18n'

export interface Props {
  onDelete: (key: RedisResponseBuffer) => void
}

const KeyDetailsHeaderDelete = ({ onDelete }: Props) => {
  const { t } = useTranslation()
  const {
    type,
    nameString: keyProp,
    name: keyBuffer,
  } = useAppSelector(selectedKeyDataSelector) ?? initialKeyInfo
  const { id: instanceId } = useAppSelector(connectedInstanceSelector)
  const { viewType } = useAppSelector(keysSelector)

  const [isPopoverDeleteOpen, setIsPopoverDeleteOpen] = useState(false)
  const { environment } = useDatabaseEnvironment()
  const { canOnInstance } = useInstancePermissions()
  const bypassConfirmation = environment === Environment.Development

  // Per-key row action: keep the control visible but unclickable for viewers.
  const canDelete = canOnInstance(
    PermissionResource.Browser,
    PermissionAction.Delete,
    keyProp ?? undefined,
  )

  const tooltipContent = formatLongName(keyProp || '')

  const closePopoverDelete = () => {
    setIsPopoverDeleteOpen(false)
  }

  const showPopoverDelete = () => {
    sendEventTelemetry({
      event: getBasedOnViewTypeEvent(
        viewType,
        TelemetryEvent.BROWSER_KEY_DELETE_CLICKED,
        TelemetryEvent.TREE_VIEW_KEY_DELETE_CLICKED,
      ),
      eventData: {
        databaseId: instanceId,
        source: 'keyValue',
        keyType: type,
      },
    })
    if (bypassConfirmation && keyBuffer) {
      onDelete(keyBuffer)
      return
    }
    setIsPopoverDeleteOpen((isPopoverDeleteOpen) => !isPopoverDeleteOpen)
  }

  const deleteButton = (
    <IconButton
      icon={DeleteIcon}
      aria-label={t('browser.keyDetails.delete.aria')}
      className="deleteKeyBtn"
      onClick={showPopoverDelete}
      disabled={!canDelete}
      data-testid="delete-key-btn"
    />
  )

  return (
    <ConfirmationPopover
      key={keyProp}
      anchorPosition="leftCenter"
      ownFocus
      isOpen={isPopoverDeleteOpen}
      closePopover={closePopoverDelete}
      panelPaddingSize="l"
      button={
        canDelete ? (
          deleteButton
        ) : (
          <RiTooltip
            content={t('permissions.disabled.tooltip')}
            position="left"
            anchorClassName="inline-flex"
          >
            {deleteButton}
          </RiTooltip>
        )
      }
      title={tooltipContent}
      message={t('browser.keyDetails.delete.message')}
      confirmButton={
        <DestructiveButton
          size="small"
          icon={DeleteIcon}
          onClick={() => onDelete(keyBuffer!)}
          data-testid="delete-key-confirm-btn"
        >
          {t('browser.keyDetails.delete.button')}
        </DestructiveButton>
      }
    />
  )
}

export { KeyDetailsHeaderDelete }
