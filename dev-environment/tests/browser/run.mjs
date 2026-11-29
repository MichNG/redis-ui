/**
 * Browser-level verification of the OIDC/RBAC fork.
 *
 * Runs against the live stand on the HOST (so `localhost:5540` matches the
 * redirect URIs registered in Keycloak). Drives a real Chromium: sign in through
 * Keycloak, check what the identity sees, sign out, and confirm the app really
 * ends up unauthenticated.
 */
import { chromium } from 'playwright'
import { mkdirSync } from 'fs'

const BASE = process.env.RI_URL || 'http://localhost:5540'
const SHOTS = process.env.SHOT_DIR || 'screenshots'
const USER = process.env.RI_USER || 'alice'
const PASS = process.env.RI_PASS || 'alice123'
const HEADLESS = process.env.HEADED !== '1'

mkdirSync(SHOTS, { recursive: true })

const results = []
const check = (name, ok, detail = '') => {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`)
  console.log(results[results.length - 1])
  return ok
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Wait until either the Keycloak login form or the authenticated app is showing. */
const waitForEither = async (page, timeoutMs = 30000) => {
  const deadline = Date.now() + timeoutMs
  let state = 'pending'
  while (Date.now() < deadline) {
    const url = page.url()
    const hasLoginForm = (await page.locator('#username').count()) > 0
    if (hasLoginForm || url.includes('/realms/')) {
      state = 'idp'
    } else if (
      (await page.locator('[data-testid="user-profile-btn"]').count()) > 0 ||
      (await page.locator('[data-testid="databases-list"]').count()) > 0
    ) {
      state = 'app'
    }
    // NOTE: bare `#root` is NOT a signal -- it exists in every SPA state,
    // including the empty shell rendered while the auth gate redirects.
    if (state !== 'pending') break
    await sleep(300)
  }
  return state
}

const PROFILE_DIR = process.env.CHROMIUM_PROFILE_DIR
const context = await chromium.launchPersistentContext(PROFILE_DIR, {
  // `channel: 'chromium'` selects the full Chromium build instead of the
  // stripped headless shell, which cannot initialise its GPU process in this
  // sandboxed environment.
  channel: 'chromium',
  headless: HEADLESS,
  chromiumSandbox: false,
  viewport: { width: 1440, height: 900 },
  args: [
    '--no-sandbox',
    `--crash-dumps-dir=${PROFILE_DIR}/crash`,
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--disable-software-rasterizer',
    '--disable-features=Vulkan',
  ],
})
const page = context.pages()[0] ?? (await context.newPage())

const consoleErrors = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200))
})
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${String(e).slice(0, 200)}`))
page.on('requestfailed', (r) => {
  const f = r.failure()
  consoleErrors.push(`requestfailed ${r.url().slice(0, 120)} :: ${f?.errorText}`)
})

const shot = async (name) => {
  try {
    await page.screenshot({ path: `${SHOTS}/${name}.png` })
  } catch {
    /* page may be navigating */
  }
}

try {
  // ------------------------------------------------- 1. fresh browser: gate?
  await page.goto(BASE, { waitUntil: 'load' })
  const firstState = await waitForEither(page)
  await shot('01-fresh-visit')
  check(
    'a fresh (cookie-less) visit is sent to the IdP login',
    firstState === 'idp',
    `state=${firstState} url=${page.url()}`,
  )

  // ---------------------------------------------------------------- sign in
  let didLogin = false
  if (firstState === 'idp') {
    await page.locator('#username').fill(USER)
    await page.locator('#password').fill(PASS)
    await page.locator('#kc-login').click()
    await page.waitForURL((u) => !u.toString().includes('/realms/'), { timeout: 30000 })
    didLogin = true
  }
  await sleep(2500)
  await shot('02-after-login')
  check('login lands back on the app', !page.url().includes('/realms/'), `url=${page.url()}`)

  // ------------------------------------------------- identity on the header
  const profileBtn = page.locator('[data-testid="user-profile-btn"]').first()
  const profileVisible = await profileBtn
    .waitFor({ state: 'visible', timeout: 20000 })
    .then(() => true)
    .catch(() => false)
  check('BUG-3: the signed-in user is visible on the main page', profileVisible)
  await shot('03-user-visible')

  // ------------------------------------------------------------- sign out
  if (profileVisible) {
    await profileBtn.click()
    const signOut = page.locator('[data-testid="profile-sign-out"]').first()
    const menuOpened = await signOut
      .waitFor({ state: 'visible', timeout: 10000 })
      .then(() => true)
      .catch(() => false)
    check('the user menu opens and offers "Sign out"', menuOpened)
    await shot('04-menu-open')

    if (menuOpened) {
      await signOut.click()
      await sleep(4000)
      await shot('05-after-signout')
      const url = page.url()
      const onIdp = (await page.locator('#username').count()) > 0
      check(
        'BUG-1: clicking "Sign out" really signs out',
        onIdp || url.includes('/api/auth/login'),
        onIdp ? 'ended on the IdP login form' : `url=${url}`,
      )
    }
  }

  // --------------------------------------- re-entry must demand a login
  await page.goto(BASE, { waitUntil: 'load' })
  const reentry = await waitForEither(page)
  await shot('06-reentry')
  const appVisible = (await page.locator('[data-testid="user-profile-btn"]').count()) > 0
  check(
    'BUG-2: re-entry demands authentication (no silent re-login)',
    reentry === 'idp',
    `state=${reentry} url=${page.url()}`,
  )
  check(
    'BUG-2: the authenticated UI is not reachable without a session',
    !appVisible,
    `user-profile-btn present=${appVisible}`,
  )
} catch (error) {
  check('harness completed without throwing', false, String(error).slice(0, 250))
  await shot('99-error')
} finally {
  try {
    await context.close()
  } catch {
    /* ignore */
  }
}

if (consoleErrors.length) {
  console.log('\n--- browser console/network errors (first 10) ---')
  consoleErrors.slice(0, 10).forEach((e) => console.log(`  ! ${e}`))
}

const failed = results.filter((l) => l.startsWith('FAIL')).length
console.log(`\nSUMMARY: ${results.length - failed}/${results.length} checks passed`)
console.log(failed ? 'RESULT: FAIL' : 'RESULT: PASS')
process.exit(failed ? 1 : 0)
