#!/usr/bin/env node
/**
 * airhour-mcp.mjs — an MCP (Model Context Protocol) server over stdio that
 * exposes AirHour's tools to any MCP client (Claude Desktop, Cursor, ...).
 *
 * Tools:
 *   plan_outdoor_window  run the full agent pipeline for one request
 *   geocode_place        resolve a place name to coordinates
 *   air_quality_now      score the current hour for a place
 *   score_conditions     pure exposure score for supplied conditions (no network)
 *
 * Transport: newline-delimited JSON-RPC 2.0 on stdio (MCP 2024-11-05).
 * Offline: set AIRHOUR_OFFLINE=1 to answer from the bundled fixtures.
 */

import readline from "node:readline";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createHttpClient, TTLCache, RateLimiter, CircuitBreaker } from "../src/core/http.js";
import { createFixtureTransport } from "../src/core/fixtures.js";
import { createOrchestrator } from "../src/agents/orchestrator.js";
import { geocodeAgent, forecastAgent, airQualityAgent } from "../src/agents/data.js";
import { scoreHour, koreanGrade, POLLUTANTS } from "../src/core/scoring.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const offline = process.env.AIRHOUR_OFFLINE === "1";
// AIRHOUR_NOW pins the clock (ISO string) so tests / replays of the bundled
// snapshot get the same "now" as the day it was captured.
const nowFn = process.env.AIRHOUR_NOW ? () => Date.parse(process.env.AIRHOUR_NOW) : () => Date.now();
let transport = null;
if (offline) {
  const fixtures = JSON.parse(fs.readFileSync(path.join(here, "../src/data/fixtures.json"), "utf8"));
  transport = createFixtureTransport(fixtures);
}
const http = createHttpClient({
  transport,
  cache: new TTLCache({ ttlMs: 10 * 60000 }),
  limiter: new RateLimiter({ capacity: 3, refillPerSec: 3 }),
  breaker: new CircuitBreaker()
});

const SERVER = { name: "airhour-mcp", version: "1.0.0" };

const TOOLS = [
  {
    name: "plan_outdoor_window",
    description: "Run AirHour's multi-agent pipeline: geocode, fetch hourly weather and air quality, score every hour for a personal profile, and return the best non-overlapping outdoor windows with a verified narrative.",
    inputSchema: {
      type: "object",
      properties: {
        location: { type: "string", description: "City name or 'lat,lon' (e.g. Seoul, Busan, Tokyo)" },
        activity: { type: "string", enum: ["commute", "walk", "kids", "cycle", "run"], default: "walk" },
        durationMin: { type: "number", minimum: 15, maximum: 240, default: 60 },
        sensitivity: { type: "string", enum: ["general", "senior", "child", "respiratory"], default: "general" },
        horizonHours: { type: "number", enum: [24, 48], default: 24 },
        daylightOnly: { type: "boolean", default: false },
        returnWithin: { type: "number", minimum: 0, maximum: 48, default: 0, description: "Go & Return: be home again within this many hours of now (0 = off)" },
        gapMin: { type: "number", minimum: 0, maximum: 480, default: 30, description: "Minimum minutes spent at the destination between the outbound and return legs" },
        language: { type: "string", enum: ["en", "ko"], default: "en" }
      },
      required: ["location"]
    }
  },
  {
    name: "geocode_place",
    description: "Resolve a place name to coordinates and timezone via Open-Meteo Geocoding.",
    inputSchema: { type: "object", properties: { location: { type: "string" } }, required: ["location"] }
  },
  {
    name: "air_quality_now",
    description: "Return the current-hour pollutant snapshot and personal exposure score for a place.",
    inputSchema: {
      type: "object",
      properties: {
        location: { type: "string" },
        activity: { type: "string", enum: ["commute", "walk", "kids", "cycle", "run"], default: "walk" },
        sensitivity: { type: "string", enum: ["general", "senior", "child", "respiratory"], default: "general" }
      },
      required: ["location"]
    }
  },
  {
    name: "score_conditions",
    description: "Pure deterministic exposure score for supplied conditions (no network call).",
    inputSchema: {
      type: "object",
      properties: {
        pm2_5: { type: "number" }, pm10: { type: "number" }, ozone: { type: "number" },
        nitrogen_dioxide: { type: "number" }, sulphur_dioxide: { type: "number" }, carbon_monoxide: { type: "number" },
        temperature_c: { type: "number" }, apparent_c: { type: "number" }, precip_prob: { type: "number" },
        wind_kmh: { type: "number" }, gust_kmh: { type: "number" }, uv: { type: "number" },
        humidity: { type: "number" }, visibility_km: { type: "number" },
        activity: { type: "string", enum: ["commute", "walk", "kids", "cycle", "run"], default: "walk" },
        sensitivity: { type: "string", enum: ["general", "senior", "child", "respiratory"], default: "general" }
      }
    }
  }
];

const text = (obj) => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }] });

async function callTool(name, args = {}) {
  if (name === "plan_outdoor_window") {
    if (!args.location) throw new Error("location is required");
    const orch = createOrchestrator({ http, llm: { provider: "template" }, memory: null, now: nowFn });
    const run = await orch.run({
      location: args.location, activity: args.activity || "walk", durationMin: args.durationMin || 60,
      sensitivity: args.sensitivity || "general", horizonHours: args.horizonHours || 24,
      daylightOnly: Boolean(args.daylightOnly), returnWithin: args.returnWithin || 0, gapMin: args.gapMin || 30,
      language: args.language || "en"
    });
    if (run.state === "failed") return { isError: true, ...text({ error: run.error, spans: run.spans.map((s) => ({ name: s.name, status: s.status, error: s.error })) }) };
    return text({
      state: run.state,
      city: run.geo.name,
      region: [run.geo.admin1, run.geo.country].filter(Boolean).join(", "),
      timezone: run.forecastMeta.timezone,
      facts: run.facts,
      narrative: run.verification.narrative,
      provider: run.verification.provider,
      verification: {
        ok: run.verification.ok,
        checkedClaims: run.verification.verification.claims.length,
        violations: run.verification.verification.violations
      },
      confidence: run.critique.confidence,
      warnings: run.critique.warnings,
      trace: run.spans.map((s) => ({ name: s.name, status: s.status, durationMs: s.durationMs, notes: s.notes }))
    });
  }

  if (name === "geocode_place") {
    if (!args.location) throw new Error("location is required");
    const out = await geocodeAgent({ location: String(args.location) }, { http });
    return text(out.result);
  }

  if (name === "air_quality_now") {
    if (!args.location) throw new Error("location is required");
    const geoOut = await geocodeAgent({ location: String(args.location) }, { http });
    const geo = geoOut.result;
    const fOut = await forecastAgent(geo, { http });
    const aOut = await airQualityAgent(geo, { http });
    const nowMs = nowFn();
    const fRow = fOut.result.rows.find((r) => r.epochMs >= nowMs) || fOut.result.rows[0];
    const aRow = aOut.result.rows.find((r) => r.time === fRow.time) || { a: null };
    const scored = scoreHour({ ...fRow, a: aRow.a }, { activity: args.activity || "walk", sensitivity: args.sensitivity || "general" });
    const pollutants = {};
    for (const p of POLLUTANTS) {
      const v = scored.subs[p.key]?.value;
      pollutants[p.key] = { value: v, unit: p.unit, subIndex: scored.subs[p.key]?.sub ?? null, koreanGrade: v == null ? null : koreanGrade(p.key, v) };
    }
    return text({ city: geo.name, time: fRow.time, score: scored.score, grade: scored.grade, driver: scored.driver, pollutants, weather: fRow.w, usAqi: scored.usAqi, europeanAqi: scored.euAqi });
  }

  if (name === "score_conditions") {
    const a = args || {};
    const row = {
      time: new Date(nowFn()).toISOString().slice(0, 13) + ":00",
      epochMs: nowFn(),
      w: {
        temp: a.temperature_c ?? null, apparent: a.apparent_c ?? a.temperature_c ?? null,
        precipProb: a.precip_prob ?? 0, wind: a.wind_kmh ?? null, gust: a.gust_kmh ?? null,
        humidity: a.humidity ?? null, uv: a.uv ?? 0, visibility: a.visibility_km != null ? a.visibility_km * 1000 : null, cloud: null, precip: 0, code: null
      },
      a: {
        pm2_5: a.pm2_5 ?? null, pm10: a.pm10 ?? null, ozone: a.ozone ?? null, nitrogen_dioxide: a.nitrogen_dioxide ?? null,
        sulphur_dioxide: a.sulphur_dioxide ?? null, carbon_monoxide: a.carbon_monoxide ?? null, us_aqi: null, european_aqi: null
      }
    };
    const s = scoreHour(row, { activity: a.activity || "walk", sensitivity: a.sensitivity || "general" });
    return text({ score: s.score, grade: s.grade, mode: s.mode, driver: s.driver, core: s.core, personal: s.personal, comfort: s.comfort, subs: s.subs });
  }

  throw new Error(`Unknown tool: ${name}`);
}

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (method === "initialize") {
    return send({
      jsonrpc: "2.0", id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: SERVER
      }
    });
  }
  if (method === "notifications/initialized" || method === "notifications/cancelled") return undefined;
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  if (method === "tools/call") {
    try {
      const out = await callTool(params?.name, params?.arguments || {});
      return send({ jsonrpc: "2.0", id, result: out });
    } catch (e) {
      return send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: `${e.code || "ERROR"}: ${e.message}` }] } });
    }
  }
  if (isNotification) return undefined;
  return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
}

if (process.env.AIRHOUR_MCP_TEST_IMPORT !== "1") {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch (_) { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
    handle(msg).catch((e) => {
      if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(e.message || e) } });
    });
  });
}

export { TOOLS, callTool, handle };
