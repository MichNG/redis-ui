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
import OidcUserProfile from './OidcUserProfile'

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
