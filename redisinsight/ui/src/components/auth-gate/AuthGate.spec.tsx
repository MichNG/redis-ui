import React from 'react'
import { cloneDeep, set } from 'lodash'
import {
  cleanup,
  initialStateDefault,
  mockedStore,
  mockStore,
  mockWindowLocation,
  render,
  screen,
  waitFor,
} from 'uiSrc/utils/test-utils'
import AuthGate from './AuthGate'

let store: typeof mockedStore

const stateWith = (auth: Record<string, unknown>) =>
  set(cloneDeep(initialStateDefault), 'auth', {
    authEnabled: false,
    rbacEnabled: false,
    user: null,
    permissions: [],
    loading: false,
    error: '',
    authChecked: false,
    ...auth,
  })

beforeEach(() => {
  cleanup()
  store = cloneDeep(mockedStore)
  store.clearActions()
  mockWindowLocation()
})

describe('AuthGate', () => {
  it('renders children in single-user mode (authEnabled = false)', () => {
    render(
      <AuthGate>
        <div data-testid="protected">app</div>
      </AuthGate>,
      { store: mockStore(stateWith({ authEnabled: false })) },
    )

    expect(screen.getByTestId('protected')).toBeInTheDocument()
  })

  it('does NOT redirect before the identity probe completed', () => {
    render(
      <AuthGate>
        <div data-testid="protected">app</div>
      </AuthGate>,
      {
        store: mockStore(
          stateWith({ authEnabled: true, authChecked: false, user: null }),
        ),
      },
    )

    expect(screen.getByTestId('protected')).toBeInTheDocument()
  })

  it('renders children when a user is present', () => {
    render(
      <AuthGate>
        <div data-testid="protected">app</div>
      </AuthGate>,
      {
        store: mockStore(
          stateWith({
            authEnabled: true,
            authChecked: true,
            user: { username: 'alice', userId: 'u', groups: [], roles: [] },
          }),
        ),
      },
    )

    expect(screen.getByTestId('protected')).toBeInTheDocument()
  })

  it('hides the UI and redirects to the login endpoint when there is no session', async () => {
    const setHref = mockWindowLocation()

    render(
      <AuthGate>
        <div data-testid="protected">app</div>
      </AuthGate>,
      {
        store: mockStore(
          stateWith({ authEnabled: true, authChecked: true, user: null }),
        ),
      },
    )

    // The whole point: nothing that looks like a signed-in app is rendered.
    expect(screen.queryByTestId('protected')).not.toBeInTheDocument()

    await waitFor(() => expect(setHref).toHaveBeenCalled())
    expect(String(setHref.mock.calls[0][0])).toContain('auth/login')
  })
})
