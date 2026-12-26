/**
 * app.js — AirHour UI controller.
 *
 * Wires the form to the orchestrator, renders the live agent pipeline, the
 * result (best window, timeline, metrics, narrative, verification) and the
 * trace / memory tabs. No framework, no build step — ES modules in the browser.
 */

import { createHttpClient, TTLCache, RateLimiter, CircuitBreaker } from "./core/http.js";
import { createFixtureTransport } from "./core/fixtures.js";
import { createLLM, PROVIDERS } from "./core/llm.js?v=3";
import { createOrchestrator } from "./agents/orchestrator.js";
import { createMemory } from "./agents/memory.js";
import { ACTIVITY, SENSITIVITY, POLLUTANTS, gradeFor, koreanGrade, hhmm } from "./core/scoring.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v, digits = 1) => (v == null || Number.isNaN(Number(v)) ? "–" : String(Math.round(Number(v) * 10 ** digits) / 10 ** digits));

const SETTINGS_KEY = "airhour.settings.v1";
const PREFS_KEY = "airhour.prefs.v1";

const SPAN_TITLES = {
  intake: "Intake",
  geocode: "Geocoder",
  forecast: "Forecast",
  airQuality: "Air quality",
  analyst: "Exposure analyst",
  planner: "Round-trip planner",
  critic: "Critic",
  narrative: "Narrative",
  verifier: "Verifier",
  memory: "Memory"
};
const SPAN_ICON = { running: "◌", ok: "✓", failed: "✗" };

function safeStorage() {
  try {
    const k = "__airhour_probe__";
    localStorage.setItem(k, "1");
    localStorage.removeItem(k);
    return localStorage;
  } catch (_) {
    return null;
  }
}
const storage = safeStorage();

function loadJson(key, fallback) {
  try {
    const raw = storage && storage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}
function saveJson(key, value) {
  try { storage && storage.setItem(key, JSON.stringify(value)); } catch (_) { /* ignore */ }
}

let settings = { provider: "template", baseUrl: "", model: "", apiKey: "", ...loadJson(SETTINGS_KEY, {}) };
let prefs = loadJson(PREFS_KEY, null);
let lastRun = null;
let busy = false;
let fixturesCache = null;

const cache = new TTLCache({ ttlMs: 5 * 60 * 1000, storageKey: "airhour.cache.v2", storage, maxEntries: 40 });
const limiter = new RateLimiter({ capacity: 3, refillPerSec: 3 });
const breaker = new CircuitBreaker({ threshold: 3, cooldownMs: 30000 });
const memory = createMemory(storage);

/* ───────────────────────── tabs ───────────────────────── */

function showTab(name) {
  $$(".navbtn[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
  if (name === "trace") renderTrace();
  if (name === "memory") renderMemory();
}

$$(".navbtn[data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

/* ───────────────────────── settings ───────────────────────── */

const dialog = $("#settingsDialog");
$("#settingsBtn").addEventListener("click", () => {
  $("#setProvider").value = settings.provider;
  $("#setBaseUrl").value = settings.baseUrl || "";
  $("#setModel").value = settings.model || "";
  $("#setApiKey").value = settings.apiKey || "";
  $("#openaiFields").hidden = settings.provider !== "openai";
  if (typeof dialog.showModal === "function") dialog.showModal();
});
$("#setProvider").addEventListener("change", () => {
  $("#openaiFields").hidden = $("#setProvider").value !== "openai";
});
$("#setCancel").addEventListener("click", () => dialog.close());
$("#setSave").addEventListener("click", () => {
  settings = {
    provider: $("#setProvider").value,
    baseUrl: $("#setBaseUrl").value.trim(),
    model: $("#setModel").value.trim(),
    apiKey: $("#setApiKey").value
  };
  saveJson(SETTINGS_KEY, settings);
  updateLlmHint();
  dialog.close();
});

function updateLlmHint() {
  const p = PROVIDERS[settings.provider] || PROVIDERS.template;
  $("#llmHint").textContent = `Narrative provider: ${p.label} — change in ⚙ Settings`;
}

/* ───────────────────────── prefs / form ───────────────────────── */

function applyPrefs() {
  if (!prefs) return;
  if (prefs.location) $("#location").value = prefs.location;
  for (const name of ["activity", "durationMin", "sensitivity", "horizonHours"]) {
    if (prefs[name] != null) {
      const el = $(`input[name="${name}"][value="${prefs[name]}"]`);
      if (el) el.checked = true;
    }
  }
  if (prefs.daylightOnly != null) $("#daylightOnly").checked = Boolean(prefs.daylightOnly);
  if (prefs.returnWithin != null) $("#returnWithin").value = String(prefs.returnWithin);
  if (prefs.language) $("#language").value = prefs.language;
}

function readForm() {
  const fd = new FormData($("#planForm"));
  return {
    location: $("#location").value.trim(),
    activity: fd.get("activity") || "walk",
    durationMin: Number(fd.get("durationMin") || 60),
    sensitivity: fd.get("sensitivity") || "general",
    horizonHours: Number(fd.get("horizonHours") || 24),
    daylightOnly: $("#daylightOnly").checked,
    returnWithin: Number($("#returnWithin").value || 0),
    offline: $("#offlineMode").checked,
    language: $("#language").value || "en"
  };
}

function savePrefs(input) {
  prefs = { ...input };
  saveJson(PREFS_KEY, prefs);
}

/* ───────────────────────── pipeline rendering ───────────────────────── */

function clearPipeline() {
  $("#spanList").innerHTML = "";
  $("#pipeline").hidden = false;
  const st = $("#pipelineState");
  st.textContent = "running…";
  st.className = "pill";
}

function spanRowEl(span) {
  const li = document.createElement("li");
  li.className = "span running";
  li.dataset.id = span.id;
  li.innerHTML =
    `<span class="ico" aria-hidden="true">◌</span>` +
    `<span class="nm">${esc(SPAN_TITLES[span.name] || span.name)}</span>` +
    `<span class="role">${esc(span.role || "")}</span>` +
    `<span class="meta">…</span>`;
  return li;
}

function onRunEvent(ev) {
  if (ev.type === "span-start" || ev.type === "retry") {
    if (ev.type === "span-start") $("#spanList").appendChild(spanRowEl(ev.span));
    return;
  }
  if (ev.type === "span-end") {
    const li = $(`.span[data-id="${ev.span.id}"]`);
    if (!li) return;
    const s = ev.span;
    const degraded = s.status === "ok" && s.degraded;
    li.className = `span ${s.status}${degraded ? " degraded" : ""}`;
    li.querySelector(".ico").textContent = s.status === "ok" ? (degraded ? "⚠" : "✓") : "✗";
    const note = s.status === "failed"
      ? `${s.error}${s.code ? ` (${s.code})` : ""}`
      : (s.notes && s.notes.length ? s.notes.join(" · ") : s.role);
    li.querySelector(".role").textContent = note;
    li.querySelector(".meta").textContent =
      `${s.durationMs} ms${s.cacheHit ? " · cache" : ""}${s.attempts > 1 ? ` · ${s.attempts} tries` : ""}`;
    li.title = note;
    return;
  }
  if (ev.type === "run-end") {
    const st = $("#pipelineState");
    st.textContent = ev.state === "failed" ? "failed" : `${ev.state} · ${ev.totalMs} ms`;
    st.className = `pill ${ev.state === "failed" ? "failed" : ev.state === "degraded" ? "degraded" : "ok"}`;
  }
}

/* ───────────────────────── submit ───────────────────────── */

const planForm = $("#planForm");
planForm.addEventListener("submit", handleSubmit);

async function handleSubmit(e) {
  e.preventDefault();
  if (busy) return;
  const input = readForm();
  if (!input.location) { $("#location").focus(); return; }
  savePrefs(input);

  busy = true;
  const btn = $("#runBtn");
  btn.disabled = true;
  btn.textContent = "Agents working…";
  $("#errorBox").hidden = true;
  $("#result").hidden = true;
  $("#result").innerHTML = "";
  clearPipeline();
  showTab("plan");

  try {
    let transport = null;
    let offlineNow;
    if (input.offline) {
      const fx = await loadFixtures();
      transport = createFixtureTransport(fx);
      // The snapshot is one moment in time: run the offline demo "as of" its capture,
      // so the 24/48 h horizon still lands inside the captured hours on any later day.
      if (fx && fx.capturedAt) offlineNow = () => Date.parse(fx.capturedAt);
    }
    const http = createHttpClient({
      transport,
      cache,
      limiter,
      breaker,
      timeoutMs: 9000,
      retries: 2
    });
    const llm = createLLM({
      provider: settings.provider,
      baseUrl: settings.baseUrl,
      model: settings.model,
      apiKey: settings.apiKey
    });
    const orchestrator = createOrchestrator({ http, llm, memory, emit: onRunEvent, now: offlineNow });
    const run = await orchestrator.run(input);
    run.offline = input.offline;
    lastRun = run;

    if (run.state === "failed") {
      renderError(run.error, run.spans);
    } else {
      renderResult(run);
      $("#result").hidden = false;
    }
    renderTrace();
    renderMemory();
  } catch (err) {
    renderError({ message: err?.message || String(err), code: "CLIENT_ERROR" }, []);
  } finally {
    busy = false;
    btn.disabled = false;
    btn.textContent = "Run the agent team ▸";
  }
}

async function loadFixtures() {
  if (fixturesCache) return fixturesCache;
  const res = await fetch(new URL("./data/fixtures.json", import.meta.url));
  if (!res.ok) throw new Error(`Could not load fixtures.json (${res.status})`);
  fixturesCache = await res.json();
  return fixturesCache;
}

function renderError(error, spans) {
  const box = $("#errorBox");
  const failed = (spans || []).filter((s) => s.status === "failed");
  box.innerHTML =
    `<h2>Run stopped</h2>` +
    `<p><strong>${esc(error?.code || "ERROR")}</strong> · ${esc(error?.message || "Unknown error")}</p>` +
    (failed.length ? `<p class="muted">Failed step: ${esc(failed.map((s) => s.name).join(", "))}</p>` : "") +
    `<p class="muted">Check the place name or try the offline demo fixtures toggle.</p>`;
  box.hidden = false;
}

/* ───────────────────────── result rendering ───────────────────────── */

function renderResult(run) {
  const f = run.facts;
  const v = run.verification;
  const c = run.critique;
  const best = f.best;
  const g = gradeFor(best.score);
  const claims = v.verification.claims.length;
  const violations = v.verification.violations.length;
  const confClass = c.confidence === "high" ? "ok" : c.confidence === "medium" ? "warn" : "low";
  const stateClass = run.state === "completed" ? "ok" : "warn";

  const circ = 2 * Math.PI * 52;
  const dash = (Math.max(0, Math.min(100, best.score)) / 100) * circ;

  const badges = [
    `<span class="badge ${violations === 0 && v.verification.ok ? "ok" : "warn"}">${violations === 0 ? "✓" : "⚠"} Verifier · ${claims} numeric claim${claims === 1 ? "" : "s"} grounded${violations ? ` · ${violations} violation(s)` : ""}</span>`,
    `<span class="badge ${confClass}">Confidence · ${esc(c.confidence)}</span>`,
    `<span class="badge">Narrative · ${v.provider === "template" ? "template (deterministic)" : esc(v.provider)}${v.usedFallback ? " · fallback" : ""}</span>`,
    `<span class="badge ${stateClass}">State · ${esc(run.state)}</span>`,
    `<span class="badge">${run.totalMs} ms</span>`
  ].join("");

  const winHtml = f.windows.map((w, i) => {
    const wg = gradeFor(w.score);
    return `<div class="win ${i === 0 ? "best" : ""}">
      <span class="rank">#${i + 1}</span>
      <div><div class="wt">${esc(w.day === "Today" ? "Today" : w.day)} · ${esc(w.start)}–${esc(w.end)}</div><div class="wd">${esc(f.activity)} · ${f.durationMin} min · ${esc(f.sensitivity)}</div></div>
      <div class="ws"><strong style="color:${wg.color}">${num(w.score)}</strong><span>${esc(w.grade)} · /100</span></div>
    </div>`;
  }).join("");

  const pr = run.pair;
  const pairHtml = pr && pr.available
    ? `<section class="panel">
        <header class="panelhead"><h2>Go &amp; return</h2><span class="pill">home within ${pr.withinHours} h · ${pr.gapMin} min stay</span></header>
        <div class="windows">
          <div class="win best"><span class="rank">OUT</span>
            <div><div class="wt">${esc(pr.out.day === "Today" ? "Today" : pr.out.day)} · ${esc(pr.out.start)}–${esc(pr.out.end)}</div><div class="wd">leave · ${esc(f.activity)} · ${f.durationMin} min</div></div>
            <div class="ws"><strong style="color:${gradeFor(pr.out.score).color}">${num(pr.out.score)}</strong><span>${esc(pr.out.grade)} · /100</span></div></div>
          <div class="win"><span class="rank">BACK</span>
            <div><div class="wt">${esc(pr.back.day === "Today" ? "Today" : pr.back.day)} · ${esc(pr.back.start)}–${esc(pr.back.end)}</div><div class="wd">head home · ${esc(f.activity)} · ${f.durationMin} min</div></div>
            <div class="ws"><strong style="color:${gradeFor(pr.back.score).color}">${num(pr.back.score)}</strong><span>${esc(pr.back.grade)} · /100</span></div></div>
        </div>
        <p class="muted">Combined exposure <b>${num(pr.combined)}/100</b> · away about ${Math.round(pr.awayMin / 6) / 10} h · the planner checked every departure whose return lands before ${pr.withinHours} h from now.</p>
      </section>`
    : pr && pr.available === false
      ? `<section class="panel"><header class="panelhead"><h2>Go &amp; return</h2><span class="pill warn">no pair</span></header><p class="muted">No out-and-back pair fits within ${pr.withinHours} h. Try a longer return window or a shorter activity.</p></section>`
      : "";

  const tl = run.analysis.timeline.slice(0, f.horizonHours);
  const bestStartMs = Date.parse(`${best.startLocal}:00Z`) - run.analysis.tzOffset * 1000;
  const bestEndMs = bestStartMs + f.durationMin * 60000;
  const bars = tl.map((h) => {
    const inBest = h.epochMs >= bestStartMs && h.epochMs < bestEndMs;
    const cls = `tlbar ${h.grade.id}${inBest ? " best" : ""}`;
    return `<div class="${cls}" style="height:${Math.max(8, Math.min(100, h.score))}%" title="${esc(hhmm(h.time))} · ${num(h.score)}/100 · ${esc(h.grade.label)}"></div>`;
  }).join("");
  const axisTimes = [];
  for (let i = 0; i < tl.length; i += 6) axisTimes.push(hhmm(tl[i].time));
  if (tl.length) axisTimes.push(hhmm(tl[tl.length - 1].time));
  const axis = axisTimes.map((t) => `<span>${esc(t)}</span>`).join("");

  const m = f.metrics;
  const metricDefs = [
    { k: "pm2_5", label: "PM2.5", unit: "µg/m³", grade: koreanGrade("pm2_5", m.pm2_5) },
    { k: "pm10", label: "PM10", unit: "µg/m³", grade: koreanGrade("pm10", m.pm10) },
    { k: "ozone", label: "O₃", unit: "µg/m³", grade: koreanGrade("ozone", m.ozone) },
    { k: "no2", label: "NO₂", unit: "µg/m³", grade: koreanGrade("nitrogen_dioxide", m.nitrogen_dioxide), val: m.nitrogen_dioxide },
    { k: "usaqi", label: "US AQI", unit: "", grade: aqiGrade(m.us_aqi), val: m.us_aqi },
    { k: "temp", label: "Temperature", unit: "°C", grade: null, val: m.temp_c },
    { k: "feels", label: "Feels like", unit: "°C", grade: null, val: m.apparent_c },
    { k: "precip", label: "Precipitation", unit: "%", grade: null, val: m.precip_prob },
    { k: "gust", label: "Wind gust", unit: "km/h", grade: null, val: m.gust_kmh },
    { k: "uv", label: "UV index", unit: "", grade: null, val: m.uv },
    { k: "hum", label: "Humidity", unit: "%", grade: null, val: m.humidity },
    { k: "vis", label: "Visibility", unit: "km", grade: null, val: m.visibility_km }
  ];
  const metricHtml = metricDefs.map((d) => {
    const val = d.val !== undefined ? d.val : m[d.k];
    const gl = d.grade && d.grade.level >= 0 ? d.grade.level : "";
    const gradeText = d.grade && d.grade.level >= 0 ? `${esc(d.grade.label)} · ${esc(d.grade.ko)}` : "";
    return `<div class="metric g${gl}"><div class="ml">${esc(d.label)}</div><div class="mv">${num(val)}${d.unit ? `<small>${esc(d.unit)}</small>` : ""}</div><div class="mg">${gradeText}</div></div>`;
  }).join("");

  const criticHtml = c.checks.map((ch) =>
    `<li><span class="${ch.ok ? "ok" : "no"}">${ch.ok ? "✓" : "⚠"}</span><span><b>${esc(ch.code)}</b> — ${esc(ch.message)}</span></li>`
  ).join("");

  const providerNote = v.usedFallback && v.fallbackReason
    ? `<p class="muted">Verifier note: ${esc(v.fallbackReason)}</p>`
    : "";
  const llmLine = v.provider === "template"
    ? "Template provider (deterministic). Configure an LLM in ⚙ Settings for free-form phrasing — it is verified the same way."
    : `LLM: ${esc(v.model || v.provider)}${run.narrative?.usage?.total_tokens ? ` · ${run.narrative.usage.total_tokens} tokens` : ""}`;

  const fetched = run.forecastMeta?.fetchedAt
    ? new Date(run.forecastMeta.fetchedAt).toISOString().replace("T", " ").slice(0, 16) + " UTC"
    : "—";
  const sourceLine = run.offline
    ? "Offline demo: bundled Open-Meteo snapshot captured 2026-12-18T19:16Z (Seoul · Busan · Tokyo)."
    : `Live fetch from Open-Meteo (forecast + air quality) at ${esc(fetched)}; scoring runs on your device.`;

  $("#result").innerHTML = `
    <section class="answer">
      <div class="answer-main">
        <p class="eyebrow">Best window · ${esc(best.day)} · ${esc(f.timezone)}</p>
        <h2 class="big-time">${esc(best.start)} – ${esc(best.end)}</h2>
        <p class="answer-sub">${esc(f.activity)} · ${f.durationMin} min · ${esc(f.sensitivity)} · ${esc(f.city)}${f.region ? `, ${esc(f.region)}` : ""}</p>
        <p class="answer-summary">${esc(g.advice)} Exposure risk <b>${num(best.score)}/100</b> (${esc(best.grade)})${f.degraded ? " — weather-only estimate: air-quality data unavailable" : ""}.</p>
      </div>
      <div class="ring" aria-label="Exposure risk ${num(best.score)} out of 100">
        <svg viewBox="0 0 120 120">
          <circle class="track" cx="60" cy="60" r="52" fill="none" stroke-width="10"/>
          <circle class="val" cx="60" cy="60" r="52" fill="none" stroke-width="10" stroke="${g.color}" stroke-dasharray="${dash.toFixed(1)} ${circ.toFixed(1)}"/>
        </svg>
        <div class="ring-label"><strong>${num(best.score)}</strong><span>/ 100</span><em>${esc(best.grade)}</em></div>
      </div>
    </section>

    <div class="badges">${badges}</div>

    <div class="grid2">
      <div>
        <section class="panel">
          <header class="panelhead"><h2>Top windows</h2><span class="pill">${f.windows.length} ranked</span></header>
          <div class="windows">${winHtml}</div>
        </section>

        ${pairHtml}

        <section class="panel">
          <header class="panelhead"><h2>Exposure score · next ${f.horizonHours} h</h2><span class="pill">0 = cleanest · 100 = worst</span></header>
          <div class="timeline-wrap">
            <div class="timeline">${bars}</div>
            <div class="tlaxis">${axis}</div>
          </div>
          <div class="legend">
            <span><i style="background:#34d399"></i>Low &lt; 25</span>
            <span><i style="background:#facc15"></i>Moderate 25–49</span>
            <span><i style="background:#fb923c"></i>High 50–74</span>
            <span><i style="background:#f43f5e"></i>Very high 75+</span>
            <span><i style="background:transparent;outline:2px solid #fff"></i>Best window</span>
          </div>
        </section>

        <section class="panel">
          <header class="panelhead"><h2>Conditions at ${esc(best.start)}</h2><span class="pill">hourly forecast</span></header>
          <div class="metrics">${metricHtml}</div>
        </section>
      </div>

      <div>
        <section class="panel narr">
          <header class="panelhead"><h2>Your plan</h2><span class="pill">${v.provider === "template" ? "template" : esc(v.provider)}${v.usedFallback ? " · fallback" : ""}</span></header>
          <p class="sum">${esc(v.narrative.summary)}</p>
          <h3>Tips</h3>
          <ul>${v.narrative.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
          <h3>Caution</h3>
          <div class="caution">${esc(v.narrative.caution)}</div>
          <p class="source">${esc(llmLine)}</p>
          ${providerNote}
        </section>

        <section class="panel">
          <header class="panelhead"><h2>Critic &amp; confidence</h2><span class="pill ${confClass}">${esc(c.confidence)}</span></header>
          <ul class="critic-list">${criticHtml}</ul>
        </section>

        <section class="panel">
          <header class="panelhead"><h2>Sources</h2></header>
          <p class="muted">${esc(sourceLine)}</p>
          <p class="muted">Model grid ${run.forecastMeta?.grid ? `${num(run.forecastMeta.grid.lat, 2)}°, ${num(run.forecastMeta.grid.lon, 2)}°` : "—"} · elevation ${run.forecastMeta?.grid?.elevation != null ? `${num(run.forecastMeta.grid.elevation, 0)} m` : "—"} · ${run.forecastMeta?.hours || "—"} hourly rows</p>
          <p class="muted">Not medical advice. People with heart or lung conditions should follow local advisories.</p>
        </section>
      </div>
    </div>
  `;
}

function aqiGrade(v) {
  if (v == null) return { level: -1, label: "No data", ko: "자료 없음" };
  if (v <= 50) return { level: 0, label: "Good", ko: "좋음" };
  if (v <= 100) return { level: 1, label: "Moderate", ko: "보통" };
  if (v <= 150) return { level: 2, label: "Unhealthy (sensitive)", ko: "민감군 나쁨" };
  if (v <= 200) return { level: 3, label: "Unhealthy", ko: "나쁨" };
  return { level: 3, label: "Very unhealthy", ko: "매우 나쁨" };
}

/* ───────────────────────── trace tab ───────────────────────── */

function renderTrace() {
  const empty = $("#traceEmpty");
  const body = $("#traceBody");
  if (!lastRun) { empty.hidden = false; body.hidden = true; $("#exportTrace").disabled = true; return; }
  empty.hidden = true;
  body.hidden = false;
  $("#exportTrace").disabled = false;

  const s = lastRun.stats || {};
  $("#traceStats").innerHTML = [
    `<span class="stat">total <b>${lastRun.totalMs} ms</b></span>`,
    `<span class="stat">spans <b>${lastRun.spans.length}</b></span>`,
    `<span class="stat">requests <b>${s.requests ?? 0}</b></span>`,
    `<span class="stat">cache hits <b>${s.cacheHits ?? 0}</b></span>`,
    `<span class="stat">retries <b>${s.retries ?? 0}</b></span>`,
    `<span class="stat">failures <b>${s.failures ?? 0}</b></span>`,
    `<span class="stat">state <b>${esc(lastRun.state)}</b></span>`
  ].join("");

  const total = Math.max(1, lastRun.totalMs);
  $("#waterfall").innerHTML = lastRun.spans.map((sp) => {
    const left = Math.max(0, Math.min(100, ((sp.startMs - lastRun.startedAt) / total) * 100));
    const width = Math.max(1.5, Math.min(100 - left, (sp.durationMs / total) * 100));
    return `<div class="wf-row ${sp.status === "failed" ? "failed" : ""}">
      <span class="nm">${esc(sp.name)}</span>
      <span class="wf-track"><span class="wf-bar" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></span></span>
      <span class="ms">${sp.durationMs} ms</span>
    </div>`;
  }).join("");

  $("#traceJson").textContent = JSON.stringify(traceExport(lastRun), null, 2);
}

function traceExport(run) {
  return {
    id: run.id,
    state: run.state,
    totalMs: run.totalMs,
    startedAt: run.startedAt,
    request: run.request,
    geo: run.geo,
    forecastMeta: run.forecastMeta,
    airMeta: run.airMeta,
    facts: run.facts,
    critique: run.critique,
    narrative: run.narrative,
    verification: run.verification,
    memory: run.memory,
    stats: run.stats,
    spans: run.spans
  };
}

$("#exportTrace").addEventListener("click", () => {
  if (!lastRun) return;
  const blob = new Blob([JSON.stringify(traceExport(lastRun), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `airhour-trace-${lastRun.id}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

/* ───────────────────────── memory tab ───────────────────────── */

function renderMemory() {
  const state = memory.load();
  const box = $("#memoryBody");
  const profile = state.profile;
  const history = state.history || [];

  let html = "";
  if (profile) {
    html += `<div class="profilebox">
      <span class="badge">Place · ${esc(profile.location)}</span>
      <span class="badge">Activity · ${esc((ACTIVITY[profile.activity] || {}).label || profile.activity)}</span>
      <span class="badge">Profile · ${esc((SENSITIVITY[profile.sensitivity] || {}).label || profile.sensitivity)}</span>
      <span class="badge">Duration · ${profile.durationMin} min</span>
      <span class="badge">Horizon · ${profile.horizonHours} h</span>
      <span class="badge">Language · ${esc(profile.language)}</span>
    </div>`;
  } else {
    html += `<p class="muted">No profile saved yet.</p>`;
  }

  if (history.length) {
    html += `<table class="memtable"><thead><tr><th>When</th><th>Place</th><th>Activity</th><th>Window</th><th>Score</th></tr></thead><tbody>` +
      history.map((h) => `<tr>
        <td>${esc(new Date(h.at).toISOString().replace("T", " ").slice(0, 16))}</td>
        <td>${esc(h.city)}</td>
        <td>${esc(h.activity)} · ${h.durationMin} min · ${esc(h.sensitivity)}</td>
        <td>${esc((h.startLocal || "").slice(11, 16))}–${esc((h.endLocal || "").slice(11, 16))}</td>
        <td>${num(h.score)} <span class="muted">${esc(h.grade)}</span></td>
      </tr>`).join("") + `</tbody></table>`;
  } else {
    html += `<p class="muted">No plans recorded yet.</p>`;
  }
  box.innerHTML = html;
}

$("#clearMemory").addEventListener("click", () => {
  memory.clear();
  renderMemory();
});

/* ───────────────────────── init ───────────────────────── */

applyPrefs();
updateLlmHint();
renderMemory();
