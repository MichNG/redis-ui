/* Focused diagnostic: why does clicking "Sign out" do nothing in a real browser? */
import { chromium } from 'playwright'

const BASE = 'http://localhost:5540'
const PROFILE_DIR = process.env.CHROMIUM_PROFILE_DIR

const context = await chromium.launchPersistentContext(PROFILE_DIR, {
  channel: 'chromium',
  headless: true,
  chromiumSandbox: false,
  viewport: { width: 1440, height: 900 },
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
})
const page = context.pages()[0] ?? (await context.newPage())

const requests = []
page.on('request', (r) => {
  if (r.url().includes('/auth/')) requests.push(`${r.method()} ${r.url()}`)
})

await page.goto(BASE, { waitUntil: 'load' })
const needsLogin = await page
  .waitForSelector('#username', { timeout: 8000 })
  .then(() => true)
  .catch(() => false)
if (needsLogin) {
  await page.fill('#username', 'alice')
  await page.fill('#password', 'alice123')
  await page.click('#kc-login')
  await page.waitForURL((u) => !u.toString().includes('/realms/'), { timeout: 30000 })
}
await page.waitForSelector('[data-testid="user-profile-btn"]', { timeout: 20000 })
await page.waitForTimeout(2000)

await page.click('[data-testid="user-profile-btn"]')
await page.waitForSelector('[data-testid="profile-sign-out"]', { timeout: 10000 })
await page.waitForTimeout(800)

// What does the DOM actually look like / how is it styled?
const info = await page.evaluate(() => {
  const el = document.querySelector('[data-testid="profile-sign-out"]')
  const cs = getComputedStyle(el)
  const parent = el.parentElement
  const pcs = getComputedStyle(parent)
  const r = el.getBoundingClientRect()
  return {
    tag: el.tagName,
    role: el.getAttribute('role'),
    pointerEvents: cs.pointerEvents,
    display: cs.display,
    visibility: cs.visibility,
    opacity: cs.opacity,
    parentPointerEvents: pcs.pointerEvents,
    parentTag: parent.tagName,
    parentState: parent.getAttribute('data-state'),
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    topElementAtCenter: (() => {
      const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return t ? `${t.tagName}[${t.getAttribute('data-testid') ?? ''}]` : null
    })(),
  }
})
console.log('sign-out item:', JSON.stringify(info, null, 2))

// Capture-phase listener to see whether a click even reaches it.
await page.evaluate(() => {
  window.__hits = []
  document.addEventListener(
    'click',
    (e) => {
      const t = e.target
      window.__hits.push(
        `${t.tagName}${t.closest?.('[data-testid="profile-sign-out"]') ? ' (inside sign-out)' : ''}`,
      )
    },
    true,
  )
})

const before = page.url()
await page.click('[data-testid="profile-sign-out"]')
await page.waitForTimeout(2500)
const after = page.url()
const hits = await page.evaluate(() => window.__hits)

console.log('\nurl before:', before)
console.log('url after :', after)
console.log('captured clicks:', JSON.stringify(hits))
console.log('auth requests:', JSON.stringify(requests))

await context.close()
