/**
 * Issue 3: restricted controls must be hidden or disabled in the real UI.
 *
 * Runs the same flow for a read-only user and an admin, so the assertions prove
 * the gate actually discriminates (a control that is hidden for everyone would
 * pass a "hidden for viewer" check but is just as wrong).
 *
 *   node tests/browser/gating.mjs
 */
import { chromium } from 'playwright'
import { mkdirSync } from 'fs'

const BASE = process.env.RI_URL || 'http://localhost:5540'
const SHOTS = process.env.SHOT_DIR || 'screenshots'
const PROFILE_DIR = process.env.CHROMIUM_PROFILE_DIR

mkdirSync(SHOTS, { recursive: true })

const results = []
const check = (name, ok, detail = '') => {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' :: ' + detail : ''}`)
  console.log(results[results.length - 1])
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const run = async (user, pass) => {
  const context = await chromium.launchPersistentContext(
    `${PROFILE_DIR}-${user}`,
    {
      channel: 'chromium',
      headless: true,
      chromiumSandbox: false,
      viewport: { width: 1440, height: 900 },
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    },
  )
  const page = context.pages()[0] ?? (await context.newPage())

  try {
    await page.goto(BASE, { waitUntil: 'load' })
    const needsLogin = await page
      .waitForSelector('#username', { timeout: 10000 })
      .then(() => true)
      .catch(() => false)
    if (needsLogin) {
      await page.fill('#username', user)
      await page.fill('#password', pass)
      await page.click('#kc-login')
      await page.waitForURL((u) => !u.toString().includes('/realms/'), { timeout: 30000 })
    }

    // home page
    await page.waitForSelector('[data-testid="user-profile-btn"]', { timeout: 20000 })
    await sleep(2500)
    const addDb = await page.locator('[data-testid="add-redis-database-short"]').count()
    await page.screenshot({ path: `${SHOTS}/gating-${user}-home.png` })

    // open the first database (browser page)
    const row = page.getByText('sentinel-alpha', { exact: false }).first()
    const opened = await row
      .click({ timeout: 15000 })
      .then(() => true)
      .catch(() => false)
    await sleep(4000)
    const addKey = await page.locator('[data-testid="btn-add-key"]').count()
    const bulk = await page.locator('[data-testid="btn-bulk-actions"]').count()

    // The DB-index selector must be USABLE by a read-only role: switching the
    // browsed keyspace is navigation, not an instance edit.
    const indexBtn = page.locator('[data-testid="change-index-btn"]')
    const indexBtnCount = await indexBtn.count()
    const indexBtnDisabled =
      indexBtnCount > 0 ? await indexBtn.first().isDisabled() : null

    await page.screenshot({ path: `${SHOTS}/gating-${user}-browser.png` })

    return {
      addDb,
      addKey,
      bulk,
      indexBtnCount,
      indexBtnDisabled,
      opened,
      url: page.url(),
    }
  } finally {
    await context.close().catch(() => {})
  }
}

try {
  const viewer = await run('bob', 'bob123')
  const admin = await run('alice', 'alice123')

  console.log('\nobserved:', JSON.stringify({ viewer, admin }, null, 2), '\n')

  check(
    'viewer does NOT see "Add database"',
    viewer.addDb === 0,
    `count=${viewer.addDb}`,
  )
  check(
    'admin DOES see "Add database" (control)',
    admin.addDb > 0,
    `count=${admin.addDb}`,
  )
  check(
    'viewer does NOT see "Add key"',
    viewer.addKey === 0,
    `count=${viewer.addKey} url=${viewer.url}`,
  )
  check(
    'admin DOES see "Add key" (control)',
    admin.addKey > 0,
    `count=${admin.addKey} url=${admin.url}`,
  )
  check(
    'viewer does NOT see the bulk-actions entry',
    viewer.bulk === 0,
    `count=${viewer.bulk}`,
  )
  check(
    'admin DOES see the bulk-actions entry (control)',
    admin.bulk > 0,
    `count=${admin.bulk}`,
  )

  check(
    'viewer CAN use the database-index selector (navigation, not an edit)',
    viewer.indexBtnCount > 0 && viewer.indexBtnDisabled === false,
    `count=${viewer.indexBtnCount} disabled=${viewer.indexBtnDisabled}`,
  )
  check(
    'admin CAN use the database-index selector (control)',
    admin.indexBtnCount > 0 && admin.indexBtnDisabled === false,
    `count=${admin.indexBtnCount} disabled=${admin.indexBtnDisabled}`,
  )
} catch (error) {
  check('harness completed without throwing', false, String(error).slice(0, 250))
}

const failed = results.filter((l) => l.startsWith('FAIL')).length
console.log(`\nSUMMARY: ${results.length - failed}/${results.length} checks passed`)
console.log(failed ? 'RESULT: FAIL' : 'RESULT: PASS')
process.exit(failed ? 1 : 0)
