import React from 'react'

import cx from 'classnames'
import { Environment } from 'apiClient'
import {
  KeyTypes,
  ModulesKeyTypes,
  PermissionAction,
  PermissionResource,
} from 'uiSrc/constants'
import { formatLongName } from 'uiSrc/utils'
import { RedisResponseBuffer } from 'uiSrc/slices/interfaces'
import {
  DestructiveButton,
  IconButton,
} from 'uiSrc/components/base/forms/buttons'
import { DeleteIcon } from 'uiSrc/components/base/icons'
import ConfirmationPopover from 'uiSrc/components/confirmation-popover'
import { RiTooltip } from 'uiSrc/components/base'
import { useDatabaseEnvironment } from 'uiSrc/components/hooks/useDatabaseEnvironment'
import { useInstancePermissions } from 'uiSrc/components/hooks/useInstancePermissions'
import { useTranslation } from 'uiSrc/i18n'

export interface DeleteProps {
  nameString: string
  name: RedisResponseBuffer
  type: KeyTypes | ModulesKeyTypes
  rowId: number
  deletePopoverId?: number
  deleting?: boolean
  onDelete: (key: RedisResponseBuffer) => void
  onOpenPopover: (index: number, type: KeyTypes | ModulesKeyTypes) => void
}

export const DeleteKeyPopover = ({
  nameString,
  name,
  type,
  rowId,
  deletePopoverId,
  deleting,
  onDelete,
  onOpenPopover,
}: DeleteProps) => {
  const { t } = useTranslation()
  const { environment } = useDatabaseEnvironment()
  const { canOnInstance } = useInstancePermissions()
  const bypassConfirmation = environment === Environment.Development

  // Per-key row action: the key stays visible but is not deletable, so the
  // control is disabled with a tooltip rather than hidden.
  const canDelete = canOnInstance(
    PermissionResource.Browser,
    PermissionAction.Delete,
    nameString,
  )

  const onClick = (e: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
    e.stopPropagation()
    if (bypassConfirmation) {
      onDelete(name)
      return
    }
    onOpenPopover(rowId, type)
  }

  const deleteButton = (
    <IconButton
      icon={DeleteIcon}
      onClick={onClick}
      aria-label={t('browser.deletePopover.aria')}
      disabled={!canDelete}
      data-testid={`delete-key-btn-${nameString}`}
    />
  )

  return (
    <ConfirmationPopover
      anchorClassName={cx('showOnHoverKey', {
        show: deletePopoverId === rowId,
      })}
      anchorPosition="leftCenter"
      isOpen={deletePopoverId === rowId}
      closePopover={() => onOpenPopover(-1, type)}
      panelPaddingSize="l"
      button={
        canDelete ? (
          deleteButton
        ) : (
          <RiTooltip
            content={t('permissions.disabled.tooltip')}
            position="top"
            anchorClassName="inline-flex"
          >
            {deleteButton}
          </RiTooltip>
        )
      }
      onClick={(e) => e.stopPropagation()}
      title={formatLongName(nameString)}
      message={t('browser.deletePopover.message')}
      confirmButton={
        <DestructiveButton
          size="small"
          icon={DeleteIcon}
          disabled={deleting}
          onClick={() => onDelete(name)}
          data-testid="submit-delete-key"
        >
          {t('browser.deletePopover.button')}
        </DestructiveButton>
      }
    />
  )
}
