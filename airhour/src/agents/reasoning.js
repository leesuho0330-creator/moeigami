/**
 * reasoning.js — Analyst and Critic agents.
 *
 * Analyst  : merges the two hourly series, scores every hour with the
 *            deterministic exposure model, and ranks candidate windows.
 * Critic   : inspects the inputs for coverage, gaps, grid mismatch, stale
 *            snapshots and degraded mode, and assigns a confidence level.
 *
 * Both are pure functions of their inputs (plus the injected clock).
 */

import {
  ACTIVITY, SENSITIVITY, POLLUTANTS, POLLUTANT_BY_KEY,
  buildTimeline, findWindows, findRoundTrip, epochToLocal, hhmm, dayLabel, scoreHour
} from "../core/scoring.js";
import { AgentError } from "./data.js";

const REQUIRED_KEYS = ["pm2_5", "pm10", "ozone", "nitrogen_dioxide"];

export function analystAgent({ request, geo, forecast, air, nowMs }) {
  if (!forecast || !forecast.rows || !forecast.rows.length) {
    throw new AgentError("No forecast rows to analyse", "NO_FORECAST_DATA");
  }
  const airByTime = new Map();
  if (air && Array.isArray(air.rows)) {
    for (const r of air.rows) airByTime.set(r.time, r.a);
  }

  const merged = forecast.rows.map((r) => ({ ...r, a: airByTime.get(r.time) ?? null }));
  const tzOffset = forecast.tzOffset ?? 0;

  const timeline = buildTimeline(merged, {
    sensitivity: request.sensitivity,
    activity: request.activity,
    horizonHours: request.horizonHours,
    nowMs
  });

  if (!timeline.length) {
    throw new AgentError("Forecast does not cover the requested horizon", "HORIZON_NOT_COVERED");
  }

  const windows = findWindows(timeline, {
    durationMin: request.durationMin,
    nowMs,
    horizonHours: request.horizonHours,
    daylightOnly: request.daylightOnly,
    daily: forecast.daily,
    utcOffsetSeconds: tzOffset,
    limit: 3
  });

  if (!windows.length) {
    throw new AgentError(
      request.daylightOnly
        ? "No daylight window of that length was found in the requested horizon"
        : "No complete window of that length fits in the requested horizon",
      "NO_WINDOW"
    );
  }

  const degraded = !air || timeline.every((h) => h.mode === "weather-only");
  const partial = !degraded && timeline.some((h) => h.mode === "weather-only");

  const best = windows[0];
  const bestHour = timeline.find((h) => h.epochMs === best.startMs) || timeline[0];
  const todayLocal = epochToLocal(nowMs, tzOffset).slice(0, 10);

  const metrics = {
    pm2_5: bestHour.subs.pm2_5.value,
    pm10: bestHour.subs.pm10.value,
    ozone: bestHour.subs.ozone.value,
    nitrogen_dioxide: bestHour.subs.nitrogen_dioxide.value,
    sulphur_dioxide: bestHour.subs.sulphur_dioxide.value,
    carbon_monoxide: bestHour.subs.carbon_monoxide.value,
    us_aqi: bestHour.usAqi,
    european_aqi: bestHour.euAqi,
    temp_c: bestHour.w.temp,
    apparent_c: bestHour.w.apparent,
    precip_prob: bestHour.w.precipProb,
    wind_kmh: bestHour.w.wind,
    gust_kmh: bestHour.w.gust,
    uv: bestHour.w.uv,
    humidity: bestHour.w.humidity,
    visibility_km: bestHour.w.visibility == null ? null : Math.round(bestHour.w.visibility / 100) / 10
  };

  const activity = ACTIVITY[request.activity] || ACTIVITY.walk;
  const sensitivity = SENSITIVITY[request.sensitivity] || SENSITIVITY.general;

  const facts = {
    city: geo.name,
    region: [geo.admin1, geo.country].filter(Boolean).join(", "),
    activity: activity.label,
    activityId: activity.id,
    durationMin: request.durationMin,
    sensitivity: sensitivity.label,
    horizonHours: request.horizonHours,
    timezone: forecast.timezone || "local",
    localNow: epochToLocal(nowMs, tzOffset),
    best: {
      day: dayLabel(best.startLocal, todayLocal),
      start: hhmm(best.startLocal),
      end: hhmm(best.endLocal),
      startLocal: best.startLocal,
      endLocal: best.endLocal,
      date: best.startLocal.slice(0, 10),
      score: best.score,
      grade: best.grade.label,
      gradeKo: best.grade.ko
    },
    windows: windows.map((w) => ({
      day: dayLabel(w.startLocal, todayLocal),
      start: hhmm(w.startLocal),
      end: hhmm(w.endLocal),
      startLocal: w.startLocal,
      endLocal: w.endLocal,
      score: w.score,
      grade: w.grade.label
    })),
    metrics,
    score: best.score,
    core: bestHour.core,
    personal: bestHour.personal,
    comfort: bestHour.comfort.total,
    driver: bestHour.driver ? POLLUTANT_BY_KEY[bestHour.driver].symbol : null,
    driverLabel: bestHour.driver ? POLLUTANT_BY_KEY[bestHour.driver].label : null,
    driverKey: bestHour.driver || null,
    driverValue: bestHour.driver ? bestHour.subs[bestHour.driver].value : null,
    driverGrade: bestHour.driver ? bestHour.subs[bestHour.driver].grade.label : null,
    driverGradeKo: bestHour.driver ? bestHour.subs[bestHour.driver].grade.ko : null,
    degraded,
    mode: degraded ? "weather-only" : "full"
  };

  return {
    result: {
      timeline,
      windows,
      facts,
      degraded,
      partial,
      tzOffset,
      timezone: forecast.timezone || null,
      todayLocal,
      profile: { sensitivity: sensitivity.id, sensitivityLabel: sensitivity.label, sensitivityFactor: sensitivity.factor, activity: activity.id, activityLabel: activity.label, activityFactor: activity.factor },
      horizonHours: request.horizonHours
    },
    notes: [
      `${timeline.length} hours scored · best ${hhmm(best.startLocal)}–${hhmm(best.endLocal)} (${best.score})`,
      degraded ? "weather-only: air quality unavailable" : `driver ${facts.driver}`
    ]
  };
}

/**
 * roundTripAgent — the "Go & Return" planner (added 2026-12-26).
 *
 * When the request asks to be home again within N hours, the best single
 * window is not enough: the outing has to end with time for the return leg.
 * This agent pairs an outbound window with a later return window so that
 * (a) the stay lasts at least `gapMin` minutes, (b) the return ends before
 * now + N hours, and (c) the combined exposure score is as low as possible.
 */
export function roundTripAgent({ request, analysis, daily = null, nowMs }) {
  const withinHours = Number(request.returnWithin) || 0;
  const gapMin = request.gapMin ?? 30;
  if (!withinHours) return { result: null, notes: ["round trip off"] };

  const plan = findRoundTrip(analysis.timeline, {
    durationMin: request.durationMin,
    nowMs,
    withinHours,
    gapMin,
    daylightOnly: request.daylightOnly,
    daily,
    utcOffsetSeconds: analysis.tzOffset,
    limit: 3
  });

  if (!plan) {
    return {
      result: { enabled: true, available: false, withinHours, gapMin },
      notes: [`no go-&-return pair fits within ${withinHours} h`]
    };
  }

  const fmt = (w) => ({
    day: dayLabel(w.startLocal, analysis.todayLocal),
    start: hhmm(w.startLocal),
    end: hhmm(w.endLocal),
    startLocal: w.startLocal,
    endLocal: w.endLocal,
    date: w.startLocal.slice(0, 10),
    score: w.score,
    grade: w.grade.label,
    gradeKo: w.grade.ko
  });

  const [best, ...rest] = plan.pairs;
  return {
    result: {
      enabled: true,
      available: true,
      withinHours,
      gapMin: plan.gapMin,
      out: fmt(best.out),
      back: fmt(best.back),
      combined: best.combined,
      awayMin: best.awayMin,
      alternatives: rest.map((p) => ({ out: fmt(p.out), back: fmt(p.back), combined: p.combined }))
    },
    notes: [
      `leave ${hhmm(best.out.startLocal)}–${hhmm(best.out.endLocal)} · back ${hhmm(best.back.startLocal)}–${hhmm(best.back.endLocal)} · combined ${best.combined}`
    ]
  };
}

export function critiqueAgent({ request, geo, forecast, air, analysis, nowMs, fetchedAt }) {
  const checks = [];
  const add = (code, ok, severity, message) => checks.push({ code, ok, severity, message });

  const timeline = analysis.timeline;
  const lastEpoch = timeline[timeline.length - 1]?.epochMs ?? 0;
  const horizonEnd = nowMs + request.horizonHours * 3600 * 1000;
  add("coverage", lastEpoch >= horizonEnd, "warn",
    lastEpoch >= horizonEnd
      ? `Forecast covers the full ${request.horizonHours} h horizon`
      : "Forecast does not reach the end of the requested horizon");

  // Missing value ratio across the requested horizon (air + weather keys)
  let total = 0;
  let missing = 0;
  for (const h of timeline) {
    for (const k of REQUIRED_KEYS) {
      total += 1;
      const v = h.subs[k]?.value;
      if (v == null) missing += 1;
    }
    total += 1;
    if (h.w.temp == null) missing += 1;
  }
  const missingRatio = total ? missing / total : 1;
  add("gaps", missingRatio < 0.2, "warn",
    missingRatio === 0 ? "No missing values in the scored horizon" : `${Math.round(missingRatio * 100)}% of values missing in the scored horizon`);

  // Grid mismatch between weather and air-quality models
  if (air && forecast?.grid && air.grid) {
    const dLat = Math.abs(forecast.grid.lat - air.grid.lat);
    const dLon = Math.abs(forecast.grid.lon - air.grid.lon);
    const far = dLat > 0.35 || dLon > 0.35;
    add("grid", !far, "info",
      far ? `Air-quality grid cell (${air.grid.lat}, ${air.grid.lon}) is offset from the weather cell` : "Weather and air-quality grids agree within 0.35°");
  } else {
    add("grid", false, "warn", "Air-quality grid unavailable (weather-only mode)");
  }

  add("degraded", !analysis.degraded, "warn",
    analysis.degraded ? "Air-quality tool failed: scores are weather-only" : "Full model: weather + air quality");

  const ageMs = fetchedAt ? Math.max(0, nowMs - fetchedAt) : 0;
  const stale = ageMs > 30 * 60000;
  add("freshness", !stale, "info",
    stale ? `Showing a snapshot captured ${Math.round(ageMs / 60000)} min ago` : "Data fetched in this run");

  const failedWarn = checks.filter((c) => !c.ok && (c.severity === "warn" || c.severity === "error"));
  let confidence = "high";
  if (analysis.degraded) confidence = "low";
  else if (failedWarn.length >= 1 || missingRatio > 0.1) confidence = "medium";

  return {
    result: { checks, warnings: failedWarn.map((c) => c.message), confidence, missingRatio },
    notes: [`confidence ${confidence}`, `${failedWarn.length} warning(s)`]
  };
}
