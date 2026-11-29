import React, { useState } from 'react'
import { SignoutIcon } from '@redis-ui/icons'

import { useAppDispatch, useAppSelector } from 'uiSrc/slices/hooks'
import { authSelector, logoutAuthAction } from 'uiSrc/slices/auth/auth'
import { Menu } from 'uiSrc/components/base/layout/menu'
import { ProfileIcon } from 'uiSrc/components/base/layout/profile-icon/ProfileIcon'
import { OutsideClickDetector } from 'uiSrc/components/base/utils'

/**
 * User menu for OIDC sessions: shows the signed-in username and their effective
 * roles, and signs the user out of both RedisInsight and the IdP session.
 */
export const OidcUserProfile = () => {
  const dispatch = useAppDispatch()
  const { user } = useAppSelector(authSelector)
  const [isProfileOpen, setIsProfileOpen] = useState(false)

  if (!user) {
    return null
  }

  const handleClickSignOut = () => {
    setIsProfileOpen(false)
    dispatch(
      logoutAuthAction((logoutUrl) => {
        // `logoutUrl` is null in single-user / IdP-less setups.
        window.location.href = logoutUrl ?? '/'
      }),
    )
  }

  const handleToggleProfile = () => setIsProfileOpen((value) => !value)

  return (
    <OutsideClickDetector onOutsideClick={() => setIsProfileOpen(false)}>
      <Menu open={isProfileOpen}>
        <Menu.Trigger
          withButton
          onClick={handleToggleProfile}
          data-testid="user-profile-btn"
        >
          <ProfileIcon
            size="L"
            fullName={user.username}
            role="presentation"
            style={{ cursor: 'pointer' }}
          />
        </Menu.Trigger>
        <Menu.Content
          data-testid="user-profile-popover-content"
          style={{ minWidth: 330 }}
        >
          <Menu.Content.Label
            text={user.username}
            data-testid="profile-username"
          />
          {!!user.roles?.length && (
            <Menu.Content.Label
              text={user.roles.join(', ')}
              data-testid="profile-roles"
            />
          )}
          <Menu.Content.Separator />
          <Menu.Content.Item
            role="presentation"
            subHead="Sign out"
            text=""
            icon={SignoutIcon}
            onClick={handleClickSignOut}
            data-testid="profile-sign-out"
          />
          <Menu.Content.DropdownArrow />
        </Menu.Content>
      </Menu>
    </OutsideClickDetector>
  )
}

export default OidcUserProfile
