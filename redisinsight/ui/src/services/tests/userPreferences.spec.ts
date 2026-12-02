import BrowserStorageItem from 'uiSrc/constants/storage'
import { localStorageService, sessionStorageService } from 'uiSrc/services'
import {
  clearProfileScopedBrowserState,
  getLastAuthUserId,
  isDifferentAuthUser,
  setLastAuthUserId,
} from 'uiSrc/services/userPreferences'

describe('userPreferences', () => {
  beforeEach(() => {
    localStorageService.getAll().clear()
    sessionStorageService.getAll().clear()
  })

  it('records and reports the last authenticated user id', () => {
    expect(getLastAuthUserId()).toBeNull()

    setLastAuthUserId('user-a')

    expect(getLastAuthUserId()).toBe('user-a')
    expect(isDifferentAuthUser('user-a')).toBe(false)
    expect(isDifferentAuthUser('user-b')).toBe(true)
  })

  it('does not treat a missing marker or a missing user as a switch', () => {
    expect(isDifferentAuthUser('user-b')).toBe(false)
    expect(isDifferentAuthUser(null)).toBe(false)
    expect(isDifferentAuthUser(undefined)).toBe(false)
  })

  it('clears profile-scoped browser state but keeps durable preferences', () => {
    localStorageService.set(BrowserStorageItem.homePage, '/')
    localStorageService.set(`${BrowserStorageItem.dbIndex}instance-1`, 3)
    localStorageService.set(BrowserStorageItem.browserViewType, 'tree')
    localStorageService.set(BrowserStorageItem.theme, 'DARK')
    localStorageService.set(BrowserStorageItem.lastAuthUserId, 'user-a')
    // The selected index and CLI client uuid live in sessionStorage.
    sessionStorageService.set(`${BrowserStorageItem.dbIndex}instance-1`, 3)
    sessionStorageService.set(BrowserStorageItem.cliClientUuid, 'cli-uuid')

    clearProfileScopedBrowserState()

    expect(localStorageService.get(BrowserStorageItem.homePage)).toBeNull()
    expect(
      localStorageService.get(`${BrowserStorageItem.dbIndex}instance-1`),
    ).toBeNull()
    expect(
      localStorageService.get(BrowserStorageItem.browserViewType),
    ).toBeNull()
    // sessionStorage is cleared too, so the next user does not inherit the
    // selected index or a stale CLI client reference.
    expect(
      sessionStorageService.get(`${BrowserStorageItem.dbIndex}instance-1`),
    ).toBeNull()
    expect(
      sessionStorageService.get(BrowserStorageItem.cliClientUuid),
    ).toBeNull()
    // Theme is a durable, server-backed preference: never dropped here.
    expect(localStorageService.get(BrowserStorageItem.theme)).toBe('DARK')
    expect(localStorageService.get(BrowserStorageItem.lastAuthUserId)).toBe(
      'user-a',
    )
  })
})
