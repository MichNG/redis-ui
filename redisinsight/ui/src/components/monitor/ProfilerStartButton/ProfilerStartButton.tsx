import React, { useState } from 'react'

import { Environment } from 'apiClient'
import { RiTooltip } from 'uiSrc/components'
import { Row } from 'uiSrc/components/base/layout/flex'
import {
  PrimaryButton,
  SecondaryButton,
} from 'uiSrc/components/base/forms/buttons'
import ConfirmationPopover from 'uiSrc/components/confirmation-popover/ConfirmationPopover'
import { useDatabaseEnvironment } from 'uiSrc/components/hooks/useDatabaseEnvironment'
import { useInstancePermissions } from 'uiSrc/components/hooks/useInstancePermissions'
import { PermissionAction, PermissionResource } from 'uiSrc/constants'

export interface Props {
  onStart: () => void
}

const ProfilerStartButton = ({ onStart }: Props) => {
  const { environment } = useDatabaseEnvironment()
  const [isConfirmOpen, setIsConfirmOpen] = useState(false)
  const { canOnInstance } = useInstancePermissions()
  const isProduction = environment === Environment.Production

  // Starting the profiler is a whole-feature action: hidden for roles that may
  // view the profiler but not start it.
  const canStart = canOnInstance(
    PermissionResource.Profiler,
    PermissionAction.Start,
  )

  const handleClick = () => {
    if (isProduction) {
      setIsConfirmOpen(true)
      return
    }
    onStart()
  }

  const handleConfirm = () => {
    setIsConfirmOpen(false)
    onStart()
  }

  if (!canStart) {
    return null
  }

  const button = (
    <RiTooltip content="Enable real-time profiling of your Redis database.">
      <PrimaryButton
        onClick={handleClick}
        aria-label="start monitor"
        data-testid="start-monitor"
      >
        Start Profiler
      </PrimaryButton>
    </RiTooltip>
  )

  if (!isProduction) {
    return button
  }

  return (
    <ConfirmationPopover
      isOpen={isConfirmOpen}
      closePopover={() => setIsConfirmOpen(false)}
      anchorPosition="rightCenter"
      trigger={button}
      title="Start Profiler"
      message="You're connected to a production database. Profiler decreases throughput. Are you sure you want to run it now?"
      confirmButton={
        <Row gap="m" justify="end">
          <SecondaryButton
            size="s"
            onClick={() => setIsConfirmOpen(false)}
            data-testid="profiler-start-cancel"
          >
            Cancel
          </SecondaryButton>
          <PrimaryButton
            size="s"
            onClick={handleConfirm}
            data-testid="profiler-start-confirm"
          >
            Run
          </PrimaryButton>
        </Row>
      }
    />
  )
}

export default ProfilerStartButton
