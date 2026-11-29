/**
 * tests/lib/util.mjs
 *
 * Small, dependency-free helpers shared by every harness script:
 *   - env()            : typed env-var lookup with defaults
 *   - sleep()          : the ONLY place a timer is allowed to block
 *   - waitFor()        : poll-until-condition helper (never a blind sleep)
 *   - Checks           : PASS/FAIL collector + greppable summary table
 *   - assertStatus()   : HTTP status assertion with a body snippet
 *   - percentile()     : latency percentiles for the load generator
 *
 * Node 24+, ESM, no npm dependencies.
 */

// ---------------------------------------------------------------------------
// environment
// ---------------------------------------------------------------------------

export const env = (name, fallback) => {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : raw;
};

export const envInt = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`Environment variable ${name}="${raw}" is not a number`);
  }
  return Math.trunc(value);
};

export const envFlag = (name, fallback = false) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return /^(1|true|yes|on)$/i.test(raw);
};

// ---------------------------------------------------------------------------
// timing
// ---------------------------------------------------------------------------

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Poll `fn` until it returns a truthy value or `timeoutMs` elapses.
 *
 * This is a drop-in replacement for "sleep 5s and hope for the best": every
 * wait in the harness goes through here so failures are explicit and bounded.
 *
 * @param {() => any | Promise<any>} fn
 * @param {{timeoutMs?: number, intervalMs?: number, description?: string}} [opts]
 * @returns {Promise<any>} the first truthy value produced by `fn`
 */
export async function waitFor(fn, opts = {}) {
  const {
    timeoutMs = 30_000,
    intervalMs = 250,
    description = 'condition',
  } = opts;

  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  let lastValue;

  // eslint-disable-next-line no-constant-condition
  for (;;) {
    try {
      lastValue = await fn();
      if (lastValue) return lastValue;
    } catch (error) {
      lastError = error;
    }

    if (Date.now() >= deadline) {
      const suffix = lastError
        ? ` (last error: ${lastError.message})`
        : ` (last value: ${JSON.stringify(lastValue)})`;
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for ${description}${suffix}`,
      );
    }

    await sleep(intervalMs);
  }
}

// ---------------------------------------------------------------------------
// assertions
// ---------------------------------------------------------------------------

const truncate = (value, max = 300) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  if (text === undefined || text === null) return '<empty>';
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

/**
 * Assert an HTTP response status. `expected` may be a number or an array.
 * Throws an Error whose message includes the observed body, so the FAIL row in
 * the summary is enough to debug without re-running.
 */
export function assertStatus(res, expected, label = 'request') {
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(res.status)) {
    throw new Error(
      `${label}: expected HTTP ${allowed.join(' or ')}, got ${res.status}. body=${truncate(res.body)}`,
    );
  }
  return res;
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function assertIncludes(haystack, needle, label) {
  const text = typeof haystack === 'string' ? haystack : JSON.stringify(haystack);
  if (!text || !text.includes(needle)) {
    throw new Error(`${label}: expected to include ${JSON.stringify(needle)}, got ${truncate(text)}`);
  }
}

// ---------------------------------------------------------------------------
// PASS/FAIL collector + summary
// ---------------------------------------------------------------------------

export class Checks {
  constructor(title) {
    this.title = title;
    this.results = [];
    this.notes = [];
  }

  /** Informational line (never affects the exit code). */
  note(message) {
    this.notes.push(message);
    console.log(`NOTE  ${message}`);
  }

  /** Run one async check; PASS/FAIL is printed immediately. */
  async run(name, fn) {
    const startedAt = Date.now();
    let ok = false;
    let detail = '';
    try {
      const value = await fn();
      ok = true;
      if (typeof value === 'string') detail = value;
    } catch (error) {
      detail = error?.message ?? String(error);
    }
    const ms = Date.now() - startedAt;
    this.results.push({ name, ok, detail, ms });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ::  ${detail}` : ''}`);
    return ok;
  }

  get failed() {
    return this.results.filter((entry) => !entry.ok);
  }

  /** Print the per-check table and the final greppable summary. */
  summary() {
    const total = this.results.length;
    const failed = this.failed.length;

    console.log('');
    if (this.notes.length) {
      console.log('--- observations ---');
      for (const note of this.notes) console.log(`  - ${note}`);
      console.log('');
    }

    console.log(`=== ${this.title} ===`);
    console.log(
      `${'STATUS'.padEnd(6)} ${'CHECK'.padEnd(52)} ${'MS'.padStart(7)}  DETAIL`,
    );
    console.log('-'.repeat(118));
    for (const entry of this.results) {
      console.log(
        `${(entry.ok ? 'PASS' : 'FAIL').padEnd(6)} ${entry.name
          .slice(0, 52)
          .padEnd(52)} ${String(entry.ms).padStart(7)}  ${truncate(entry.detail, 180)}`,
      );
    }
    console.log('-'.repeat(118));
    console.log(`SUMMARY: ${total - failed}/${total} checks passed, ${failed} failed`);
    console.log(`RESULT: ${failed === 0 ? 'PASS' : 'FAIL'}`);
    return failed === 0;
  }
}

// ---------------------------------------------------------------------------
// latency statistics (load generator)
// ---------------------------------------------------------------------------

/** Nearest-rank percentile on a sorted-ascending array. */
export function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  const index = Math.min(Math.max(rank, 0), sorted.length - 1);
  return sorted[index];
}

export function round(value, digits = 2) {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function latencyStats(latenciesMs) {
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count: sorted.length,
    min: round(sorted[0] ?? 0),
    max: round(sorted[sorted.length - 1] ?? 0),
    mean: round(sorted.length ? sum / sorted.length : 0),
    p50: round(percentile(sorted, 50)),
    p90: round(percentile(sorted, 90)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
  };
}

/**
 * Fixed-size concurrency pool.
 *
 * Spawns exactly `workers` async loops; each loop pulls the next item until
 * the shared deadline passes. Returns per-request observations.
 */
export async function runPool({ workers, durationMs, task }) {
  const deadline = Date.now() + durationMs;
  const observations = [];

  const workers_ = Array.from({ length: workers }, async (_, workerId) => {
    while (Date.now() < deadline) {
      const startedAt = performance.now();
      let ok = false;
      let status = 0;
      let error = null;
      try {
        const result = await task(workerId);
        status = result?.status ?? 0;
        ok = true;
      } catch (err) {
        error = err?.message ?? String(err);
      }
      observations.push({
        workerId,
        ms: performance.now() - startedAt,
        ok,
        status,
        error,
      });
    }
  });

  await Promise.all(workers_);
  return observations;
}
