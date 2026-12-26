/**
 * orchestrator.js — the multi-agent runtime.
 *
 * Execution graph (DAG):
 *
 *   intake
 *     └─ geocode
 *          ├─ forecast ────┐        (parallel tools)
 *          └─ airQuality ──┤
 *                          ├─ analyst ─ critic ─ narrative ─ verifier ─ memory
 *
 * The orchestrator owns:
 *   - per-agent spans (id, status, timing, attempts, cache hit, notes)
 *   - critical vs degradable failure policy (air quality may fail -> weather-only mode)
 *   - live progress events for the UI
 *   - the run record returned to the app and saved to the trace log
 */

import { ACTIVITY, SENSITIVITY } from "../core/scoring.js";
import { AgentError, geocodeAgent, forecastAgent, airQualityAgent } from "./data.js";
import { analystAgent, critiqueAgent, roundTripAgent } from "./reasoning.js";
import { narrativeAgent, verifierAgent } from "./language.js";

export function normalizeRequest(input = {}) {
  const rawLocation = String(input.location ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  if (!rawLocation) throw new AgentError("Enter a city or a latitude,longitude pair", "INVALID_LOCATION");

  const activity = Object.prototype.hasOwnProperty.call(ACTIVITY, input.activity) ? input.activity : "walk";
  const sensitivity = Object.prototype.hasOwnProperty.call(SENSITIVITY, input.sensitivity) ? input.sensitivity : "general";
  const durationMin = Math.min(240, Math.max(15, Math.round(Number(input.durationMin) || 60)));
  const horizonHours = Number(input.horizonHours) === 48 ? 48 : 24;
  const language = input.language === "ko" ? "ko" : "en";
  const daylightOnly = Boolean(input.daylightOnly);
  // Go & Return (2026-12-26): 0 = off, otherwise "be home again within N hours".
  const returnWithin = Math.min(48, Math.max(0, Math.round(Number(input.returnWithin) || 0)));
  const gapMin = Math.min(480, Math.max(0, Math.round(Number(input.gapMin) || 30)));

  return { location: rawLocation, activity, durationMin, sensitivity, horizonHours, language, daylightOnly, returnWithin, gapMin };
}

export function createOrchestrator({ http, llm, memory, now = () => Date.now(), emit = () => {} } = {}) {
  async function run(input, hooks = {}) {
    const bus = typeof hooks.onEvent === "function" ? hooks.onEvent : emit;
    const fire = (ev) => { try { bus(ev); } catch (_) { /* listener errors never break a run */ } };

    const runId = `run_${Math.random().toString(36).slice(2, 10)}`;
    const startedAt = now();
    const spans = [];
    let seq = 0;

    const record = {
      id: runId,
      state: "running",
      startedAt,
      totalMs: 0,
      spans,
      request: null,
      geo: null,
      forecastMeta: null,
      airMeta: null,
      analysis: null,
      facts: null,
      critique: null,
      pair: null,
      narrative: null,
      verification: null,
      memory: null,
      error: null,
      stats: null
    };

    const fail = (err) => {
      record.state = "failed";
      record.error = { message: err?.message || String(err), code: err?.code || "ERROR" };
      record.totalMs = now() - startedAt;
      record.stats = snapshotStats();
      fire({ type: "run-end", runId, state: "failed", error: record.error, totalMs: record.totalMs });
      return record;
    };

    function snapshotStats() {
      return {
        requests: http?.stats?.requests ?? 0,
        cacheHits: http?.stats?.cacheHits ?? 0,
        retries: http?.stats?.retries ?? 0,
        failures: http?.stats?.failures ?? 0,
        circuitRejects: http?.stats?.circuitRejects ?? 0,
        cacheSize: http?.cache?.size ?? 0,
        breaker: http?.breaker?.snapshot?.() ?? {}
      };
    }

    async function step(meta, fn, { critical = true } = {}) {
      const span = {
        id: `s${++seq}`,
        name: meta.name,
        title: meta.title,
        role: meta.role,
        status: "running",
        startMs: now(),
        durationMs: 0,
        attempts: 1,
        cacheHit: false,
        notes: [],
        degraded: false,
        error: null,
        code: null
      };
      spans.push(span);
      fire({ type: "span-start", runId, span: { ...span } });
      try {
        const out = await fn(span);
        const payload = out && typeof out === "object" && "result" in out ? out : { result: out };
        span.status = "ok";
        span.notes = payload.notes || [];
        span.attempts = payload.attempts ?? 1;
        span.cacheHit = Boolean(payload.cacheHit);
        span.degraded = Boolean(payload.degraded || payload.result?.fallback || payload.result?.usedFallback || payload.result?.degraded);
        span.durationMs = Math.max(0, now() - span.startMs);
        fire({ type: "span-end", runId, span: { ...span } });
        return payload;
      } catch (err) {
        span.status = "failed";
        span.error = err?.message || String(err);
        span.code = err?.code || null;
        span.durationMs = Math.max(0, now() - span.startMs);
        fire({ type: "span-end", runId, span: { ...span } });
        if (critical) throw err;
        return null;
      }
    }

    /* 1 ── Intake */
    let request;
    try {
      const out = await step(
        { name: "intake", title: "Intake", role: "Validate & normalise the request" },
        async () => {
          const req = normalizeRequest(input);
          return { result: req, notes: [`${req.activity} · ${req.durationMin} min · ${req.sensitivity} · ${req.horizonHours} h · ${req.language}`] };
        }
      );
      request = out.result;
      record.request = request;
    } catch (e) { return fail(e); }

    /* 2 ── Geocode */
    let geo;
    try {
      const out = await step(
        { name: "geocode", title: "Geocoder", role: "Place name → coordinates" },
        async () => geocodeAgent(request, { http })
      );
      geo = out.result;
      record.geo = geo;
    } catch (e) { return fail(e); }

    /* 3 ── Forecast + air quality in parallel (air quality is degradable) */
    const [fSettled, aSettled] = await Promise.allSettled([
      step({ name: "forecast", title: "Forecast", role: "Hourly weather + sunrise/sunset" }, async () => forecastAgent(geo, { http })),
      step({ name: "airQuality", title: "Air quality", role: "Hourly pollutants + AQI" }, async () => airQualityAgent(geo, { http }), { critical: false })
    ]);
    if (fSettled.status === "rejected") return fail(fSettled.reason);
    const fOut = fSettled.value;
    const aOut = aSettled.status === "fulfilled" ? aSettled.value : null;

    record.forecastMeta = {
      timezone: fOut.result.timezone,
      timezoneAbbreviation: fOut.result.timezoneAbbreviation,
      tzOffset: fOut.result.tzOffset,
      hours: fOut.result.hours,
      grid: fOut.result.grid,
      daily: fOut.result.daily,
      current: fOut.result.current,
      fetchedAt: fOut.fetchedAt ?? null
    };
    record.airMeta = aOut
      ? { timezone: aOut.result.timezone, hours: aOut.result.hours, grid: aOut.result.grid, fetchedAt: aOut.fetchedAt ?? null, failed: false }
      : { failed: true };

    /* 4 ── Analyst */
    let analysis;
    try {
      const out = await step(
        { name: "analyst", title: "Exposure analyst", role: "Score every hour · rank windows" },
        async () => analystAgent({ request, geo, forecast: fOut.result, air: aOut ? aOut.result : null, nowMs: startedAt })
      );
      analysis = out.result;
      record.analysis = analysis;
    } catch (e) { return fail(e); }

    /* 5 ── Critic */
    const cOut = await step(
      { name: "critic", title: "Critic", role: "Check coverage, gaps, freshness → confidence" },
      async () => critiqueAgent({
        request, geo, forecast: fOut.result, air: aOut ? aOut.result : null,
        analysis, nowMs: startedAt, fetchedAt: fOut.fetchedAt ?? null
      })
    );
    record.critique = cOut.result;

    /* 5b ── Round-trip planner (only when "home again within N h" is asked for) */
    if (request.returnWithin > 0) {
      const pOut = await step(
        { name: "planner", title: "Round-trip planner", role: "Pair the outing with a return window" },
        async () => roundTripAgent({ request, analysis, daily: fOut.result.daily ?? null, nowMs: startedAt }),
        { critical: false }
      );
      record.pair = pOut?.result || null;
    }

    const facts = { ...analysis.facts, confidence: cOut.result.confidence };
    if (record.pair) facts.pair = record.pair;
    record.facts = facts;

    /* 6 ── Narrative (LLM or template; never fatal) */
    const nOut = await step(
      { name: "narrative", title: "Narrative", role: "Write the plan from FACTS (LLM or template)" },
      async () => narrativeAgent({ facts, language: request.language, llm })
    );
    record.narrative = nOut.result;

    /* 7 ── Verifier (grounding + guardrails) */
    const vOut = await step(
      { name: "verifier", title: "Verifier", role: "Ground every number · block unsafe language" },
      async () => verifierAgent({ narrativeResult: nOut.result, facts, language: request.language })
    );
    record.verification = vOut.result;

    /* 8 ── Memory */
    const mOut = await step(
      { name: "memory", title: "Memory", role: "Save profile & plan locally" },
      async () => ({
        result: memory ? memory.savePlan({ request, geo, analysis, final: vOut.result }) : { saved: false },
        notes: memory ? ["local-only record updated"] : ["memory disabled"]
      }),
      { critical: false }
    );
    record.memory = mOut?.result || null;

    record.totalMs = now() - startedAt;
    record.state = spans.some((s) => s.status === "failed") || analysis.degraded || vOut.result.usedFallback ? "degraded" : "completed";
    record.stats = snapshotStats();
    fire({ type: "run-end", runId, state: record.state, totalMs: record.totalMs });
    return record;
  }

  return { run };
}
