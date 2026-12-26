# AirHour — Architecture

> Multi-agent air-aware activity planner. Finds your cleanest hour outside and shows its work.

AirHour is a static, zero-build web application (ES modules) with an optional local MCP server.
Every model, tool call, guardrail, and fallback runs client-side; the only outbound traffic is
to the three public Open-Meteo endpoints (or to an LLM endpoint the user configures).

## 1. System overview

```
                         ┌─────────────────────────────────────────────┐
    user request ───────▶│  Orchestrator  (agents/orchestrator.js)     │
 (location, activity,    │  · DAG execution, parallel branches          │
  duration, profile…)    │  · per-agent spans & events                  │
                         │  · critical vs degradable failure policy     │
                         └───────┬──────────────────────────────┬──────┘
                                 │                              │
             ┌───────────────────▼────────────┐   ┌─────────────▼─────────────────┐
             │ DATA AGENTS (tools)            │   │ REASONING AGENTS (pure)       │
             │  Geocoder  → geocoding-api     │   │  Analyst: merge + score hours │
             │  Forecast  → api.open-meteo    │   │           + rank windows      │
             │  AirQuality→ air-quality-api   │   │  Critic : coverage, gaps,     │
             │  (shared resilient transport)  │   │           freshness, confidence│
             └────────────────────────────────┘   └─────────────┬─────────────────┘
                                                                │ facts
                         ┌──────────────────────────────────────▼───────┐
                         │ LANGUAGE AGENTS                               │
                         │  Narrative: LLM provider or template          │
                         │  Verifier : schema + grounding + banned words │
                         └──────────────────┬───────────────────────────┘
                                            │ verified narrative
                         ┌──────────────────▼───────────────────────────┐
                         │ MEMORY: profile + last 20 plans (localStorage)│
                         └──────────────────────────────────────────────┘
```

### Execution DAG

```
intake ─▶ geocode ─┬─▶ forecast  ─┐
                   └─▶ airQuality─┤  (run in parallel; airQuality is degradable)
                                  ├─▶ analyst ─▶ critic ─▶ narrative ─▶ verifier ─▶ memory
```

Each node is a **span** (`id`, `status`, `durationMs`, `attempts`, `cacheHit`, `notes`, `degraded`,
`error`, `code`) emitted live to the UI (`span-start`, `span-end`, `run-end`).

### Run states

| State | Meaning |
| --- | --- |
| `completed` | Every span ok, full model, narrative passed verification without fallback |
| `degraded` | Something was lost but the product still answered: air-quality outage → weather-only, LLM failure/bad JSON/failed verification → template, flaky network retried |
| `failed` | A critical agent failed (invalid location, place not found, malformed forecast, no window) |
| `pair` | Go & Return result — `null` when off, `{available:false}` when no pair fits within `returnWithin` h |

## 2. Agent contracts

| Agent | Input | Output | Failure policy |
| --- | --- | --- | --- |
| **Intake** | raw form input | normalised `request` (location ≤ 80 chars, enum checks, duration 15–240, horizon 24/48, language en/ko) | fatal (`INVALID_LOCATION`) |
| **Geocoder** | `request.location` | `{name, admin1, country, lat, lon, alternatives[]}`; accepts `lat,lon` directly | fatal (`PLACE_NOT_FOUND`) |
| **Forecast** | `geo` | 72 hourly rows × 11 weather variables + `daily.sunrise/sunset` + `current` + grid cell | fatal (`BAD_FORECAST_RESPONSE`) |
| **AirQuality** | `geo` | 72 hourly rows × PM2.5, PM10, O₃, NO₂, SO₂, CO, UV, US AQI, EU AQI | **degradable** → weather-only mode |
| **Analyst** | request + both series | scored timeline (every hour), top-3 non-overlapping windows, fact sheet | fatal (`NO_WINDOW`, `HORIZON_NOT_COVERED`) |
| **Critic** | all of the above | checks + warnings + `confidence ∈ {high, medium, low}` | non-fatal |
| **Round-trip planner** (Go & Return, added 2026-12-26) | request (`returnWithin`, `gapMin`, `durationMin`, `daylightOnly`) + scored timeline | `pair: {withinHours, gapMin, out, back, combined, awayMin, alternatives[]}` or `{available:false}`; spans only when `returnWithin > 0` | non-fatal → `facts.pair` |
| **Narrative** | fact sheet + language + LLM config | `{summary, tips[], caution}` + provider metadata + fallback reason | never fatal (template fallback) |
| **Verifier** | narrative + fact sheet (incl. `pair.out.score`, `pair.back.score`, `pair.combined`) | `{ok, claims[], violations[], banned[], schemaErrors[]}`; replaces failing drafts with the template | fatal only if the template itself fails (cannot happen; tests) |
| **Memory** | request, geo, analysis, final | profile + history entry in `localStorage` | non-fatal |

### Fact sheet

The Analyst produces the **only** numbers the Narrative agent is allowed to use: best window,
top-3 windows, the metrics of the start hour (PM2.5, PM10, O₃, NO₂, SO₂, CO, US/EU AQI, temp,
apparent temp, precipitation chance, wind, gust, UV, humidity, visibility), the score breakdown
(core, personal, comfort), driver pollutant, grade labels. The same object is the reference for
the Verifier's grounding check.

## 3. The exposure model (`src/core/scoring.js`)

```
pollution_core = max(sub_index(pollutant))                     over PM2.5, PM10, O₃, NO₂, SO₂, CO
sub_index      = piecewise-linear anchors on concentration (0–100)
personal       = clamp(pollution_core × sensitivity × ventilation, 0, 100)
comfort        = min(30, precip + apparent-temp + gusts + UV + visibility + humidity)
score          = clamp(personal + comfort, 0, 100)
```

* **PM2.5 anchors** — 0→0, 15→20, 35→45, 75→75, 150→100 µg/m³ (Korean MOE grade bands + WHO 2021).
* **PM10 anchors** — 0→0, 30→15, 45→25, 80→45, 150→75, 300→100 µg/m³.
* **O₃ / NO₂ / SO₂ / CO** — anchored on WHO 2021 short-term guideline values (O₃ 100, NO₂ 25, SO₂ 40, CO 4,000 µg/m³).
* **Sensitivity factors** — general 1.00 · senior 1.25 · child 1.35 · respiratory 1.45.
* **Ventilation factors** — commute 0.85 · walk 1.00 · kids 1.15 · cycle 1.25 · run 1.55.
* **Comfort** — precipitation chance above 20 % (up to 15), apparent temp below 8 °C or above 24 °C (up to 12), gust above 35 km/h (up to 10), UV above 5 (up to 6), visibility below 2 km (4), humidity above 60 % when warm (up to 4).
* **Grades** — Low < 25 · Moderate 25–49 · High 50–74 · Very high ≥ 75.
* **Windows** — start must be in the future, fit inside the horizon, be fully covered by data; duration-weighted average across covered hours; top 3 are forced non-overlapping; optional sunrise–sunset filter.

All constants are transparent design choices and are shown on the *How it works* page.
They are not clinical constants and the app says so.

## 4. Resilient tool transport (`src/core/http.js`)

| Concern | Implementation |
| --- | --- |
| Timeout | `AbortController`, 9 s default |
| Retry | up to 2 retries on 429 / 5xx / network errors, exponential backoff + jitter (350 ms → 700 ms + jitter ≤ 120 ms), honours `Retry-After` (capped at 4 s) |
| Rate limiting | per-host token bucket (3 tokens, 3 req/s in the app; 2/s default) |
| Circuit breaker | per host: opens after 3 consecutive failed calls, rejects immediately with `circuitOpen`, half-open probe after 30 s cooldown |
| Cache | 10-minute TTL in the app (5 min), LRU-bounded, persisted to `localStorage`; repeat runs hit cache (`cacheHit` span flag) |
| Transport injection | offline fixtures and injected faults run through the same retry/breaker path as `fetch` |

## 5. Guardrails (`src/agents/language.js`)

1. **Schema validation** — `summary` 10–600 chars, 1–5 tips (each ≤ 240), `caution` ≤ 300.
2. **Numeric grounding** — every number carrying a unit (`µg/m³`, `°C`, `%`, `km/h`, `km`, `UV`, `/100`) is matched against the Analyst's facts for that unit family with tolerance (max 0.6 or 2 % for concentrations, 0.6 for °C, 1 for %, 1 for score). A mismatch is a violation.
3. **Banned language** — guarantees (“guaranteed”, “100% safe”, “zero risk”, “위험 없음”) and medical advice (“take your medication/inhaler”, “increase your dose”, “처방”, “복용량”).
4. **Fallback chain** — failed first draft → deterministic template → re-verify → record `fallbackReason` on the trace. The template is generated from the same fact numbers, so it always grounds.
5. **Untrusted input** — location strings are length-capped (80), control characters stripped; API data is treated as data only.
6. **Local-only** — no accounts, no analytics, no tokens leaving the browser; the optional LLM key is stored only in `localStorage`.

## 6. LLM providers (`src/core/llm.js`)

| Provider | Notes |
| --- | --- |
| `template` (default) | offline, deterministic, zero cost |
| `pollinations` | keyless demo endpoint; free tier limits ~1 request / 45 s per network → 402/429 falls back to template |
| `openai` | any OpenAI-compatible `/chat/completions` endpoint (base URL + model + optional key) |

The prompt includes the fact sheet as JSON and instructs the model to use only those numbers,
avoid medical advice/guarantees, and answer with strict JSON. Regardless of the provider, the
Verifier runs the same checks.

## 7. Memory (`src/agents/memory.js`)

`localStorage["airhour.v1"]` = `{version, profile, history[≤20]}`. The last profile pre-fills the
form; the Memory tab lists past plans and can clear them. Degrades to an in-memory object when
storage is unavailable.

## 8. MCP server (`mcp/airhour-mcp.mjs`)

A stdio JSON-RPC 2.0 (MCP 2024-11-05) server that exposes AirHour's tools to MCP clients:

* `plan_outdoor_window` — full multi-agent pipeline for a request
* `geocode_place`
* `air_quality_now`
* `score_conditions` — pure deterministic score, no network

`AIRHOUR_OFFLINE=1` answers from the bundled fixtures. Run: `node mcp/airhour-mcp.mjs`.

## 9. Data sources

* **Open-Meteo Forecast API** — hourly temperature, apparent temperature, precipitation probability/amount, wind speed/gusts, humidity, cloud cover, UV index, visibility, weather code; daily sunrise/sunset; current conditions. `timezone=auto`, `forecast_days=3`.
* **Open-Meteo Air Quality API** — hourly PM10, PM2.5, CO, NO₂, SO₂, O₃, UV index, US AQI, European AQI. `timezone=auto`, `forecast_days=3`.
* **Open-Meteo Geocoding API** — place search.
* Licence: Open-Meteo data is CC BY 4.0. Thresholds: WHO 2021 Global Air Quality Guidelines; Korean Ministry of Environment PM grade bands.

## 10. Repository layout

```
index.html                single-page UI (Plan · Trace · Memory · How it works)
styles.css                dark glass design system (responsive)
src/
  app.js                  UI controller (form → orchestrator → render → trace/memory)
  core/
    scoring.js            pure exposure model, grading, window search
    http.js               resilient transport: timeout, retry, backoff, limiter, breaker, TTL cache
    llm.js                LLM provider abstraction + prompt + JSON extraction
    fixtures.js           offline transport replaying the captured Open-Meteo snapshot
  agents/
    data.js               Geocoder, Forecast, AirQuality agents + endpoints
    reasoning.js          Analyst, Critic, Round-trip planner agents
    language.js           Narrative, Verifier agents + template narrative + grounding
    memory.js             localStorage memory agent
    orchestrator.js       DAG runtime, spans, events, state machine
  data/fixtures.json      Open-Meteo snapshot (Seoul, Busan, Tokyo) captured 2026-12-18T19:16Z
mcp/airhour-mcp.mjs       MCP stdio server (4 tools)
scripts/smoke.mjs         CLI pipeline run against fixtures
scripts/evaluate.mjs      golden scenarios + fault injection + verifier suite + latency
tests/*.test.mjs          node:test suites (scoring, http, llm, verifier, orchestrator, mcp)
docs/                     ARCHITECTURE.md · EVALUATION.md · DISCLOSURES.md
```

## 11. Known limitations

* Forecast air-quality fields are **model output** (CAMS-based global model at ~0.25–0.5°), not street-level sensor readings; local monitors can differ.
* Factors are heuristic multipliers chosen for transparency, not calibrated against clinical cohorts.
* The comfort model treats apparent temperature, precipitation, gusts, UV and visibility independently; it does not model pollen, indoor air, or personal medication schedules.
* One-hour resolution: windows always start on the hour in the location's timezone.
* The keyless demo LLM is rate-limited per network; it is optional by design.
* Place search is English-ranked by the upstream geocoder; coordinates can be entered directly.
