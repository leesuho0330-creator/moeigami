import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { findRoundTrip, epochToLocal, gradeFor } from "../src/core/scoring.js";
import { createHttpClient, TTLCache, RateLimiter, CircuitBreaker } from "../src/core/http.js";
import { createFixtureTransport } from "../src/core/fixtures.js";
import { createOrchestrator, normalizeRequest } from "../src/agents/orchestrator.js";
import { createMemory } from "../src/agents/memory.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(fs.readFileSync(path.join(here, "../src/data/fixtures.json"), "utf8"));

/* ── synthetic timelines (UTC offset 0, so local == UTC) ─────────────── */

function makeTimeline(scores, baseMs = Date.parse("2027-01-01T00:00:00Z")) {
  return scores.map((score, i) => {
    const epochMs = baseMs + i * 3600 * 1000;
    return { epochMs, time: epochToLocal(epochMs, 0), score, grade: gradeFor(score) };
  });
}

const HOUR = 3600 * 1000;
const T0 = Date.parse("2027-01-01T00:00:00Z");

test("findRoundTrip is off when returnWithin is 0 or missing", () => {
  const tl = makeTimeline(new Array(24).fill(20));
  assert.equal(findRoundTrip(tl, { durationMin: 60, nowMs: T0 }), null);
  assert.equal(findRoundTrip(tl, { durationMin: 60, nowMs: T0, withinHours: 0 }), null);
});

test("findRoundTrip pairs an outbound window with a later return window inside the deadline", () => {
  // cheap in the morning (hours 2-4), expensive midday, cheap again in the evening (hours 8-10)
  const scores = [50, 50, 10, 10, 12, 60, 70, 65, 15, 12, 14, 40, 45, 50, 55, 60, 60, 60, 60, 60, 60, 60, 60, 60];
  const tl = makeTimeline(scores);
  const plan = findRoundTrip(tl, { durationMin: 60, nowMs: T0, withinHours: 12, gapMin: 30 });

  assert.ok(plan);
  assert.equal(plan.enabled, true);
  assert.equal(plan.withinHours, 12);
  assert.ok(plan.pairs.length >= 1);

  const best = plan.pairs[0];
  assert.ok(best.out.startMs >= T0);
  assert.ok(best.back.startMs >= best.out.endMs + 30 * 60000, "return must respect the gap after the outing");
  assert.ok(best.back.endMs <= T0 + 12 * HOUR, "return must land before the deadline");
  assert.equal(best.combined, Number(((best.out.score + best.back.score) / 2).toFixed(1)));

  // the best pair uses the two cheap blocks rather than one cheap + one expensive hour
  assert.ok(best.out.score <= 15 && best.back.score <= 15);

  // pairs come back sorted by combined score, then departure time
  for (let i = 1; i < plan.pairs.length; i += 1) {
    const a = plan.pairs[i - 1];
    const b = plan.pairs[i];
    assert.ok(a.combined <= b.combined || a.out.startMs < b.out.startMs);
  }
  // one pair per departure time
  const starts = plan.pairs.map((p) => p.out.startMs);
  assert.equal(new Set(starts).size, starts.length);
});

test("findRoundTrip returns null when the deadline is too short for both legs", () => {
  const tl = makeTimeline(new Array(24).fill(20));
  // 60 min out + 30 min gap + 60 min back = 2.5 h -> fits in 3 h, not in 2 h
  const fits = findRoundTrip(tl, { durationMin: 60, nowMs: T0, withinHours: 3, gapMin: 30 });
  assert.ok(fits && fits.pairs.length > 0);
  const tooShort = findRoundTrip(tl, { durationMin: 60, nowMs: T0, withinHours: 2, gapMin: 30 });
  assert.equal(tooShort, null);
});

test("findRoundTrip keeps both legs inside daylight when daylightOnly is set", () => {
  const tl = makeTimeline(new Array(24).fill(20));
  const daily = {
    time: ["2027-01-01"],
    sunrise: ["2027-01-01T07:30"],
    sunset: ["2027-01-01T17:00"]
  };
  const plan = findRoundTrip(tl, {
    durationMin: 60, nowMs: T0, withinHours: 24, gapMin: 30, daylightOnly: true, daily, utcOffsetSeconds: 0
  });
  assert.ok(plan);
  for (const p of plan.pairs) {
    assert.ok(p.out.startLocal >= "2027-01-01T07:30" && p.out.endLocal <= "2027-01-01T17:00", `out ${p.out.startLocal}-${p.out.endLocal}`);
    assert.ok(p.back.startLocal >= "2027-01-01T07:30" && p.back.endLocal <= "2027-01-01T17:00", `back ${p.back.startLocal}-${p.back.endLocal}`);
  }
});

/* ── pipeline with the bundled Open-Meteo snapshot ───────────────────── */

// The snapshot starts 2026-12-19T00:00 KST, so pin the orchestrator clock to
// 2026-12-18T16:00Z (= 01:00 KST) — otherwise the horizon runs past the data.
const FIXED_NOW = Date.parse("2026-12-18T16:00:00Z");

function makeHttp() {
  return createHttpClient({
    transport: createFixtureTransport(fixtures),
    cache: new TTLCache({ ttlMs: 600000 }),
    limiter: new RateLimiter({ capacity: 5, refillPerSec: 5 }),
    breaker: new CircuitBreaker()
  });
}

test("normalizeRequest keeps returnWithin in range and defaults it off", () => {
  assert.equal(normalizeRequest({ location: "Seoul" }).returnWithin, 0);
  assert.equal(normalizeRequest({ location: "Seoul", returnWithin: 8 }).returnWithin, 8);
  assert.equal(normalizeRequest({ location: "Seoul", returnWithin: -3 }).returnWithin, 0);
  assert.equal(normalizeRequest({ location: "Seoul", returnWithin: 999 }).returnWithin, 48);
  assert.equal(normalizeRequest({ location: "Seoul" }).gapMin, 30);
  assert.equal(normalizeRequest({ location: "Seoul", gapMin: -10 }).gapMin, 0);
});

test("Go & Return adds a planner span and a verified pair to the run", async () => {
  const orch = createOrchestrator({
    http: makeHttp(),
    llm: { provider: "template" },
    memory: createMemory(null),
    now: () => FIXED_NOW
  });
  const run = await orch.run({ location: "Seoul", activity: "walk", durationMin: 60, horizonHours: 24, returnWithin: 8, language: "en" });

  assert.equal(run.state, "completed");
  assert.equal(run.request.returnWithin, 8);
  const names = run.spans.map((s) => s.name);
  assert.ok(names.includes("planner"), `spans: ${names.join(",")}`);
  assert.ok(names.indexOf("planner") > names.indexOf("critic") && names.indexOf("planner") < names.indexOf("narrative"));
  assert.ok(run.spans.every((s) => s.status === "ok"));

  assert.ok(run.pair && run.pair.available === true, "planner should find a pair");
  assert.equal(run.facts.pair.available, true);
  assert.equal(run.pair.withinHours, 8);
  assert.ok(run.pair.out.startLocal >= "2026-12-19T01:00");
  assert.ok(run.pair.back.endLocal <= "2026-12-19T09:00", `back must end by 09:00 KST, got ${run.pair.back.endLocal}`);
  assert.ok(run.pair.out.endLocal <= run.pair.back.startLocal, "the outing ends before the return leg starts");
  assert.equal(run.pair.combined, Number(((run.pair.out.score + run.pair.back.score) / 2).toFixed(1)));

  assert.equal(run.verification.ok, true);
  assert.equal(run.verification.verification.violations.length, 0);
  assert.ok(run.verification.narrative.tips.some((t) => /Go & return/.test(t)), run.verification.narrative.tips.join(" | "));
  assert.ok(run.verification.narrative.tips.length <= 5, "template tips must stay within the 5-tip schema");
});

test("Korean narrative gets the round-trip tip and still passes the verifier", async () => {
  const orch = createOrchestrator({
    http: makeHttp(),
    llm: { provider: "template" },
    memory: createMemory(null),
    now: () => FIXED_NOW
  });
  const run = await orch.run({ location: "Seoul", activity: "walk", durationMin: 60, horizonHours: 24, returnWithin: 6, language: "ko" });

  assert.equal(run.state, "completed");
  assert.equal(run.verification.ok, true);
  assert.equal(run.verification.verification.violations.length, 0);
  assert.ok(run.verification.narrative.tips.some((t) => /왕복/.test(t)), run.verification.narrative.tips.join(" | "));
});

test("without returnWithin there is no planner span and no pair", async () => {
  const orch = createOrchestrator({
    http: makeHttp(),
    llm: { provider: "template" },
    memory: createMemory(null),
    now: () => FIXED_NOW
  });
  const run = await orch.run({ location: "Seoul", activity: "walk", durationMin: 60, horizonHours: 24 });

  assert.equal(run.state, "completed");
  assert.equal(run.pair, null);
  assert.equal(run.facts.pair, undefined);
  assert.ok(!run.spans.some((s) => s.name === "planner"));
  assert.ok(!run.verification.narrative.tips.some((t) => /Go & return|왕복/.test(t)));
});

test("an impossible return window degrades to an honest 'no pair' note instead of failing", async () => {
  const orch = createOrchestrator({
    http: makeHttp(),
    llm: { provider: "template" },
    memory: createMemory(null),
    now: () => FIXED_NOW
  });
  // 60 min out + 30 min gap + 60 min back needs 2.5 h; ask for 2 h
  const run = await orch.run({ location: "Seoul", activity: "walk", durationMin: 60, horizonHours: 24, returnWithin: 2, language: "en" });

  assert.equal(run.state, "completed");
  assert.equal(run.pair.available, false);
  assert.equal(run.verification.ok, true);
  assert.ok(run.verification.narrative.tips.some((t) => /No go-&-return pair/.test(t)));
});
