import React, { useContext, useState } from 'react'
import { SignoutIcon } from '@redis-ui/icons'

import { useAppDispatch, useAppSelector } from 'uiSrc/slices/hooks'
import { authSelector } from 'uiSrc/slices/auth/auth'
import { updateUserConfigSettingsAction } from 'uiSrc/slices/user/user-settings'
import { buildAuthLogoutUrl } from 'uiSrc/constants/api'
import { Theme } from 'uiSrc/constants'
import { ThemeContext } from 'uiSrc/contexts/themeContext'
import { Menu } from 'uiSrc/components/base/layout/menu'
import { ProfileIcon } from 'uiSrc/components/base/layout/profile-icon/ProfileIcon'
import { OutsideClickDetector } from 'uiSrc/components/base/utils'
import { useTranslation } from 'uiSrc/i18n'

/**
 * User menu for OIDC sessions: shows the signed-in username and their effective
 * roles, lets the user switch the UI colour theme, and signs the user out of
 * both RedisInsight and the IdP session.
 *
 * The theme choice is written to the **user's own** settings row (the server
 * keys settings by user id), so it is a property of the profile and is never
 * inherited by the next user who signs in.
 */
export const OidcUserProfile = () => {
  const { user } = useAppSelector(authSelector)
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const { theme, changeTheme } = useContext(ThemeContext)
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

  const handleSelectTheme = (nextTheme: Theme) => {
    if (theme === nextTheme) {
      return
    }
    changeTheme(nextTheme)
    dispatch(updateUserConfigSettingsAction({ theme: nextTheme }))
  }

  return (
    <OutsideClickDetector onOutsideClick={() => setIsProfileOpen(false)}>
      {/*
        The wrapper MUST be a DOM element.
        `OutsideClickDetector` stamps "this click was inside me" onto the native
        event by cloning its child with onMouseDown/onMouseUp handlers, relying
        on React's synthetic events bubbling from the portal back up the React
        tree. Passing `<Menu>` directly puts those handlers on a component that
        does not forward them to a DOM node, so the stamp is never written, every
        mousedown inside the menu counts as an outside click, and the menu closes
        on mouseup -- which means the browser never dispatches a `click` to the
        item and the menu becomes impossible to use with a mouse.
        (No jsdom test can catch this: jsdom dispatches clicks directly.)
      */}
      <div>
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
            <Menu.Content.Label
              text={t('instanceHeader.theme')}
              data-testid="profile-theme-label"
            />
            <Menu.Content.Item
              role="presentation"
              text={t('instanceHeader.themeLight')}
              selected={theme === Theme.Light}
              onSelect={() => handleSelectTheme(Theme.Light)}
              data-testid="profile-theme-light"
            />
            <Menu.Content.Item
              role="presentation"
              text={t('instanceHeader.themeDark')}
              selected={theme === Theme.Dark}
              onSelect={() => handleSelectTheme(Theme.Dark)}
              data-testid="profile-theme-dark"
            />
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
      </div>
    </OutsideClickDetector>
  )
}

export default OidcUserProfile
