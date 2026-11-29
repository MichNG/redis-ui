import React, { useState } from 'react'

import { FeatureFlagComponent, RiPopover, RiTooltip } from 'uiSrc/components'
import { EmptyButton, IconButton } from 'uiSrc/components/base/forms/buttons'

import { IDatabaseListCell } from '../../DatabasesList.types'
import { Link } from 'uiSrc/components/base/link/Link'
import {
  RiIcon,
  TagIcon,
  EditIcon,
  MoreactionsIcon,
} from 'uiSrc/components/base/icons'
import {
  FeatureFlags,
  PermissionAction,
  PermissionResource,
} from 'uiSrc/constants'
import { PermissionTarget } from 'uiSrc/slices/interfaces'
import { tagScopeValues } from 'uiSrc/utils/permissions'
import { usePermissions } from 'uiSrc/components/hooks/usePermissions'
import { EXTERNAL_LINKS } from 'uiSrc/constants/links'
import PopoverDelete from 'uiSrc/pages/browser/components/popover-delete/PopoverDelete'
import { formatLongName } from 'uiSrc/utils'
import { useTranslation } from 'uiSrc/i18n'
import { Col, Row } from 'uiSrc/components/base/layout/flex'
import { HoverableIconButton } from './DatabasesListCellControls.styles'
import {
  OpenDialogName,
  useHomePageDataProvider,
} from 'uiSrc/pages/home/contexts/HomePageDataProvider'
import {
  handleManageInstanceTags,
  handleClickGoToCloud,
  handleClickEditInstance,
  handleDeleteInstances,
  handleClickDeleteInstance,
} from './methods/handlers'

const suffix = '_db_instance'

const DatabasesListCellControls: IDatabaseListCell = ({ row }) => {
  const { t } = useTranslation()
  const instance = row.original
  const { setOpenDialog } = useHomePageDataProvider()
  const [isControlsPopoverOpen, setControlsPopoverOpen] = useState(false)
  const [isDeletePopoverOpen, setIsDeletePopoverOpen] = useState(false)
  const { can } = usePermissions()

  // Per-instance row actions: disabled with an explanatory tooltip, because the
  // instance itself stays visible (listed) for roles that may only view it.
  const permissionTarget: PermissionTarget = {
    databaseId: instance.id,
    databaseName: instance.name,
    tags: tagScopeValues(instance.tags),
  }
  const canEditInstance = can(
    PermissionResource.Database,
    PermissionAction.Edit,
    permissionTarget,
  )
  const canDeleteInstance = can(
    PermissionResource.Database,
    PermissionAction.Delete,
    permissionTarget,
  )

  const deletingId = isDeletePopoverOpen ? `${instance.id + suffix}` : ''
  const closeControlsPopover = () => setControlsPopoverOpen(false)
  const closeDeletePopover = () => setIsDeletePopoverOpen(false)
  const showDeletePopover = () => setIsDeletePopoverOpen(true)

  return (
    <Row
      justify="end"
      align="center"
      gap="xs"
      onClick={(e) => e.stopPropagation()}
    >
      <FeatureFlagComponent name={FeatureFlags.databaseManagement}>
        <RiTooltip content={t('home.databaseList.controls.tooltip.manageTags')}>
          <HoverableIconButton
            icon={TagIcon}
            aria-label={t(
              'home.databaseList.controls.ariaLabel.manageInstanceTags',
            )}
            data-testid={`manage-instance-tags-${instance.id}`}
            onClick={() => {
              handleManageInstanceTags(instance)
              setOpenDialog(OpenDialogName.ManageTags)
            }}
          />
        </RiTooltip>
      </FeatureFlagComponent>
      {instance.cloudDetails && (
        <RiTooltip content={t('home.databaseList.controls.tooltip.goToCloud')}>
          <Link
            target="_blank"
            href={EXTERNAL_LINKS.cloudConsole}
            onClick={handleClickGoToCloud}
            data-testid={`cloud-link-${instance.id}`}
          >
            <RiIcon type="CloudLinkIcon" fill="currentColor" size={'m'} />
          </Link>
        </RiTooltip>
      )}
      <FeatureFlagComponent name={FeatureFlags.databaseManagement}>
        <RiPopover
          ownFocus
          anchorPosition="leftUp"
          panelPaddingSize="s"
          isOpen={isControlsPopoverOpen}
          closePopover={closeControlsPopover}
          onOpenChange={setControlsPopoverOpen}
          button={
            <IconButton
              icon={MoreactionsIcon}
              aria-label={t(
                'home.databaseList.controls.ariaLabel.controlsIcon',
              )}
              data-testid={`controls-button-${instance.id}`}
            />
          }
          data-testid={`controls-popover-${instance.id}`}
        >
          <Col>
            <RiTooltip
              content={
                canEditInstance ? undefined : t('permissions.disabled.tooltip')
              }
              position="left"
              anchorClassName="inline-flex"
            >
              <EmptyButton
                justify="start"
                icon={EditIcon}
                className="editInstanceBtn"
                aria-label={t(
                  'home.databaseList.controls.ariaLabel.editInstance',
                )}
                disabled={!canEditInstance}
                onClick={() => {
                  handleClickEditInstance(instance)
                  setOpenDialog(OpenDialogName.EditDatabase) // if instance?
                }}
                data-testid={`edit-instance-${instance.id}`}
              >
                {t('home.databaseList.controls.button.editDatabase')}
              </EmptyButton>
            </RiTooltip>
            <PopoverDelete
              header={formatLongName(instance.name, 50, 10, '...')}
              text={t('home.databaseList.controls.deleteConfirm.text')}
              item={instance.id}
              suffix={suffix}
              deleting={deletingId}
              closePopover={closeDeletePopover}
              updateLoading={false}
              showPopover={showDeletePopover}
              handleDeleteItem={() => {
                handleDeleteInstances(instance)
                setOpenDialog(null)
                closeControlsPopover()
              }}
              handleButtonClick={() => handleClickDeleteInstance(instance)}
              testid={`delete-instance-${instance.id}`}
              buttonLabel={t(
                'home.databaseList.controls.button.removeDatabase',
              )}
              disabled={!canDeleteInstance}
            />
          </Col>
        </RiPopover>
      </FeatureFlagComponent>
    </Row>
  )
}

export default DatabasesListCellControls
