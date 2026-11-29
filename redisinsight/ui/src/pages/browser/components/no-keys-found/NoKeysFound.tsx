import React from 'react'
import { useAppDispatch, useAppSelector } from 'uiSrc/slices/hooks'
import { useHistory } from 'react-router-dom'
import NoDataImg from 'uiSrc/assets/img/no-data.svg'

import { findTutorialPath } from 'uiSrc/utils'
import {
  openTutorialByPath,
  sidePanelsSelector,
} from 'uiSrc/slices/panels/sidePanels'
import { SidePanels } from 'uiSrc/slices/interfaces/insights'
import { KeyViewType, SearchMode } from 'uiSrc/slices/interfaces/keys'
import {
  changeKeyViewType,
  fetchKeys,
  keysSelector,
} from 'uiSrc/slices/browser/keys'
import { SCAN_TREE_COUNT_DEFAULT } from 'uiSrc/constants/api'
import {
  PermissionAction,
  PermissionResource,
  TutorialsIds,
} from 'uiSrc/constants'
import { useInstancePermissions } from 'uiSrc/components/hooks/useInstancePermissions'

import { Spacer } from 'uiSrc/components/base/layout/spacer'
import { Title } from 'uiSrc/components/base/text/Title'
import { Col, Row } from 'uiSrc/components/base/layout/flex'
import { PlusIcon } from 'uiSrc/components/base/icons'
import { useTranslation } from 'uiSrc/i18n'

import LoadSampleData from '../load-sample-data'
import { AddKeysManuallyButton, StyledImage } from './NoKeysFound.styles'

export interface Props {
  onAddKeyPanel: (value: boolean) => void
}

const NoKeysFound = (props: Props) => {
  const { onAddKeyPanel } = props
  const { t } = useTranslation()
  const { openedPanel } = useAppSelector(sidePanelsSelector)
  const { viewType } = useAppSelector(keysSelector)

  const dispatch = useAppDispatch()
  const history = useHistory()
  const { canOnInstance } = useInstancePermissions()

  // Both affordances on the empty state create keys, so they are hidden
  // without `browser.create`.
  const canCreateKey = canOnInstance(
    PermissionResource.Browser,
    PermissionAction.Create,
  )

  const onSuccessLoadData = () => {
    if (openedPanel !== SidePanels.AiAssistant) {
      const tutorialPath = findTutorialPath({ id: TutorialsIds.RedisUseCases })
      dispatch(openTutorialByPath(tutorialPath, history, true))
    }

    if (viewType === KeyViewType.Browser) {
      dispatch(changeKeyViewType(KeyViewType.Tree))
    }

    dispatch(
      fetchKeys({
        searchMode: SearchMode.Pattern,
        cursor: '0',
        count: SCAN_TREE_COUNT_DEFAULT,
      }),
    )

    onAddKeyPanel(false)
  }

  return (
    <Col align="center" data-testid="no-result-found-msg">
      <StyledImage src={NoDataImg} alt={t('browser.noKeysFound.imageAlt')} />
      <Spacer />
      <Title color="primary" size="XL">
        {t('browser.noKeysFound.title')}
      </Title>
      <Spacer />
      <Row gap="m" align="center">
        {canCreateKey && (
          <>
            <LoadSampleData onSuccess={onSuccessLoadData} />
            <AddKeysManuallyButton
              icon={PlusIcon}
              onClick={() => onAddKeyPanel(true)}
              data-testid="add-key-msg-btn"
            >
              {t('browser.noKeysFound.addKeyManually')}
            </AddKeysManuallyButton>
          </>
        )}
      </Row>
    </Col>
  )
}

export default NoKeysFound
