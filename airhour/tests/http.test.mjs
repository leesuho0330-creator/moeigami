import test from "node:test";
import assert from "node:assert/strict";
import { createHttpClient, HttpError, RateLimiter, CircuitBreaker, TTLCache } from "../src/core/http.js";

function res(status, body = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body
  };
}

test("TTL cache serves a second identical request without a network call", async () => {
  let calls = 0;
  const http = createHttpClient({
    fetchImpl: async () => { calls += 1; return res(200, { n: calls }); },
    cache: new TTLCache({ ttlMs: 60000 }),
    limiter: new RateLimiter({ capacity: 10, refillPerSec: 10 }),
    sleep: async () => {}
  });
  const a = await http.getJson("https://example.test/x");
  const b = await http.getJson("https://example.test/x");
  assert.equal(calls, 1);
  assert.equal(a.data.n, 1);
  assert.equal(b.cacheHit, true);
  assert.equal(http.stats.cacheHits, 1);
});

test("TTL cache expires entries after ttl", async () => {
  let clock = 1000;
  const cache = new TTLCache({ ttlMs: 500, now: () => clock });
  cache.set("k", { ok: 1 });
  assert.deepEqual(cache.get("k"), { ok: 1 });
  clock += 501;
  assert.equal(cache.get("k"), undefined);

  let calls = 0;
  const http = createHttpClient({
    transport: async () => { calls += 1; return { calls }; },
    cache,
    now: () => clock
  });
  await http.getJson("https://example.test/y");
  await http.getJson("https://example.test/y");
  assert.equal(calls, 1);
  clock += 600;
  await http.getJson("https://example.test/y");
  assert.equal(calls, 2);
});

test("retries 500 then succeeds, and records the attempt count", async () => {
  let calls = 0;
  const sleeps = [];
  const http = createHttpClient({
    fetchImpl: async () => {
      calls += 1;
      return calls < 3 ? res(503) : res(200, { ok: true });
    },
    limiter: new RateLimiter({ capacity: 10, refillPerSec: 10 }),
    sleep: async (ms) => { sleeps.push(ms); },
    retries: 2,
    random: () => 0
  });
  const out = await http.getJson("https://example.test/retry");
  assert.equal(out.data.ok, true);
  assert.equal(out.attempts, 3);
  assert.equal(calls, 3);
  assert.equal(sleeps.length, 2);
  assert.equal(http.stats.retries, 2);
  assert.ok(sleeps[1] > sleeps[0], "exponential backoff");
});

test("does not retry a 404", async () => {
  let calls = 0;
  const http = createHttpClient({
    fetchImpl: async () => { calls += 1; return res(404); },
    limiter: new RateLimiter({ capacity: 10, refillPerSec: 10 }),
    sleep: async () => {}
  });
  await assert.rejects(() => http.getJson("https://example.test/missing"), (e) => e instanceof HttpError && e.status === 404 && e.retryable === false);
  assert.equal(calls, 1);
});

test("network errors are retried and surface as HttpError", async () => {
  let calls = 0;
  const http = createHttpClient({
    fetchImpl: async () => { calls += 1; throw new Error("socket hang up"); },
    limiter: new RateLimiter({ capacity: 10, refillPerSec: 10 }),
    sleep: async () => {},
    retries: 2
  });
  await assert.rejects(() => http.getJson("https://example.test/net"), (e) => e instanceof HttpError && e.retryable === true);
  assert.equal(calls, 3);
});

test("circuit breaker opens after repeated failures and fails fast", async () => {
  let calls = 0;
  let clock = 0;
  const http = createHttpClient({
    fetchImpl: async () => { calls += 1; return res(500); },
    limiter: new RateLimiter({ capacity: 10, refillPerSec: 10 }),
    breaker: new CircuitBreaker({ threshold: 2, cooldownMs: 1000, now: () => clock }),
    sleep: async () => {},
    retries: 0
  });
  await assert.rejects(() => http.getJson("https://example.test/cb"));
  await assert.rejects(() => http.getJson("https://example.test/cb"));
  const before = calls;
  await assert.rejects(() => http.getJson("https://example.test/cb"), (e) => e.circuitOpen === true);
  assert.equal(calls, before, "open breaker rejects without calling fetch");
  assert.equal(http.stats.circuitRejects, 1);

  clock += 1001; // half-open probe
  await assert.rejects(() => http.getJson("https://example.test/cb"));
  assert.equal(calls, before + 1);
});

test("token bucket rate limiter waits when empty", async () => {
  let clock = 0;
  const waits = [];
  const limiter = new RateLimiter({
    capacity: 1,
    refillPerSec: 1,
    now: () => clock,
    sleep: async (ms) => { waits.push(ms); clock += ms; }
  });
  await limiter.acquire("h");
  assert.equal(waits.length, 0);
  await limiter.acquire("h");
  assert.equal(waits.length, 1);
  assert.equal(waits[0], 1000);
  // separate hosts have separate buckets
  await limiter.acquire("other");
  assert.equal(waits.length, 1);
});

test("TTL cache can persist to a storage-like object", async () => {
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const a = new TTLCache({ storageKey: "airhour.cache", storage, ttlMs: 60000 });
  a.set("u1", { v: 1 });
  const b = new TTLCache({ storageKey: "airhour.cache", storage, ttlMs: 60000 });
  assert.deepEqual(b.get("u1"), { v: 1 });
});
