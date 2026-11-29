import React, { useState } from 'react'
import { SignoutIcon } from '@redis-ui/icons'

import { useAppSelector } from 'uiSrc/slices/hooks'
import { authSelector } from 'uiSrc/slices/auth/auth'
import { buildAuthLogoutUrl } from 'uiSrc/constants/api'
import { Menu } from 'uiSrc/components/base/layout/menu'
import { ProfileIcon } from 'uiSrc/components/base/layout/profile-icon/ProfileIcon'
import { OutsideClickDetector } from 'uiSrc/components/base/utils'

/**
 * User menu for OIDC sessions: shows the signed-in username and their effective
 * roles, and signs the user out of both RedisInsight and the IdP session.
 */
export const OidcUserProfile = () => {
  const { user } = useAppSelector(authSelector)
  const [isProfileOpen, setIsProfileOpen] = useState(false)

  if (!user) {
    return null
  }

  /**
   * Sign-out is a **full-page navigation** to a backend route that destroys the
   * session server-side and redirects to the IdP end-session endpoint.
   *
   * An earlier implementation called `POST /api/auth/logout` and then assigned
   * the returned IdP URL. If that request failed, the client fell back to `/`
   * while the session cookie was still valid, so the UI merely *looked* signed
   * out (and silently signed back in). Following a link cannot fail that way.
   */
  const handleClickSignOut = () => {
    setIsProfileOpen(false)
    window.location.href = buildAuthLogoutUrl()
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
