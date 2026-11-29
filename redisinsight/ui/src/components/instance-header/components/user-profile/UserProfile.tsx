import React from 'react'
import { useAppSelector } from 'uiSrc/slices/hooks'
import { FeatureFlags } from 'uiSrc/constants'
import { OAuthSocialSource } from 'uiSrc/slices/interfaces'
import { OAuthUserProfile } from 'uiSrc/components'
import { appFeatureFlagsFeaturesSelector } from 'uiSrc/slices/app/features'
import { authSelector } from 'uiSrc/slices/auth/auth'
import { FlexItem } from 'uiSrc/components/base/layout/flex'
import { CloudUserProfile } from './CloudUserProfile'
import { OidcUserProfile } from './OidcUserProfile'

const UserProfile = () => {
  const {
    [FeatureFlags.envDependent]: envDependentFeature,
    [FeatureFlags.cloudAds]: cloudAds,
    [FeatureFlags.cloudSso]: cloudSso,
  } = useAppSelector(appFeatureFlagsFeaturesSelector)
  const { authEnabled, user } = useAppSelector(authSelector)

  // OIDC session: show the Identity Provider identity + sign out. Single-user
  // builds keep `authEnabled === false` and fall through to the existing UI.
  if (authEnabled && user) {
    return (
      <FlexItem style={{ marginLeft: 16 }}>
        <OidcUserProfile />
      </FlexItem>
    )
  }

  if (!envDependentFeature?.flag) {
    return (
      <FlexItem style={{ marginLeft: 16 }}>
        <CloudUserProfile />
      </FlexItem>
    )
  }

  if (cloudAds?.flag && cloudSso?.flag) {
    return (
      <FlexItem style={{ marginLeft: 16 }}>
        <OAuthUserProfile source={OAuthSocialSource.UserProfile} />
      </FlexItem>
    )
  }

  return null
}

export default UserProfile
