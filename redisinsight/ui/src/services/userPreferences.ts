import BrowserStorageItem, { AppStorageItem } from 'uiSrc/constants/storage'
import { localStorageService, sessionStorageService } from './storage'

/**
 * Helpers that keep user profiles independent in the browser.
 *
 * RedisInsight is a single-page app whose *route* is the current tab and whose
 * per-instance UI state is cached in `localStorage` **and** `sessionStorage`
 * (the selected DB index and the CLI client uuid live in sessionStorage). Those
 * caches are shared by the whole browser, so without this module the next
 * identity to sign in on the same machine could inherit the previous user's home
 * workspace, selected DB index, browser view, CLI session/client, ...
 *
 * The server is the source of truth for durable preferences (theme, language)
 * and now keys them by user id. This module only guards the ephemeral,
 * client-side cache: it remembers who was last signed in and clears the
 * profile-scoped cache when that identity changes.
 */

/** Exact keys that describe "where the previous user was / how they viewed it". */
const PROFILE_EXACT_KEYS: string[] = [
  BrowserStorageItem.homePage,
  BrowserStorageItem.browserViewType,
  BrowserStorageItem.browserSearchMode,
  BrowserStorageItem.browserShownColumns,
  BrowserStorageItem.cliInputHistory,
  BrowserStorageItem.cliClientUuid,
  BrowserStorageItem.cliResizableContainer,
  BrowserStorageItem.wbClientUuid,
  BrowserStorageItem.wbInputHistory,
  BrowserStorageItem.wbCommandsHistory,
  BrowserStorageItem.wbCleanUp,
  BrowserStorageItem.selectedAiChat,
  BrowserStorageItem.aiChatSession,
  AppStorageItem.returnUrl,
]

/** Key prefixes whose whole family is profile-scoped (e.g. `dbIndex_<id>`). */
const PROFILE_KEY_PREFIXES: string[] = [
  BrowserStorageItem.dbIndex,
  BrowserStorageItem.dbConfig,
  BrowserStorageItem.wbTsResultPreferences,
  BrowserStorageItem.valueDecoderRules,
]

const envKey: string | undefined = (window as any).__RI_PROXY_PATH__

const stripEnvKey = (key: string): string =>
  envKey && key.startsWith(`${envKey}_`) ? key.slice(envKey.length + 1) : key

export const getLastAuthUserId = (): string | null =>
  localStorageService.get(BrowserStorageItem.lastAuthUserId) || null

export const setLastAuthUserId = (userId: string): void => {
  localStorageService.set(BrowserStorageItem.lastAuthUserId, userId)
}

/**
 * True when `userId` is a different identity than the last one recorded in this
 * browser. A missing marker means "first run / unknown" and never counts as a
 * switch (we must not wipe a returning single-user profile).
 */
export const isDifferentAuthUser = (userId?: string | null): boolean => {
  if (!userId) {
    return false
  }
  const previous = getLastAuthUserId()
  return !!previous && previous !== userId
}

const clearProfileKeysFromStorage = (
  storageService: typeof localStorageService,
): void => {
  PROFILE_EXACT_KEYS.forEach((key) => storageService.remove(key))

  const storage = storageService.getAll()
  const keysToRemove: string[] = []
  for (let index = 0; index < storage.length; index += 1) {
    const storageKey = storage.key(index)
    if (!storageKey) {
      continue
    }
    const bare = stripEnvKey(storageKey)
    if (PROFILE_KEY_PREFIXES.some((prefix) => bare.startsWith(prefix))) {
      keysToRemove.push(storageKey)
    }
  }
  keysToRemove.forEach((key) => storage.removeItem(key))
}

/** Remove the ephemeral, profile-scoped client cache (safe, idempotent). */
export const clearProfileScopedBrowserState = (): void => {
  try {
    // localStorage: workspace, cached view preferences, ...
    clearProfileKeysFromStorage(localStorageService)
    // sessionStorage: the selected DB index (`dbIndex_<id>`) and the CLI client
    // uuid are kept here; leaving them behind is exactly how one user's index
    // would be inherited by the next.
    clearProfileKeysFromStorage(sessionStorageService)
  } catch (error) {
    // Best-effort: never let cache cleanup break sign-in.
    console.error('Failed to clear profile-scoped browser state', error)
  }
}
