/**
 * RBAC data-plane enforcement matrix.
 *
 * The point of this suite: prove that a read-only role cannot mutate Redis,
 * and that a scoped role cannot mutate outside its scope. It asserts BOTH
 * directions (allow and deny), because a matrix that only checks denials would
 * pass even if RBAC blocked everything.
 *
 *   node tests/integration/permissions.mjs
 */
import {
  loginAs,
  listDatabases,
  findDatabase,
  CONFIG,
  USERS,
} from '../lib/stand.mjs'
import { Checks } from '../lib/util.mjs'

const checks = new Checks('rbac data-plane matrix')

const KEY = 'rbac:matrix'

const admin = await loginAs(CONFIG.riUrl, 'alice', USERS.alice.password)
const { databases } = await listDatabases(admin)
const alpha = findDatabase(databases, 'sentinel-alpha')
const beta = findDatabase(databases, 'sentinel-beta')

if (!alpha || !beta) {
  console.error('seed the stand first: node tests/integration/run.mjs')
  process.exit(1)
}

const sessions = {
  alice: admin,
  bob: await loginAs(CONFIG.riUrl, 'bob', USERS.bob.password),
  carol: await loginAs(CONFIG.riUrl, 'carol', USERS.carol.password),
  dave: await loginAs(CONFIG.riUrl, 'dave', USERS.dave.password),
}

const expect = (res, status, label) => {
  if (res.status !== status) {
    throw new Error(
      `${label}: expected HTTP ${status}, got ${res.status} ${String(res.body ?? '').slice(0, 140)}`,
    )
  }
  return `HTTP ${res.status}`
}

const act = (who, method, instanceId, path, body) =>
  sessions[who][method](`/api/databases/${instanceId}${path}`, body === undefined ? {} : { body })

// ---------------------------------------------------------------------------
// 1. read-only role: reads allowed, every mutation denied
// ---------------------------------------------------------------------------
await checks.run('viewer CAN read the slow log (slowlog.view)', async () =>
  expect(await act('bob', 'get', alpha.id, '/slow-logs'), 200, 'viewer slow-logs'),
)

await checks.run('viewer CANNOT create a key (browser.create)', async () =>
  expect(await act('bob', 'post', alpha.id, '/string', { keyName: KEY, value: 'v' }), 403, 'viewer create key'),
)

await checks.run('viewer CANNOT rename a key (browser.edit)', async () =>
  expect(await act('bob', 'patch', alpha.id, '/keys/name', { keyName: KEY, newKeyName: `${KEY}2` }), 403, 'viewer edit key'),
)

await checks.run('viewer CANNOT change a key TTL (browser.edit)', async () =>
  expect(await act('bob', 'patch', alpha.id, '/keys/ttl', { keyName: KEY, ttl: 60 }), 403, 'viewer ttl'),
)

await checks.run('viewer CANNOT delete a key (browser.delete)', async () =>
  expect(await act('bob', 'del', alpha.id, '/keys', { keyNames: [KEY, `${KEY}2`] }), 403, 'viewer delete key'),
)

await checks.run('viewer CANNOT open a CLI client (workbench.execute)', async () =>
  expect(await act('bob', 'post', alpha.id, '/cli', {}), 403, 'viewer cli'),
)

await checks.run('viewer CANNOT reset the slow log (slowlog.edit)', async () =>
  expect(await act('bob', 'del', alpha.id, '/slow-logs'), 403, 'viewer reset slowlog'),
)

await checks.run('viewer CANNOT run a bulk import (bulk_actions.create)', async () =>
  expect(
    await act('bob', 'post', alpha.id, '/bulk-actions/import', {}),
    403,
    'viewer bulk import',
  ),
)

// ---------------------------------------------------------------------------
// 2. admin: the same operations succeed
// ---------------------------------------------------------------------------
await checks.run('admin CAN create a key', async () =>
  expect(await act('alice', 'post', alpha.id, '/string', { keyName: KEY, value: 'v' }), 201, 'admin create key'),
)

await checks.run('admin CAN rename a key', async () =>
  expect(await act('alice', 'patch', alpha.id, '/keys/name', { keyName: KEY, newKeyName: `${KEY}2` }), 200, 'admin rename'),
)

await checks.run('admin CAN delete a key', async () =>
  expect(await act('alice', 'del', alpha.id, '/keys', { keyNames: [KEY, `${KEY}2`] }), 200, 'admin delete key'),
)

await checks.run('admin CAN open a CLI client', async () => {
  const res = await act('alice', 'post', alpha.id, '/cli', {})
  expect(res, 201, 'admin cli')
  const uuid = res.json?.uuid
  if (uuid) {
    await act('alice', 'del', alpha.id, `/cli/${uuid}`).catch(() => {})
  }
  return `HTTP ${res.status}`
})

// ---------------------------------------------------------------------------
// 3. operator: data plane yes, fleet management no
// ---------------------------------------------------------------------------
await checks.run('operator CAN create a key (browser:ALL)', async () =>
  expect(await act('carol', 'post', alpha.id, '/string', { keyName: KEY, value: 'v' }), 201, 'operator create'),
)

await checks.run('operator CAN delete a key', async () =>
  expect(await act('carol', 'del', alpha.id, '/keys', { keyNames: [KEY] }), 200, 'operator delete'),
)

await checks.run('operator CANNOT add a database (database.create)', async () => {
  const res = await sessions.carol.post('/api/databases', {
    body: { name: 'should-not-exist', host: 'localhost', port: 6379 },
  })
  return expect(res, 403, 'operator create database')
})

// ---------------------------------------------------------------------------
// 4. scope beats action: the same action is allowed in one cluster, denied in the other
// ---------------------------------------------------------------------------
await checks.run('scoped admin CAN create a key on its own cluster (alpha)', async () => {
  const res = await act('dave', 'post', alpha.id, '/string', { keyName: KEY, value: 'v' })
  expect(res, 201, 'dave create on alpha')
  await act('dave', 'del', alpha.id, '/keys', { keyNames: [KEY] }).catch(() => {})
  return `HTTP ${res.status}`
})

await checks.run('scoped admin CANNOT create a key on the other cluster (beta)', async () =>
  expect(await act('dave', 'post', beta.id, '/string', { keyName: KEY, value: 'v' }), 403, 'dave create on beta'),
)

await checks.run('scoped read-only CANNOT delete a key on beta (browser.delete not granted)', async () =>
  expect(await act('dave', 'del', beta.id, '/keys', { keyNames: [KEY] }), 403, 'dave delete on beta'),
)

// ---------------------------------------------------------------------------
// 5. logical DB index scope (`scope.indexes`): allow-list per role
//    dave's beta-readonly role is scoped to indexes [0, 1]; his alpha-admin
//    role has no index restriction.
// ---------------------------------------------------------------------------
const withIndex = (who, method, instanceId, path, index, body) =>
  sessions[who][method](`/api/databases/${instanceId}${path}`, {
    body,
    headers: { 'ri-db-index': String(index) },
  })

await checks.run('index scope: allowed index on beta (0) -> 200', async () =>
  expect(await withIndex('dave', 'get', beta.id, '/slow-logs', 0), 200, 'dave beta index 0'),
)

await checks.run('index scope: second allowed index on beta (1) -> 200', async () =>
  expect(await withIndex('dave', 'get', beta.id, '/slow-logs', 1), 200, 'dave beta index 1'),
)

await checks.run('index scope: index outside the allow-list on beta (5) -> 403', async () =>
  expect(await withIndex('dave', 'get', beta.id, '/slow-logs', 5), 403, 'dave beta index 5'),
)

await checks.run('index scope: no restriction on alpha (5) -> 200', async () =>
  expect(await withIndex('dave', 'get', alpha.id, '/slow-logs', 5), 200, 'dave alpha index 5'),
)

await checks.run('index scope: an unrestricted role (alice) may use any index', async () =>
  expect(await withIndex('alice', 'get', beta.id, '/slow-logs', 9), 200, 'alice beta index 9'),
)

// ---------------------------------------------------------------------------
// cleanup
// ---------------------------------------------------------------------------
await act('alice', 'del', alpha.id, '/keys', { body: { keyNames: [KEY, `${KEY}2`] } }).catch(() => {})

const failed = checks.failed.length
checks.summary()
process.exit(failed ? 1 : 0)
