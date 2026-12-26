import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createHttpClient, TTLCache, RateLimiter, CircuitBreaker } from "../src/core/http.js";
import { createFixtureTransport } from "../src/core/fixtures.js";
import { createOrchestrator, normalizeRequest } from "../src/agents/orchestrator.js";
import { createMemory } from "../src/agents/memory.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(fs.readFileSync(path.join(here, "../src/data/fixtures.json"), "utf8"));
// The snapshot starts 2026-12-19T00:00 KST. Pin the clock to 01:00 KST that day so
// the 24/48 h horizon still lands inside the captured hours, whenever CI runs.
const FIXED_NOW = Date.parse("2026-12-18T16:00:00Z");
const clock = () => FIXED_NOW;

function makeHttp(transport) {
  return createHttpClient({
    transport: transport || createFixtureTransport(fixtures),
    cache: new TTLCache({ ttlMs: 600000 }),
    limiter: new RateLimiter({ capacity: 5, refillPerSec: 5 }),
    breaker: new CircuitBreaker()
  });
}

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map)
  };
}

test("normalizeRequest applies defaults and clamps bounds", () => {
  const r = normalizeRequest({ location: "  Seoul  ", durationMin: 5, activity: "teleport", sensitivity: "nope", horizonHours: 99, language: "fr" });
  assert.equal(r.location, "Seoul");
  assert.equal(r.durationMin, 15);
  assert.equal(r.activity, "walk");
  assert.equal(r.sensitivity, "general");
  assert.equal(r.horizonHours, 24);
  assert.equal(r.language, "en");
  assert.equal(normalizeRequest({ location: "Seoul", durationMin: 9999 }).durationMin, 240);
  assert.equal(normalizeRequest({ location: "Seoul", durationMin: 90, activity: "run", sensitivity: "child", horizonHours: 48, language: "ko", daylightOnly: true }).daylightOnly, true);
  assert.throws(() => normalizeRequest({ location: "   " }), (e) => e.code === "INVALID_LOCATION");
});

test("full pipeline completes with fixtures and template narrative", async () => {
  const events = [];
  const orch = createOrchestrator({
    http: makeHttp(),
    llm: { provider: "template" },
    memory: createMemory(fakeStorage()),
    now: clock,
    emit: (e) => events.push(e)
  });
  const run = await orch.run({ location: "Seoul", activity: "run", durationMin: 60, sensitivity: "general", horizonHours: 24, language: "en" });

  assert.equal(run.state, "completed");
  assert.equal(run.error, null);
  assert.deepEqual(run.spans.map((s) => s.name), ["intake", "geocode", "forecast", "airQuality", "analyst", "critic", "narrative", "verifier", "memory"]);
  assert.ok(run.spans.every((s) => s.status === "ok"));
  assert.equal(run.facts.best.day, "Today");
  assert.equal(run.facts.windows.length, 3);
  assert.equal(run.verification.ok, true);
  assert.equal(run.verification.usedFallback, false);
  assert.ok(run.verification.verification.claims.length > 0);
  assert.equal(run.critique.confidence, "high");
  assert.equal(run.memory.saved, true);
  assert.ok(events.some((e) => e.type === "span-start"));
  assert.ok(events.some((e) => e.type === "run-end" && e.state === "completed"));
  assert.equal(run.geo.name, "Seoul");
  assert.equal(run.request.durationMin, 60);
});

test("the second identical run is served from cache", async () => {
  const http = makeHttp();
  const orch = createOrchestrator({ http, llm: { provider: "template" }, memory: createMemory(null), now: clock });
  await orch.run({ location: "Seoul", activity: "walk", durationMin: 30, sensitivity: "general", horizonHours: 24 });
  const second = await orch.run({ location: "Seoul", activity: "walk", durationMin: 30, sensitivity: "general", horizonHours: 24 });
  assert.equal(second.spans.find((s) => s.name === "forecast").cacheHit, true);
  assert.equal(second.spans.find((s) => s.name === "airQuality").cacheHit, true);
  assert.ok(http.stats.cacheHits >= 3);
});

test("unknown place fails fast with PLACE_NOT_FOUND", async () => {
  const transport = async (url) => {
    if (url.includes("geocoding-api")) return { results: [] };
    throw new Error("should not be called");
  };
  const orch = createOrchestrator({ http: makeHttp(transport), llm: { provider: "template" }, memory: createMemory(null), now: clock });
  const run = await orch.run({ location: "Atlantis", activity: "walk", durationMin: 60 });
  assert.equal(run.state, "failed");
  assert.equal(run.error.code, "PLACE_NOT_FOUND");
  assert.equal(run.spans.find((s) => s.name === "geocode").status, "failed");
  assert.equal(run.spans.length, 2);
});

test("air quality failure degrades to weather-only mode instead of failing the run", async () => {
  const fixture = createFixtureTransport(fixtures);
  const transport = async (url) => {
    if (url.includes("air-quality-api")) throw new Error("blocked by test");
    return fixture(url);
  };
  const orch = createOrchestrator({ http: makeHttp(transport), llm: { provider: "template" }, memory: createMemory(null), now: clock });
  const run = await orch.run({ location: "Seoul", activity: "walk", durationMin: 60 });
  assert.equal(run.state, "degraded");
  assert.equal(run.spans.find((s) => s.name === "airQuality").status, "failed");
  assert.equal(run.analysis.degraded, true);
  assert.equal(run.critique.confidence, "low");
  assert.equal(run.facts.degraded, true);
  assert.equal(run.verification.ok, true);
  assert.match(run.verification.narrative.summary, /Weather|weather|comfort/i);
});

test("an LLM that fabricates numbers is caught by the verifier and replaced", async () => {
  const llm = {
    provider: "pollinations",
    complete: async () => ({
      text: JSON.stringify({ summary: "PM2.5 will reach 123 µg/m³ at 17:00. Go now, it is 100% safe.", tips: ["Risk 5/100."], caution: "Guaranteed." }),
      model: "bad-model", usage: null, latencyMs: 10
    })
  };
  const orch = createOrchestrator({ http: makeHttp(), llm, memory: createMemory(null), now: clock });
  const run = await orch.run({ location: "Seoul", activity: "run", durationMin: 60 });
  assert.equal(run.state, "degraded");
  assert.equal(run.verification.usedFallback, true);
  assert.equal(run.verification.provider, "template");
  assert.equal(run.verification.ok, true);
  assert.match(run.verification.fallbackReason, /verification failed/);
  assert.ok(run.spans.find((s) => s.name === "verifier").degraded);
});

test("a grounded LLM narrative is kept and marked as the provider", async () => {
  const factsHolder = {};
  const llm = {
    provider: "openai",
    complete: async (messages) => {
      const factsJson = messages[1].content.split("FACTS:\n")[1].split("\n\n")[0];
      const f = JSON.parse(factsJson);
      factsHolder.f = f;
      return {
        text: JSON.stringify({
          summary: `Best window: ${f.best.day} ${f.best.start}–${f.best.end}. PM2.5 is ${f.metrics.pm2_5} µg/m³ and the risk score is ${f.score}/100.`,
          tips: [`Next best is ${f.windows[1].start}–${f.windows[1].end} at ${f.windows[1].score}/100.`],
          caution: "Model-based estimate, not medical advice."
        }),
        model: "byo-model", usage: { total_tokens: 120 }, latencyMs: 33
      };
    }
  };
  const orch = createOrchestrator({ http: makeHttp(), llm, memory: createMemory(null), now: clock });
  const run = await orch.run({ location: "Seoul", activity: "run", durationMin: 60, language: "en" });
  assert.equal(run.state, "completed");
  assert.equal(run.verification.usedFallback, false);
  assert.equal(run.verification.provider, "openai");
  assert.equal(run.narrative.model, "byo-model");
  assert.equal(run.narrative.usage.total_tokens, 120);
  assert.ok(factsHolder.f.best.start);
});

test("memory persists profile and caps history at 20 entries", async () => {
  const storage = fakeStorage();
  const memory = createMemory(storage);
  const orch = createOrchestrator({ http: makeHttp(), llm: { provider: "template" }, memory, now: clock });
  const run = await orch.run({ location: "Seoul", activity: "cycle", durationMin: 45, sensitivity: "child", horizonHours: 24 });
  assert.equal(run.memory.saved, true);
  const loaded = memory.load();
  assert.equal(loaded.profile.location, "Seoul");
  assert.equal(loaded.profile.activity, "cycle");
  assert.equal(loaded.history.length, 1);
  assert.equal(loaded.history[0].city, "Seoul");
  for (let i = 0; i < 25; i += 1) {
    memory.savePlan({ request: run.request, geo: run.geo, analysis: run.analysis, final: run.verification });
  }
  assert.equal(memory.load().history.length, 20);
  memory.clear();
  assert.equal(memory.load().history.length, 0);
});

test("Korean language produces a Korean template narrative", async () => {
  const orch = createOrchestrator({ http: makeHttp(), llm: { provider: "template" }, memory: createMemory(null), now: clock });
  const run = await orch.run({ location: "Seoul", activity: "walk", durationMin: 60, sensitivity: "senior", language: "ko" });
  assert.match(run.verification.narrative.summary, /가장 좋은 시간대/);
  assert.equal(run.verification.ok, true);
});

test("daylight-only produces windows inside sunrise–sunset", async () => {
  const orch = createOrchestrator({ http: makeHttp(), llm: { provider: "template" }, memory: createMemory(null), now: clock });
  const run = await orch.run({ location: "Seoul", activity: "walk", durationMin: 60, daylightOnly: true, horizonHours: 24 });
  assert.equal(run.state, "completed");
  for (const w of run.facts.windows) {
    assert.ok(w.start >= "07:00" && w.end <= "17:30", `window ${w.start}-${w.end} should be daylight`);
  }
});
