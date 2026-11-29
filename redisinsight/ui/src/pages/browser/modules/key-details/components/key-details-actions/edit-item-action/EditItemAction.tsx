import React from 'react'
import { Nullable } from 'uiSrc/utils'

import { RiTooltip } from 'uiSrc/components'
import { IconButton } from 'uiSrc/components/base/forms/buttons'
import { EditIcon } from 'uiSrc/components/base/icons'
import { PermissionAction, PermissionResource } from 'uiSrc/constants'
import { useInstancePermissions } from 'uiSrc/components/hooks/useInstancePermissions'
import { useTranslation } from 'uiSrc/i18n'
import styles from '../styles.module.scss'

export interface Props {
  title: string
  isEditable: boolean
  tooltipContent: Nullable<string>
  onEditItem: () => void
}

const EditItemAction = ({
  title,
  isEditable,
  tooltipContent,
  onEditItem,
}: Props) => {
  const { t } = useTranslation()
  const { canOnInstance } = useInstancePermissions()

  // Per-key value edit: the key stays visible but is not editable for a
  // read-only role, so the button is disabled with an explanatory tooltip.
  const canEdit = canOnInstance(
    PermissionResource.Browser,
    PermissionAction.Edit,
  )

  return (
    <div className={styles.actionBtn}>
      <RiTooltip
        content={canEdit ? tooltipContent : t('permissions.disabled.tooltip')}
        data-testid="edit-key-value-tooltip"
      >
        <IconButton
          disabled={!isEditable || !canEdit}
          icon={EditIcon}
          aria-label={title}
          onClick={onEditItem}
          data-testid="edit-key-value-btn"
        />
      </RiTooltip>
    </div>
  )
}

export { EditItemAction }
