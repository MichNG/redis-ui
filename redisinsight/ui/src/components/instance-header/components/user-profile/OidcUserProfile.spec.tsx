import React from 'react'
import { cloneDeep, set } from 'lodash'
import {
  act,
  cleanup,
  fireEvent,
  initialStateDefault,
  mockedStore,
  mockStore,
  mockWindowLocation,
  render,
  screen,
  waitFor,
} from 'uiSrc/utils/test-utils'
import { Theme } from 'uiSrc/constants'
import { updateUserConfigSettingsAction } from 'uiSrc/slices/user/user-settings'
import OidcUserProfile from './OidcUserProfile'

jest.mock('uiSrc/slices/user/user-settings', () => {
  const original = jest.requireActual('uiSrc/slices/user/user-settings')
  return {
    ...original,
    updateUserConfigSettingsAction: jest.fn(() => ({ type: 'TEST_ACTION' })),
  }
})

let store: typeof mockedStore

const stateWithUser = (
  user: unknown = {
    username: 'alice',
    userId: 'u-1',
    groups: ['/ri-admin'],
    roles: ['global_admin'],
  },
) =>
  set(cloneDeep(initialStateDefault), 'auth', {
    authEnabled: true,
    rbacEnabled: true,
    user,
    permissions: [],
    loading: false,
    error: '',
    authChecked: true,
  })

beforeEach(() => {
  cleanup()
  store = cloneDeep(mockedStore)
  store.clearActions()
})

describe('OidcUserProfile', () => {
  it('renders nothing when there is no user', () => {
    render(<OidcUserProfile />, { store: mockStore(stateWithUser(null)) })

    expect(screen.queryByTestId('user-profile-btn')).not.toBeInTheDocument()
  })

  it('opens the menu and shows the signed-in username and roles', async () => {
    render(<OidcUserProfile />, { store: mockStore(stateWithUser()) })

    await act(async () => {
      fireEvent.click(screen.getByTestId('user-profile-btn'))
    })

    await waitFor(() =>
      expect(
        screen.queryByTestId('user-profile-popover-content'),
      ).toBeInTheDocument(),
    )

    expect(screen.getByTestId('profile-username')).toHaveTextContent('alice')
    expect(screen.getByTestId('profile-roles')).toHaveTextContent(
      'global_admin',
    )
    expect(screen.getByTestId('profile-sign-out')).toBeInTheDocument()
  })

  it('switches the UI theme from the profile menu and persists it per user', async () => {
    render(<OidcUserProfile />, { store: mockStore(stateWithUser()) })

    await act(async () => {
      fireEvent.click(screen.getByTestId('user-profile-btn'))
    })
    await waitFor(() =>
      expect(
        screen.queryByTestId('user-profile-popover-content'),
      ).toBeInTheDocument(),
    )

    expect(screen.getByTestId('profile-theme-light')).toBeInTheDocument()
    expect(screen.getByTestId('profile-theme-dark')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByTestId('profile-theme-dark'))
    })

    // The choice is written to the signed-in user's own settings row.
    expect(updateUserConfigSettingsAction).toHaveBeenCalledWith({
      theme: Theme.Dark,
    })
  })

  it('navigates to the logout endpoint when the sign-out item is clicked', async () => {
    const setHref = mockWindowLocation()

    render(<OidcUserProfile />, { store: mockStore(stateWithUser()) })

    await act(async () => {
      fireEvent.click(screen.getByTestId('user-profile-btn'))
    })
    await waitFor(() =>
      expect(
        screen.queryByTestId('user-profile-popover-content'),
      ).toBeInTheDocument(),
    )

    await act(async () => {
      fireEvent.click(screen.getByTestId('profile-sign-out'))
    })

    // The whole point: a real navigation to the server-side logout route, so a
    // failed request can never leave the session cookie alive.
    await waitFor(() => expect(setHref).toHaveBeenCalled())
    expect(String(setHref.mock.calls[0][0])).toContain('auth/logout')
  })
})
