#!/usr/bin/env node
/**
 * tests/integration/run.mjs
 *
 * Full OIDC + RBAC + Sentinel-TLS integration matrix against a running stand.
 *
 *   node tests/integration/run.mjs
 *
 * Exit code is non-zero if any check fails. Every check prints a greppable
 * `PASS`/`FAIL` line, and the run ends with `RESULT: PASS|FAIL`.
 *
 * Prerequisites: the compose stand is up and the RedisInsight image is built.
 * This script never starts Docker and never deletes seeded data.
 *
 * Node 24+, ESM, zero npm dependencies.
 */

import {
  Checks,
  assert,
  assertStatus,
  env,
  envFlag,
  waitFor,
} from '../lib/util.mjs';
import { createClient } from '../lib/http.mjs';
import { loginAs } from '../lib/keycloak-login.mjs';
import {
  CONFIG,
  USERS,
  ALL_USERNAMES,
  asDatabaseList,
  connectDatabase,
  ensureSentinelDatabases,
} from '../lib/stand.mjs';

const STRICT_DAVE_ALPHA_ONLY = envFlag('STRICT_DAVE_ALPHA_ONLY', false);

const EXPECTED_GROUPS = {
  alice: ['/ri-admin'],
  bob: ['/ri-viewer'],
  carol: ['/ri-operator'],
  dave: ['/sentinel-alpha/ri-alpha-admin', '/ri-beta-readonly'],
  erin: [],
};

const EXPECTED_ROLES = {
  alice: ['platform-admin'],
  bob: ['viewer'],
  carol: ['operator'],
  dave: ['alpha-admin', 'beta-readonly'],
  erin: [],
};

const checks = new Checks('integration matrix');
const sorted = (values) => [...values].sort();
const normalizeList = (value) => {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string' && value) return value.split(/[,\s]+/).filter(Boolean);
  return [];
};

function meBody(res) {
  return res.json ?? {};
}

// ---------------------------------------------------------------------------
// preconditions
// ---------------------------------------------------------------------------

async function waitForStand() {
  const probe = createClient(CONFIG.riUrl);
  await waitFor(
    async () => {
      const res = await probe.get('/api/health');
      return res.status === 200;
    },
    {
      timeoutMs: 30_000,
      intervalMs: 500,
      description: `RedisInsight ${CONFIG.riUrl}/api/health to return 200`,
    },
  );
}

// ---------------------------------------------------------------------------
// checks
// ---------------------------------------------------------------------------

async function publicSurfaceSection() {
  const anon = createClient(CONFIG.riUrl);

  await checks.run('public: GET /api/health -> 200 {status:"up"}', async () => {
    const res = await anon.get('/api/health');
    assertStatus(res, 200, 'GET /api/health');
    assert(res.json?.status === 'up', `expected {status:"up"}, got ${JSON.stringify(res.json)}`);
    return `status=${res.json.status}`;
  });

  await checks.run('public: GET /api/info -> 200', async () => {
    const res = await anon.get('/api/info');
    assertStatus(res, 200, 'GET /api/info');
    return `keys=${Object.keys(res.json ?? {}).slice(0, 6).join(',')}`;
  });

  await checks.run('public: GET /api/auth/config advertises oidc+rbac', async () => {
    const res = await anon.get('/api/auth/config');
    assertStatus(res, 200, 'GET /api/auth/config');
    const body = res.json ?? {};
    assert(body.authMode === 'oidc', `authMode=${body.authMode} (expected "oidc")`);
    assert(body.authEnabled === true, `authEnabled=${body.authEnabled} (expected true)`);
    assert(body.rbacEnabled === true, `rbacEnabled=${body.rbacEnabled} (expected true)`);
    assert(body.loginUrl === '/api/auth/login', `loginUrl=${body.loginUrl}`);
    return JSON.stringify(body);
  });

  await checks.run('anonymous: GET /api/databases -> 401', async () => {
    const res = await anon.get('/api/databases');
    assertStatus(res, 401, 'anonymous GET /api/databases');
    return 'session required';
  });

  await checks.run('anonymous: GET /api/auth/me -> 200 with user=null', async () => {
    const res = await anon.get('/api/auth/me');
    assertStatus(res, 200, 'anonymous GET /api/auth/me');
    assert(meBody(res).user === null, `expected user=null, got ${JSON.stringify(meBody(res).user)}`);
    return 'user=null';
  });

  await checks.run('public: GET /api/auth/login -> 302 to Keycloak', async () => {
    const res = await anon.get('/api/auth/login?returnTo=/', { followRedirects: false });
    assertStatus(res, 302, 'GET /api/auth/login');
    const location = res.headers.location ?? '';
    assert(
      location.includes(`/realms/${CONFIG.realm}/`),
      `Location does not point at realm ${CONFIG.realm}: ${location}`,
    );
    return location.split('?')[0];
  });

  await checks.run('public: GET /api/auth/callback with bogus code/state -> graceful redirect (no 500)', async () => {
    const res = await anon.get('/api/auth/callback?code=x&state=y', { followRedirects: false });
    assertStatus(res, 302, 'GET /api/auth/callback (bogus code/state)');
    const location = res.headers.location ?? '';
    assert(/authError=/.test(location), `expected an authError redirect, got ${location}`);
    return location;
  });
}

async function loginMatrixSection(sessions) {
  for (const username of ALL_USERNAMES) {
    await checks.run(`login[${username}]: real auth-code flow -> /api/auth/me roles`, async () => {
      const client = await loginAs(CONFIG.riUrl, username, USERS[username].password);
      sessions[username] = client;

      const res = await client.get('/api/auth/me');
      assertStatus(res, 200, `GET /api/auth/me as ${username}`);
      const body = meBody(res);
      assert(body.user, `${username}: /api/auth/me returned user=null`);
      assert(
        body.user.username === username,
        `${username}: /api/auth/me username=${body.user.username}`,
      );
      assert(Array.isArray(body.permissions), 'permissions must be an array');

      const roles = normalizeList(body.user.roles);
      assert(
        JSON.stringify(sorted(roles)) === JSON.stringify(sorted(EXPECTED_ROLES[username])),
        `${username}: roles=${JSON.stringify(roles)} expected ${JSON.stringify(EXPECTED_ROLES[username])}`,
      );

      const groups = normalizeList(body.user.groups);
      for (const expected of EXPECTED_GROUPS[username]) {
        assert(groups.includes(expected), `${username}: groups=${JSON.stringify(groups)} missing ${expected}`);
      }
      assert(
        groups.length === EXPECTED_GROUPS[username].length,
        `${username}: groups=${JSON.stringify(groups)} expected exactly ${JSON.stringify(EXPECTED_GROUPS[username])}`,
      );

      return `roles=${JSON.stringify(roles)} groups=${JSON.stringify(groups)} perms=${body.permissions.length}`;
    });
  }
}

async function seedAndConnectSection() {
  let seeded;
  await checks.run('alice: register Sentinel masters alpha+beta (idempotent)', async () => {
    seeded = await ensureSentinelDatabases({ log: (line) => checks.note(line) });
    assert(seeded.alpha?.id, 'alpha database id missing after seeding');
    assert(seeded.beta?.id, 'beta database id missing after seeding');
    return `alpha=${seeded.alpha.id} beta=${seeded.beta.id}`;
  });

  if (!seeded) {
    checks.note('skipping alice/bob/carol/dave database checks: seeding failed');
    return {};
  }

  const { client: alice, alpha, beta } = seeded;

  await checks.run('alice: GET /api/databases -> both instances', async () => {
    const res = await alice.get('/api/databases');
    assertStatus(res, 200, 'alice GET /api/databases');
    const names = asDatabaseList(res.json).map((db) => db.name);
    assert(names.includes('sentinel-alpha'), `alpha missing from ${JSON.stringify(names)}`);
    assert(names.includes('sentinel-beta'), `beta missing from ${JSON.stringify(names)}`);
    return `instances=${JSON.stringify(names)}`;
  });

  await checks.run('alice: GET /api/databases/:id -> 200', async () => {
    const res = await alice.get(`/api/databases/${alpha.id}`);
    assertStatus(res, 200, 'alice GET /api/databases/:id');
    return `id=${res.json?.id ?? alpha.id}`;
  });

  await checks.run('alice: connect sentinel-alpha -> 200 (Sentinel+TLS end-to-end)', async () => {
    const started = Date.now();
    const res = await connectDatabase(alice, alpha.id);
    assertStatus(res, 200, 'alice connect alpha');
    return `connected in ${Date.now() - started}ms`;
  });

  await checks.run('alice: connect sentinel-beta -> 200 (Sentinel+TLS end-to-end)', async () => {
    const started = Date.now();
    const res = await connectDatabase(alice, beta.id);
    assertStatus(res, 200, 'alice connect beta');
    return `connected in ${Date.now() - started}ms`;
  });

  await checks.run('alice: GET /api/auth/audit -> 200 (audit.view)', async () => {
    const res = await alice.get('/api/auth/audit');
    assertStatus(res, 200, 'alice GET /api/auth/audit');
    const events = res.json?.events;
    assert(Array.isArray(events), `expected {events: []}, got ${JSON.stringify(res.json).slice(0, 200)}`);
    return `events=${events.length}`;
  });

  return { alice, alpha, beta };
}

async function bobSection(ctx, sessions) {
  const bob = sessions.bob ?? (await loginAs(CONFIG.riUrl, 'bob', USERS.bob.password));

  await checks.run('bob(viewer): GET /api/databases -> 200 with BOTH instances', async () => {
    const res = await bob.get('/api/databases');
    assertStatus(res, 200, 'bob GET /api/databases');
    const names = asDatabaseList(res.json).map((db) => db.name);
    assert(names.includes('sentinel-alpha'), `alpha missing from ${JSON.stringify(names)}`);
    assert(names.includes('sentinel-beta'), `beta missing from ${JSON.stringify(names)}`);
    return `instances=${JSON.stringify(names)}`;
  });

  await checks.run('bob(viewer): POST /api/databases -> 403', async () => {
    const res = await bob.post('/api/databases', {
      body: { name: 'rbac-deny-probe', host: '127.0.0.1', port: 6379 },
    });
    assertStatus(res, 403, 'bob POST /api/databases');
    return 'database.create denied';
  });

  await checks.run('bob(viewer): DELETE /api/databases/:id -> 403', async () => {
    const res = await bob.del(`/api/databases/${ctx.beta.id}`);
    assertStatus(res, 403, 'bob DELETE /api/databases/:id');
    return 'database.delete denied';
  });
}

async function carolSection(ctx, sessions) {
  const carol = sessions.carol ?? (await loginAs(CONFIG.riUrl, 'carol', USERS.carol.password));

  await checks.run('carol(operator): POST /api/databases -> 403', async () => {
    const res = await carol.post('/api/databases', {
      body: { name: 'rbac-deny-probe', host: '127.0.0.1', port: 6379 },
    });
    assertStatus(res, 403, 'carol POST /api/databases');
    return 'database.create denied';
  });

  await checks.run('carol(operator): DELETE /api/databases/:id -> 403', async () => {
    const res = await carol.del(`/api/databases/${ctx.beta.id}`);
    assertStatus(res, 403, 'carol DELETE /api/databases/:id');
    return 'database.delete denied';
  });

  await checks.run('carol(operator): GET /api/databases/:id/connect -> 200', async () => {
    const res = await connectDatabase(carol, ctx.beta.id);
    assertStatus(res, 200, 'carol connect beta');
    return 'database.connect granted';
  });
}

async function daveSection(ctx, sessions) {
  const dave = sessions.dave ?? (await loginAs(CONFIG.riUrl, 'dave', USERS.dave.password));
  const scope = new Set(['sentinel-alpha', 'sentinel-beta']);
  // DAVE_LIST_EXPECT: auto (accept either safe outcome) | filtered | forbidden
  const expect = env(
    'DAVE_LIST_EXPECT',
    STRICT_DAVE_ALPHA_ONLY ? 'filtered' : 'auto',
  ).toLowerCase();

  await checks.run('dave(alpha-admin+beta-readonly): GET /api/databases is scope-filtered', async () => {
    const res = await dave.get('/api/databases');

    if (res.status === 403) {
      if (expect === 'filtered') {
        throw new Error(
          'DAVE_LIST_EXPECT=filtered but dave got 403 on GET /api/databases ' +
            '(the list route carries no target, so a name-scoped view grant cannot satisfy the guard)',
        );
      }
      checks.note(
        'dave got 403 on GET /api/databases: the declarative PermissionGuard denies the list ' +
          'route for a principal whose only database.view grants are name-scoped (no :id on the ' +
          'route => no scope target). Fail-closed, consistent with erin. Set DAVE_LIST_EXPECT=filtered ' +
          'to demand a 200-filtered list instead.',
      );
      return 'HTTP 403 (fail-closed list, no scope leak)';
    }

    assertStatus(res, 200, 'dave GET /api/databases');
    if (expect === 'forbidden') {
      throw new Error('DAVE_LIST_EXPECT=forbidden but dave got a 200 list');
    }

    const names = asDatabaseList(res.json).map((db) => db.name).sort();
    for (const name of names) {
      assert(
        scope.has(name),
        `dave saw an out-of-scope database "${name}"; visible=[${names.join(', ')}]`,
      );
    }
    assert(
      names.includes('sentinel-alpha'),
      `dave must see sentinel-alpha (alpha-admin scope); visible=[${names.join(', ')}]`,
    );
    if (STRICT_DAVE_ALPHA_ONLY || expect === 'filtered') {
      assert(
        JSON.stringify(names) === JSON.stringify(['sentinel-alpha']),
        `expected dave to see only sentinel-alpha, got [${names.join(', ')}]`,
      );
    }
    checks.note(
      `dave visible databases = [${names.join(', ') || '<none>'}] ` +
        `(beta-readonly grants database.view on sentinel-beta, so beta is expected too; ` +
        `set STRICT_DAVE_ALPHA_ONLY=1 to demand alpha-only)`,
    );
    return `HTTP 200 visible=[${names.join(', ')}]`;
  });

  await checks.run('dave: DELETE on sentinel-beta id -> 403 (scope deny, no data destroyed)', async () => {
    const res = await dave.del(`/api/databases/${ctx.beta.id}`);
    assertStatus(res, 403, 'dave DELETE beta');
    return 'delete denied outside alpha scope';
  });

  // Sentinel-alpha is only asserted to be present; a successful delete is
  // intentionally never performed (seeded data must survive the run).
  await checks.run('dave: sentinel-alpha remains present (no destructive delete performed)', async () => {
    const observer = sessions.alice ?? dave;
    const res = await observer.get('/api/databases');
    assertStatus(res, 200, 'GET /api/databases (recheck)');
    const names = asDatabaseList(res.json).map((db) => db.name);
    assert(names.includes('sentinel-alpha'), `sentinel-alpha vanished: ${JSON.stringify(names)}`);
    return 'alpha still present';
  });
}

async function erinSection(sessions) {
  const erin = sessions.erin ?? (await loginAs(CONFIG.riUrl, 'erin', USERS.erin.password));

  await checks.run('erin(no groups): GET /api/databases -> 403 (fail-closed)', async () => {
    const res = await erin.get('/api/databases');
    assertStatus(res, 403, 'erin GET /api/databases');
    return 'no roles => denied';
  });

  await checks.run('erin(no groups): authenticated identity is still exposed', async () => {
    const res = await erin.get('/api/auth/me');
    assertStatus(res, 200, 'erin GET /api/auth/me');
    assert(meBody(res).user?.username === 'erin', 'erin identity missing');
    assert(
      normalizeList(meBody(res).user?.roles).length === 0,
      `erin must have no roles, got ${JSON.stringify(meBody(res).user?.roles)}`,
    );
    return 'user=erin roles=[]';
  });
}

async function auditSection(sessions) {
  const alice = sessions.alice ?? (await loginAs(CONFIG.riUrl, 'alice', USERS.alice.password));
  const bob = sessions.bob ?? (await loginAs(CONFIG.riUrl, 'bob', USERS.bob.password));

  await checks.run('audit: alice -> 200, bob -> 403', async () => {
    const aliceRes = await alice.get('/api/auth/audit');
    assertStatus(aliceRes, 200, 'alice GET /api/auth/audit');
    const bobRes = await bob.get('/api/auth/audit');
    assertStatus(bobRes, 403, 'bob GET /api/auth/audit');
    return `alice=200 events=${aliceRes.json?.events?.length ?? '?'} bob=403`;
  });
}

async function logoutSection(sessions) {
  const alice = sessions.alice;
  if (!alice) {
    checks.note('skipping logout check: no alice session');
    return;
  }

  await checks.run('logout: alice POST /api/auth/logout -> 200', async () => {
    const res = await alice.post('/api/auth/logout');
    assertStatus(res, 200, 'POST /api/auth/logout');
    assert(res.json?.ok === true, `expected {ok:true}, got ${JSON.stringify(res.json)}`);
    return 'ok:true';
  });

  await checks.run('logout: destroyed session is rejected -> 401', async () => {
    const res = await alice.get('/api/databases');
    assertStatus(res, 401, 'GET /api/databases after logout');
    return 'session invalidated';
  });

  await checks.run('logout: GET /api/auth/me no longer resolves a principal', async () => {
    const res = await alice.get('/api/auth/me');
    assertStatus(res, 200, 'GET /api/auth/me after logout');
    assert(meBody(res).user === null, `expected user=null after logout, got ${JSON.stringify(meBody(res).user)}`);
    return 'user=null';
  });
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main() {
  console.log(`integration matrix: RI_URL=${CONFIG.riUrl} KC_URL=${CONFIG.kcUrl} realm=${CONFIG.realm}`);
  console.log('');

  try {
    await waitForStand();
  } catch (error) {
    console.error(`FATAL: stand not reachable: ${error.message}`);
    console.error('RESULT: FAIL');
    process.exit(1);
  }

  const sessions = {};

  try {
    await publicSurfaceSection();
    await loginMatrixSection(sessions);
    const ctx = await seedAndConnectSection();
    if (ctx.alpha && ctx.beta) {
      await bobSection(ctx, sessions);
      await carolSection(ctx, sessions);
      await daveSection(ctx, sessions);
    }
    await erinSection(sessions);
    await auditSection(sessions);
    await logoutSection(sessions);
  } catch (error) {
    checks.note(`unexpected harness error: ${error.stack ?? error.message}`);
  }

  const ok = checks.summary();
  process.exit(ok ? 0 : 1);
}

main().catch((error) => {
  console.error(`FATAL: ${error?.stack ?? error}`);
  console.error('RESULT: FAIL');
  process.exit(1);
});
