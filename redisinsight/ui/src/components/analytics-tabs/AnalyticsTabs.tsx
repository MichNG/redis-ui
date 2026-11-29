import React, { useEffect, useMemo } from 'react'
import { useAppDispatch, useAppSelector } from 'uiSrc/slices/hooks'
import { useParams, useHistory } from 'react-router-dom'

import { Pages, PermissionResource, PermissionAction } from 'uiSrc/constants'
import { AnalyticsViewTab } from 'uiSrc/slices/interfaces/analytics'
import {
  analyticsSettingsSelector,
  setAnalyticsViewTab,
} from 'uiSrc/slices/analytics/settings'
import { ConnectionType, PermissionTarget } from 'uiSrc/slices/interfaces'
import { connectedInstanceSelector } from 'uiSrc/slices/instances/instances'
import { usePermissions } from 'uiSrc/components/hooks/usePermissions'
import { tagScopeValues } from 'uiSrc/utils/permissions'

import {
  appFeatureOnboardingSelector,
  setOnboardNextStep,
} from 'uiSrc/slices/app/features'
import { renderOnboardingTourWithChild } from 'uiSrc/utils/onboarding'
import { OnboardingSteps } from 'uiSrc/constants/onboarding'
import { useConnectionType } from 'uiSrc/components/hooks/useConnectionType'
import { ONBOARDING_FEATURES } from 'uiSrc/components/onboarding-features'
import Tabs, { TabInfo } from 'uiSrc/components/base/layout/tabs'
import { Text } from 'uiSrc/components/base/text'
import { useTranslation } from 'uiSrc/i18n'

const AnalyticsTabs = () => {
  const { t } = useTranslation()
  const { viewTab } = useAppSelector(analyticsSettingsSelector)
  const connectionType = useConnectionType()
  const { currentStep } = useAppSelector(appFeatureOnboardingSelector)
  const history = useHistory()

  const { instanceId } = useParams<{ instanceId: string }>()

  const dispatch = useAppDispatch()
  const { can } = usePermissions()
  const connectedInstance = useAppSelector(connectedInstanceSelector)

  const permissionTarget: PermissionTarget = useMemo(
    () => ({
      databaseId: connectedInstance?.id ?? instanceId,
      databaseName: connectedInstance?.name,
      tags: tagScopeValues(connectedInstance?.tags),
    }),
    [connectedInstance, instanceId],
  )

  useEffect(() => {
    if (
      connectionType !== ConnectionType.Cluster &&
      currentStep === OnboardingSteps.AnalyticsOverview
    ) {
      dispatch(setOnboardNextStep())
    }
  }, [])

  const tabs: TabInfo[] = useMemo(() => {
    const visibleTabs: TabInfo[] = []

    if (
      can(PermissionResource.Analysis, PermissionAction.View, permissionTarget)
    ) {
      visibleTabs.push({
        value: AnalyticsViewTab.DatabaseAnalysis,
        content: null,
        label: renderOnboardingTourWithChild(
          <Text>{t('analytics.nav.databaseAnalysis')}</Text>,
          {
            options: ONBOARDING_FEATURES?.ANALYTICS_DATABASE_ANALYSIS,
            anchorPosition: 'downLeft',
          },
          viewTab === AnalyticsViewTab.DatabaseAnalysis,
          AnalyticsViewTab.DatabaseAnalysis,
        ),
      })
    }

    if (
      can(PermissionResource.Slowlog, PermissionAction.View, permissionTarget)
    ) {
      visibleTabs.push({
        value: AnalyticsViewTab.SlowLog,
        content: null,
        label: renderOnboardingTourWithChild(
          <Text>{t('analytics.nav.slowLog')}</Text>,
          {
            options: ONBOARDING_FEATURES?.ANALYTICS_SLOW_LOG,
            anchorPosition: 'downLeft',
          },
          viewTab === AnalyticsViewTab.SlowLog,
          AnalyticsViewTab.SlowLog,
        ),
      })
    }

    if (
      connectionType === ConnectionType.Cluster &&
      can(
        PermissionResource.ClusterMonitor,
        PermissionAction.View,
        permissionTarget,
      )
    ) {
      visibleTabs.unshift({
        value: AnalyticsViewTab.ClusterDetails,
        content: null,
        label: renderOnboardingTourWithChild(
          <Text>{t('analytics.nav.overview')}</Text>,
          {
            options: ONBOARDING_FEATURES?.ANALYTICS_OVERVIEW,
            anchorPosition: 'downLeft',
          },
          viewTab === AnalyticsViewTab.ClusterDetails,
          AnalyticsViewTab.ClusterDetails,
        ),
      })
    }

    return visibleTabs
  }, [t, viewTab, connectionType, can, permissionTarget])

  const handleTabChange = (id: string) => {
    if (viewTab === id) return

    if (id === AnalyticsViewTab.ClusterDetails) {
      history.push(Pages.clusterDetails(instanceId))
    }
    if (id === AnalyticsViewTab.SlowLog) {
      history.push(Pages.slowLog(instanceId))
    }
    if (id === AnalyticsViewTab.DatabaseAnalysis) {
      history.push(Pages.databaseAnalysis(instanceId))
    }
    dispatch(setAnalyticsViewTab(id as AnalyticsViewTab))
  }

  return (
    <Tabs
      tabs={tabs}
      value={viewTab}
      onChange={handleTabChange}
      data-testid="analytics-tabs"
    />
  )
}

export default AnalyticsTabs
