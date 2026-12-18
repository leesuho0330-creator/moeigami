/**
 * http.js — the resilient tool transport shared by every data agent.
 *
 * What it adds on top of fetch():
 *   - per-host token-bucket rate limiting (default 2 requests/sec)
 *   - request timeout via AbortController (default 9 s)
 *   - retries for 429 / 5xx / network errors with exponential backoff + jitter
 *   - a per-host circuit breaker (opens after N consecutive failures, half-opens
 *     after a cooldown)
 *   - a TTL response cache (in-memory, optionally persisted to localStorage)
 *   - an injectable transport so the offline demo runs the exact same agent
 *     code against captured fixtures
 *
 * No secrets, no cookies, no credentials leave the browser.
 */

export class HttpError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = "HttpError";
    this.status = info.status ?? 0;
    this.host = info.host ?? "";
    this.retryable = Boolean(info.retryable);
    this.circuitOpen = Boolean(info.circuitOpen);
    this.attempts = info.attempts ?? 1;
  }
}

export class RateLimiter {
  constructor({ capacity = 2, refillPerSec = 2, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.now = now;
    this.sleep = sleep;
    this.buckets = new Map();
  }

  _bucket(host) {
    if (!this.buckets.has(host)) {
      this.buckets.set(host, { tokens: this.capacity, last: this.now() });
    }
    return this.buckets.get(host);
  }

  async acquire(host) {
    const b = this._bucket(host);
    for (let guard = 0; guard < 200; guard += 1) {
      const t = this.now();
      const elapsed = Math.max(0, t - b.last) / 1000;
      b.tokens = Math.min(this.capacity, b.tokens + elapsed * this.refillPerSec);
      b.last = t;
      if (b.tokens >= 1) {
        b.tokens -= 1;
        return;
      }
      const waitMs = Math.ceil(((1 - b.tokens) / this.refillPerSec) * 1000);
      await this.sleep(Math.max(10, waitMs));
    }
  }
}

export class CircuitBreaker {
  constructor({ threshold = 3, cooldownMs = 30000, now = () => Date.now() } = {}) {
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
    this.now = now;
    this.hosts = new Map(); // host -> { failures, openedAt }
  }

  _state(host) {
    if (!this.hosts.has(host)) this.hosts.set(host, { failures: 0, openedAt: null });
    return this.hosts.get(host);
  }

  /** true when a request may go out. Half-open after cooldown (allows probe). */
  allow(host) {
    const s = this._state(host);
    if (s.openedAt === null) return true;
    if (this.now() - s.openedAt >= this.cooldownMs) {
      s.openedAt = null; // half-open probe
      s.failures = this.threshold - 1;
      return true;
    }
    return false;
  }

  recordSuccess(host) {
    const s = this._state(host);
    s.failures = 0;
    s.openedAt = null;
  }

  recordFailure(host) {
    const s = this._state(host);
    s.failures += 1;
    if (s.failures >= this.threshold && s.openedAt === null) {
      s.openedAt = this.now();
    }
  }

  snapshot() {
    return Object.fromEntries([...this.hosts].map(([h, s]) => [h, { failures: s.failures, open: s.openedAt !== null }]));
  }
}

export class TTLCache {
  constructor({ ttlMs = 10 * 60000, maxEntries = 60, now = () => Date.now(), storageKey = null, storage = null } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = now;
    this.map = new Map();
    this.storageKey = storageKey;
    this.storage = storage;
    if (storageKey && storage) this._load();
  }

  _load() {
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      for (const [k, v] of Object.entries(parsed || {})) {
        if (v && typeof v.at === "number" && this.now() - v.at < this.ttlMs) this.map.set(k, v);
      }
    } catch (_) { /* storage unavailable */ }
  }

  _persist() {
    if (!this.storageKey || !this.storage) return;
    try {
      const obj = {};
      for (const [k, v] of this.map) obj[k] = v;
      this.storage.setItem(this.storageKey, JSON.stringify(obj));
    } catch (_) { /* quota or disabled */ }
  }

  get(key) {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at >= this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key, value) {
    this.map.delete(key);
    this.map.set(key, { at: this.now(), value });
    while (this.map.size > this.maxEntries) {
      const first = this.map.keys().next().value;
      this.map.delete(first);
    }
    this._persist();
  }

  get size() { return this.map.size; }
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Create a resilient JSON GET client.
 *
 * @param {object} options
 *   fetchImpl   fetch-compatible function (default globalThis.fetch)
 *   transport   optional (url) => body used instead of the network (offline demo)
 *   cache, limiter, breaker  injectable components
 *   timeoutMs, retries, baseDelayMs
 *   now, sleep, random
 */
export function createHttpClient(options = {}) {
  const {
    fetchImpl = (...args) => globalThis.fetch(...args),
    transport = null,
    cache = new TTLCache(),
    limiter = new RateLimiter(),
    breaker = new CircuitBreaker(),
    timeoutMs = 9000,
    retries = 2,
    baseDelayMs = 350,
    now = () => Date.now(),
    sleep = defaultSleep,
    random = Math.random,
    onEvent = null
  } = options;

  const stats = { requests: 0, cacheHits: 0, retries: 0, failures: 0, circuitRejects: 0 };

  async function getJson(url) {
    const host = new URL(url).host;
    stats.requests += 1;

    const cached = cache.get(url);
    if (cached !== undefined) {
      stats.cacheHits += 1;
      onEvent?.({ type: "cache-hit", url, host });
      return { data: cached, cacheHit: true, attempts: 0, fetchedAt: now() };
    }

    let lastErr = null;
    for (let attempt = 1; attempt <= retries + 1; attempt += 1) {
      if (!breaker.allow(host)) {
        stats.circuitRejects += 1;
        throw new HttpError(`Circuit open for ${host}`, { host, circuitOpen: true, attempts: attempt - 1 });
      }
      if (!transport) await limiter.acquire(host);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        let data;
        if (transport) {
          // Offline fixtures / injected transports run through the same retry policy.
          // eslint-disable-next-line no-await-in-loop
          data = await transport(url);
        } else {
          // eslint-disable-next-line no-await-in-loop
          const res = await fetchImpl(url, { signal: controller.signal, headers: { Accept: "application/json" } });
          if (!res.ok) {
            const retryable = res.status === 429 || res.status >= 500;
            const retryAfter = res.headers?.get?.("retry-after");
            const err = new HttpError(`HTTP ${res.status} for ${host}`, { status: res.status, host, retryable, attempts: attempt });
            if (retryable && retryAfter && /^\d+$/.test(retryAfter)) {
              err.retryAfterMs = Math.min(4000, Number(retryAfter) * 1000);
            }
            throw err;
          }
          // eslint-disable-next-line no-await-in-loop
          data = await res.json();
        }
        breaker.recordSuccess(host);
        cache.set(url, data);
        return { data, cacheHit: false, attempts: attempt, fetchedAt: now() };
      } catch (e) {
        const err = e instanceof HttpError
          ? e
          : new HttpError(e.name === "AbortError" ? `Timeout after ${timeoutMs} ms` : `Network error: ${e.message}`, {
            host, retryable: true, attempts: attempt
          });
        lastErr = err;
        if (!err.retryable || attempt > retries) {
          breaker.recordFailure(host);
          stats.failures += 1;
          throw err;
        }
        stats.retries += 1;
        const exp = Math.min(4000, baseDelayMs * 2 ** (attempt - 1));
        const delay = err.retryAfterMs ?? (exp + Math.floor(random() * 120));
        onEvent?.({ type: "retry", url, host, attempt, delayMs: delay, status: err.status });
        // eslint-disable-next-line no-await-in-loop
        await sleep(delay);
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr;
  }

  return { getJson, stats, cache, limiter, breaker };
}
