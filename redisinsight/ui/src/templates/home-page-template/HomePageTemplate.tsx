import React from 'react'
import { useAppSelector } from 'uiSrc/slices/hooks'

import { ExplorePanelTemplate } from 'uiSrc/templates'
import HomeTabs from 'uiSrc/components/home-tabs'
import { appFeatureFlagsFeaturesSelector } from 'uiSrc/slices/app/features'
import { FeatureFlags } from 'uiSrc/constants'
import { FeatureFlagComponent, OAuthUserProfile } from 'uiSrc/components'
import { OAuthSocialSource } from 'uiSrc/slices/interfaces'
import { RedisToolsTrigger, InsightsTrigger } from 'uiSrc/components/triggers'
import UserProfile from 'uiSrc/components/instance-header/components/user-profile/UserProfile'
import { authSelector } from 'uiSrc/slices/auth/auth'

import { FlexGroup, FlexItem } from 'uiSrc/components/base/layout/flex'
import { ProgressBarLoader } from 'uiSrc/components/base/display'
import {
  ExplorePanelWrapper,
  PageDefaultHeader,
  PageWrapper,
} from './HomePageTemplate.styles'
import { instancesSelector as databaseInstancesSelector } from 'uiSrc/slices/instances/instances'
import { instancesSelector as rdiInstancesSelector } from 'uiSrc/slices/rdi/instances'

export interface Props {
  children: React.ReactNode
}

const HomePageTemplate = (props: Props) => {
  const { children } = props

  const { [FeatureFlags.redisTools]: redisToolsFeature } = useAppSelector(
    appFeatureFlagsFeaturesSelector,
  )
  const isRedisToolsAvailable = !!redisToolsFeature?.flag

  const { loading: instancesLoading } = useAppSelector(
    databaseInstancesSelector,
  )
  const { loading: rdiLoading } = useAppSelector(rdiInstancesSelector)
  const { authEnabled } = useAppSelector(authSelector)

  const loading = instancesLoading || rdiLoading

  return (
    <>
      {loading && (
        <ProgressBarLoader
          color="primary"
          data-testid="progress-key-stream"
          absolute
        />
      )}
      <PageDefaultHeader align="center" justify="between" gap="l">
        <HomeTabs />
        <FlexGroup align="center" justify="end" gap="l">
          {isRedisToolsAvailable && (
            <FlexItem>
              <RedisToolsTrigger />
            </FlexItem>
          )}
          <FlexItem>
            <InsightsTrigger source="home page" />
          </FlexItem>
          {/* OIDC deployments show the signed-in identity (and sign-out) on the
              main page too, not only inside the instance header. `UserProfile`
              falls through to the existing cloud/SSO variants otherwise. */}
          {authEnabled ? (
            <UserProfile />
          ) : (
            <FeatureFlagComponent
              name={[FeatureFlags.cloudSso, FeatureFlags.cloudAds]}
            >
              <FlexItem data-testid="home-page-sso-profile">
                <OAuthUserProfile source={OAuthSocialSource.UserProfile} />
              </FlexItem>
            </FeatureFlagComponent>
          )}
        </FlexGroup>
      </PageDefaultHeader>
      <PageWrapper>
        <ExplorePanelWrapper>
          <ExplorePanelTemplate>{children}</ExplorePanelTemplate>
        </ExplorePanelWrapper>
      </PageWrapper>
    </>
  )
}

export default React.memo(HomePageTemplate)
