# AirHour — find your cleanest hour outside

[![첫선 제1회 출품작](https://cheotseon.com/assets/expo/badge-1st.svg?v=2)](https://cheotseon.com/?booth=entry-mxtehftw-v4kd6&ref=creator-484&utm_source=creator&utm_medium=badge)
[![AirHour — 첫선 실시간 투표 배지](https://cheotseon.com/api/expo/badge?slug=entry-mxtehftw-v4kd6)](https://cheotseon.com/?booth=entry-mxtehftw-v4kd6&ref=creator-484&utm_source=creator&utm_medium=badge)

**첫선 등단:** 제1회 첫선 AI 등단전 등단관 게시 (2026-12-19) · 출품 등록 확인서 [CS-R1-E0436](https://cheotseon.com/expo/cert/CS-R1-E0436) · [작품 보러 가기](https://cheotseon.com/?booth=entry-mxtehftw-v4kd6&ref=creator-484&utm_source=creator&utm_medium=badge)

**AirHour** is a multi-agent air-aware activity planner. Give it a place, an activity, a duration and
who is going; it reads hourly air-quality and weather forecasts, scores every hour for that person,
and answers with the **best time window to go outside** — plus the reasoning, the evidence, and a
verifier that checks the story against the numbers.

- **Live app:** https://leesuho0330-creator.github.io/moeigami/airhour/
- **Source:** this folder of the repository (`moeigami/airhour`) · MIT License
- **Runs entirely in the browser** — no account, no server, no API key required (optional LLM via Settings)

## ForgeHacks December 2026 — what we added during the event

AirHour was first built and submitted on **19 Dec 2026** (GenHacks · Syntax Hacks 2026 · Zyrelyx). For
**ForgeHacks December 2026** (building window 21–27 Dec 2026 ET) we added the following on **26 Dec 2026**:

- **Go & Return** — a new 10th agent, the *Round-trip planner* (`roundTripAgent` in
  `src/agents/reasoning.js`) built on a new pure planner `findRoundTrip(timeline, opts)` in
  `src/core/scoring.js`. It pairs an outbound window with a later return window so the user is home
  within N hours (`returnWithin` 4–24 h) with at least `gapMin` minutes at the destination, and picks
  the lowest combined exposure score. Shows a go / return card, plus up to 2 alternative pairs.
- **New request options** `returnWithin` / `gapMin` — form select (Go & return · home again within),
  `normalizeRequest`, orchestrator span `planner` (only when the option is on), and the MCP tool
  schema (`plan_outdoor_window`).
- **Narrative + Verifier** — the template prints the go / return pair in English and Korean, and
  the pair's scores are added to the verifier's fact pool so LLM narratives that quote them are
  grounded like every other claim. An impossible window logs an honest `no pair` note.
- **Tests** — `tests/roundtrip.test.mjs` (9 cases: pairing, gap, deadline, daylight, pipeline,
  Korean narrative, impossible window). The suite is now clock-pinned to the fixture snapshot day,
  so **54/54 tests pass** (`node --test tests/`) whenever it runs.

Everything else (scoring model, the original 9 agents, UI) is the 19 Dec build, unchanged. Live:
https://leesuho0330-creator.github.io/moeigami/airhour/

![AirHour result screen](docs/screenshots/result.png)

## What it does

1. You enter a **place** (city name or `lat,lon`), **activity** (walk · run · cycle · kids play · commute),
   **duration**, **profile** (general adult · senior · child · asthma/respiratory), a 24 h or 48 h
   horizon, optional **daylight-only**, optional **Go & Return** (home again within 4–24 h), and the
   narrative language (English / 한국어).
2. A DAG of ten small agents runs (and shows itself running):

   | # | Agent | Job |
   | --- | --- | --- |
   | 1 | Intake | validate + normalise the request |
   | 2 | Geocoder | place → coordinates (Open-Meteo Geocoding) |
   | 3 | Forecast | 72 h hourly weather + sunrise/sunset (Open-Meteo) |
   | 4 | Air quality | 72 h hourly PM2.5, PM10, O₃, NO₂, SO₂, CO, AQI (Open-Meteo) |
   | 5 | Analyst | score every hour with the transparent exposure model, rank non-overlapping windows |
   | 6 | Critic | coverage, gaps, grid mismatch, freshness → confidence level |
   | 7 | Round-trip planner | *Go & Return only:* pair an outbound window with a later return window so you are home within N hours (lowest combined score) |
   | 8 | Narrative | write the plan from the Analyst's fact sheet (LLM if configured, else template) |
   | 9 | Verifier | ground every unit-bearing number, block guarantee/medical wording, replace failing drafts |
   | 10 | Memory | save profile + plan locally (`localStorage`) |

3. You get: the **best window**, the **top 3 windows**, a **48 h exposure timeline**, conditions for
   the start hour, tips and a caution, a **verifier badge** (e.g. “6 numeric claims grounded”), the
   **critic's confidence**, and a full **trace** you can export as JSON. With **Go & Return** on, the
   result also shows a **go / return pair** card and a round-trip tip in the plan.

Also included: a **Trace** tab (span waterfall + JSON export), a **Memory** tab (local history),
an **offline demo mode** driven by a captured Open-Meteo snapshot, and an **MCP server** exposing
AirHour's tools to any MCP client (`plan_outdoor_window` accepts `returnWithin` and `gapMin`).

## Go & Return (added 2026-12-26)

A single best window answers “when should I go?”. Most outings have to come back too — a school run,
a market trip, an errand with a child. Pick **Go & return · home again within** 4 / 6 / 8 / 12 / 24 h
and the Round-trip planner agent searches every departure window `out` and every later return window
`back` that satisfy:

- `back.start ≥ out.end + gapMin` (default 30 min at the destination),
- `back.end ≤ now + withinHours` (you are home before the deadline),
- both legs inside sunrise–sunset when **Daylight only** is ticked,

and picks the pair with the lowest **combined score** = mean of the two leg scores (0–100, same model).
It returns the best pair plus up to two alternatives, and the narrative template prints the pair
(`leave 08:00–09:00, head back 15:00–16:00 — out 21.0/100, return 18.5/100`). All the pair's numbers
are added to the Verifier's fact pool, so an LLM narrative that quotes them is grounded like any other
claim. When no pair fits, the run still completes and the plan says so — no silent fallback.

Pure function: `findRoundTrip(timeline, opts)` in `src/core/scoring.js`; agent: `roundTripAgent` in
`src/agents/reasoning.js`; tests: `tests/roundtrip.test.mjs` (9 cases).

## The score (0–100)

```
score = clamp( max_pollutant_subindex × sensitivity × ventilation + comfort , 0 , 100 )
```

- Pollutant sub-index: piecewise-linear anchors for PM2.5, PM10, O₃, NO₂, SO₂, CO (WHO 2021 guideline
  values + Korean MOE PM grade bands: PM2.5 15/35/75, PM10 30/80/150 µg/m³).
- Sensitivity: general 1.00 · senior 1.25 · child 1.35 · respiratory 1.45.
- Ventilation: commute 0.85 · walk 1.00 · kids 1.15 · cycle 1.25 · run 1.55.
- Comfort (max 30): precipitation chance, apparent temperature, wind gusts, UV, visibility, humidity.
- Grades: Low < 25 · Moderate 25–49 · High 50–74 · Very high ≥ 75.

Constants are transparent design choices shown in the app — not clinical values.

## Why it is resilient

- **Networking:** 9 s timeout, retries (429/5xx/network) with exponential backoff + jitter, per-host
  token-bucket rate limiter, circuit breaker (3 failures → 30 s cooldown), TTL cache persisted locally.
- **Degradation, not failure:** if the air-quality API is down, AirHour answers in weather-only mode
  and lowers confidence; if the LLM is rate-limited, times out, returns junk or a hallucinated
  number, the Verifier swaps in the deterministic template and records why in the trace.
- **Guardrails:** schema checks, unit-aware numeric grounding against the Analyst's facts, banned
  guarantee/medical phrasing, local-only data, untrusted input capped and sanitised.
- **Transparency:** every agent is a span with timing, attempts, cache hit and notes; the whole run
  is exportable as JSON from the Trace tab.

## Quickstart

No build step, no dependencies.

```bash
# serve the folder with any static server
python3 -m http.server 8080
# open http://localhost:8080
```

Turn on **Offline demo fixtures** in the form to run the whole pipeline with no network (bundled
snapshot of Open-Meteo data for Seoul, Busan and Tokyo, captured 2026-12-18T19:16Z).
The unit and MCP tests pin the clock to that snapshot day (`now: () => FIXED_NOW` in the tests,
`AIRHOUR_NOW` for the MCP server) so the suite gives the same result whenever it runs.

### Optional LLM narrative

⚙ Settings → provider:

- `template` (default): deterministic, offline
- `pollinations`: keyless demo LLM (free tier ≈ 1 request / 45 s per network → falls back cleanly)
- `openai`: any OpenAI-compatible base URL + model + key (key stays in this browser's localStorage)

### Tests and evaluation (Node ≥ 18)

```bash
node --test tests/            # 54 unit tests (scoring, http, verifier, orchestrator, round-trip, mcp)
node scripts/evaluate.mjs     # golden scenarios · fault injection · adversarial verifier · latency
node scripts/smoke.mjs Seoul run 60 general 24 en   # one pipeline run in the terminal
node mcp/airhour-mcp.mjs      # MCP server over stdio (set AIRHOUR_OFFLINE=1 for fixtures)
```

Latest evaluation (see [docs/EVALUATION.md](docs/EVALUATION.md)): **5/5** golden scenarios
reproducible, **8/8** injected faults handled as designed, **4/4** grounded narratives accepted,
**10/10** adversarial narratives rejected.

## Project layout

```
index.html            single-page UI: Plan · Trace · Memory · How it works
styles.css            dark glass design system, responsive
src/
  app.js              UI controller
  core/scoring.js     exposure model, grades, window search (pure)
  core/http.js        timeout · retry/backoff · rate limiter · circuit breaker · TTL cache
  core/llm.js         provider abstraction (template · pollinations · openai-compatible)
  core/fixtures.js    offline transport over the captured snapshot
  agents/data.js      Geocoder · Forecast · AirQuality
  agents/reasoning.js Analyst · Critic
  agents/language.js  Narrative · Verifier · template + grounding
  agents/memory.js    localStorage memory
  agents/orchestrator.js  DAG runtime, spans, events, state machine
  data/fixtures.json  Open-Meteo snapshot (CC BY 4.0)
mcp/airhour-mcp.mjs   MCP stdio server (4 tools)
scripts/              smoke.mjs · evaluate.mjs
tests/                node:test suites
docs/                 ARCHITECTURE.md · EVALUATION.md · DISCLOSURES.md · screenshots/
```

## Limitations

- Air-quality fields are **model output** (global CAMS-based grid), not street-level sensors.
- Multipliers are transparent heuristics, not calibrated clinical coefficients.
- No pollen, indoor air, or route-level exposure; 1-hour resolution (windows start on the hour).
- The keyless demo LLM is rate-limited per network; the template provider is the reliable default.

## Data & credits

Weather, air quality and geocoding: [Open-Meteo](https://open-meteo.com) (CC BY 4.0).
Thresholds: WHO 2021 Global Air Quality Guidelines; Korean Ministry of Environment PM grade bands.
See [docs/DISCLOSURES.md](docs/DISCLOSURES.md) for the full list, including AI tools used to build
this project.

> AirHour is an educational planning aid. It is not medical advice. If you have a heart or lung
> condition, follow local advisories and your clinician's guidance.

## License

MIT — see [LICENSE](LICENSE).
