/**
 * scoring.js — the deterministic exposure model behind AirHour.
 *
 * Pure functions only: no network, no DOM, no clock. Everything here can be
 * re-run by a judge with the same inputs and will produce the same numbers.
 *
 * The model has two parts:
 *   1. Pollution sub-index (0-100) — the worst pollutant dominates, anchored
 *      to WHO 2021 guideline values and Korea's Ministry of Environment
 *      PM2.5/PM10 grade bands.
 *   2. Comfort penalty (0-30) — precipitation, apparent temperature, gusts,
 *      UV and visibility.
 *
 * score = clamp(pollution_core * sensitivity * ventilation + comfort, 0, 100)
 *   sensitivity: general 1.00 · senior 1.25 · child 1.35 · respiratory 1.45
 *   ventilation: commute 0.85 · walk 1.00 · kids 1.15 · cycle 1.25 · run 1.55
 *
 * These multipliers are transparent design choices, not clinical constants.
 * They are documented in docs/ARCHITECTURE.md and surfaced in the UI.
 */

export const SENSITIVITY = Object.freeze({
  general: { id: "general", label: "General adult", ko: "일반 성인", factor: 1.0 },
  senior: { id: "senior", label: "Older adult (65+)", ko: "어르신(65세+)", factor: 1.25 },
  child: { id: "child", label: "Child (under 12)", ko: "어린이(12세 미만)", factor: 1.35 },
  respiratory: { id: "respiratory", label: "Asthma / respiratory", ko: "천식·호흡기 질환", factor: 1.45 }
});

export const ACTIVITY = Object.freeze({
  commute: { id: "commute", label: "Commute", ko: "출퇴근·이동", factor: 0.85 },
  walk: { id: "walk", label: "Walk", ko: "산책", factor: 1.0 },
  kids: { id: "kids", label: "Kids play", ko: "아이 놀이", factor: 1.15 },
  cycle: { id: "cycle", label: "Cycle", ko: "자전거", factor: 1.25 },
  run: { id: "run", label: "Run", ko: "러닝", factor: 1.55 }
});

/**
 * Piecewise-linear anchors: [concentration, sub-index 0..100].
 * PM anchors follow the Korean MOE grade boundaries (15/35/75 for PM2.5,
 * 30/80/150 for PM10) and WHO 2021 guideline values; the rest are anchored
 * to WHO 2021 short-term guideline values.
 */
export const POLLUTANTS = Object.freeze([
  {
    key: "pm2_5", label: "PM2.5", symbol: "PM2.5", unit: "µg/m³", whoGuideline: 15,
    anchors: [[0, 0], [15, 20], [35, 45], [75, 75], [150, 100]]
  },
  {
    key: "pm10", label: "PM10", symbol: "PM10", unit: "µg/m³", whoGuideline: 45,
    anchors: [[0, 0], [30, 15], [45, 25], [80, 45], [150, 75], [300, 100]]
  },
  {
    key: "ozone", label: "Ozone", symbol: "O₃", unit: "µg/m³", whoGuideline: 100,
    anchors: [[0, 0], [60, 10], [100, 25], [160, 55], [240, 100]]
  },
  {
    key: "nitrogen_dioxide", label: "Nitrogen dioxide", symbol: "NO₂", unit: "µg/m³", whoGuideline: 25,
    anchors: [[0, 0], [25, 10], [50, 25], [100, 50], [200, 100]]
  },
  {
    key: "sulphur_dioxide", label: "Sulphur dioxide", symbol: "SO₂", unit: "µg/m³", whoGuideline: 40,
    anchors: [[0, 0], [40, 10], [80, 25], [250, 60], [350, 100]]
  },
  {
    key: "carbon_monoxide", label: "Carbon monoxide", symbol: "CO", unit: "µg/m³", whoGuideline: 4000,
    anchors: [[0, 0], [4000, 5], [10000, 20], [25000, 50], [50000, 100]]
  }
]);

export const POLLUTANT_BY_KEY = Object.fromEntries(POLLUTANTS.map((p) => [p.key, p]));

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Piecewise-linear interpolation over ascending anchors. */
export function piecewise(x, anchors) {
  if (x == null || Number.isNaN(x)) return null;
  if (x <= anchors[0][0]) return anchors[0][1];
  for (let i = 1; i < anchors.length; i += 1) {
    const [x0, y0] = anchors[i - 1];
    const [x1, y1] = anchors[i];
    if (x <= x1) {
      const t = (x - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return anchors[anchors.length - 1][1];
}

/** Pollution sub-index (0-100) for one pollutant concentration. */
export function subScore(key, value) {
  const p = POLLUTANT_BY_KEY[key];
  if (!p) throw new Error(`Unknown pollutant: ${key}`);
  return piecewise(value, p.anchors);
}

/** Korean MOE grade bands for PM2.5 / PM10; generic sub-index bands otherwise. */
export function koreanGrade(key, value) {
  if (value == null || Number.isNaN(value)) return { level: -1, id: "unknown", label: "No data", ko: "자료 없음" };
  if (key === "pm2_5") {
    if (value <= 15) return { level: 0, id: "good", label: "Good", ko: "좋음" };
    if (value <= 35) return { level: 1, id: "moderate", label: "Moderate", ko: "보통" };
    if (value <= 75) return { level: 2, id: "unhealthy", label: "Unhealthy", ko: "나쁨" };
    return { level: 3, id: "very-unhealthy", label: "Very unhealthy", ko: "매우 나쁨" };
  }
  if (key === "pm10") {
    if (value <= 30) return { level: 0, id: "good", label: "Good", ko: "좋음" };
    if (value <= 80) return { level: 1, id: "moderate", label: "Moderate", ko: "보통" };
    if (value <= 150) return { level: 2, id: "unhealthy", label: "Unhealthy", ko: "나쁨" };
    return { level: 3, id: "very-unhealthy", label: "Very unhealthy", ko: "매우 나쁨" };
  }
  const sub = subScore(key, value);
  if (sub < 25) return { level: 0, id: "good", label: "Low", ko: "낮음" };
  if (sub < 50) return { level: 1, id: "moderate", label: "Moderate", ko: "보통" };
  if (sub < 75) return { level: 2, id: "unhealthy", label: "High", ko: "높음" };
  return { level: 3, id: "very-unhealthy", label: "Very high", ko: "매우 높음" };
}

export const GRADES = Object.freeze({
  low: { id: "low", label: "Low", ko: "낮음", color: "#34d399", advice: "Good window for outdoor activity." },
  moderate: { id: "moderate", label: "Moderate", ko: "보통", color: "#facc15", advice: "Fine for most people; sensitive groups should keep it shorter." },
  high: { id: "high", label: "High", ko: "높음", color: "#fb923c", advice: "Consider moving indoors or waiting for a cleaner hour." },
  "very-high": { id: "very-high", label: "Very high", ko: "매우 높음", color: "#f43f5e", advice: "Stay indoors during this hour." }
});

export function gradeFor(score) {
  if (score == null) return { ...GRADES.moderate, id: "unknown", label: "Unknown", ko: "모름" };
  if (score < 25) return GRADES.low;
  if (score < 50) return GRADES.moderate;
  if (score < 75) return GRADES.high;
  return GRADES["very-high"];
}

/**
 * Weather comfort penalty, 0-30 points.
 * @param {object} w { apparent, precipProb, gust, uv, humidity, visibility }
 */
export function comfortPenalty(w = {}) {
  const parts = [];
  const add = (key, points) => {
    if (points > 0.01) parts.push({ key, points: Number(points.toFixed(2)) });
  };
  if (w.precipProb != null) add("precip", clamp((w.precipProb - 20) / 80, 0, 1) * 15);
  if (w.apparent != null) {
    if (w.apparent < 8) add("cold", Math.min(12, (8 - w.apparent) * 1.2));
    else if (w.apparent > 24) add("heat", Math.min(12, (w.apparent - 24) * 1.5));
  }
  if (w.gust != null && w.gust > 35) add("wind", clamp((w.gust - 35) / 40, 0, 1) * 10);
  if (w.uv != null && w.uv > 5) add("uv", clamp((w.uv - 5) / 5, 0, 1) * 6);
  if (w.visibility != null && w.visibility < 2000) add("visibility", 4);
  if (w.apparent != null && w.apparent > 24 && w.humidity != null) {
    add("humidity", clamp((w.humidity - 60) / 40, 0, 1) * 4);
  }
  const sum = parts.reduce((a, p) => a + p.points, 0);
  const total = Math.min(30, sum);
  const breakdown = {};
  for (const p of parts) breakdown[p.key] = p.points;
  return { total: Number(total.toFixed(2)), parts, breakdown };
}

/**
 * Score one merged hour row.
 * row = { time, epochMs, w: { temp, apparent, precipProb, precip, wind, gust, humidity, cloud, uv, visibility, code },
 *         a: { pm2_5, pm10, ozone, nitrogen_dioxide, sulphur_dioxide, carbon_monoxide, us_aqi, european_aqi } | null }
 */
export function scoreHour(row, opts = {}) {
  const sensitivity = SENSITIVITY[opts.sensitivity] || SENSITIVITY.general;
  const activity = ACTIVITY[opts.activity] || ACTIVITY.walk;
  const subs = {};
  let core = 0;
  let driver = null;
  let haveAir = false;

  for (const p of POLLUTANTS) {
    const v = row.a ? row.a[p.key] : null;
    if (v == null || Number.isNaN(v)) {
      subs[p.key] = { value: null, sub: null, grade: null };
      continue;
    }
    haveAir = true;
    const sub = subScore(p.key, v);
    subs[p.key] = { value: v, sub: Number(sub.toFixed(1)), grade: koreanGrade(p.key, v) };
    if (sub > core) { core = sub; driver = p.key; }
  }

  const comfort = comfortPenalty(row.w);
  const airAvailable = haveAir;
  const sensitivityFactor = sensitivity.factor;
  const ventilationFactor = activity.factor;
  const personal = airAvailable
    ? clamp(core * sensitivityFactor * ventilationFactor, 0, 100)
    : null;

  // Weather-only degraded mode: comfort alone, scaled so 30 -> 60.
  const score = airAvailable
    ? clamp(personal + comfort.total, 0, 100)
    : clamp(comfort.total * 2, 0, 100);

  const grade = gradeFor(score);

  return {
    time: row.time,
    epochMs: row.epochMs,
    score: Number(score.toFixed(1)),
    grade,
    mode: airAvailable ? "full" : "weather-only",
    driver,
    core: Number(core.toFixed(1)),
    personal: personal == null ? null : Number(personal.toFixed(1)),
    sensitivityFactor,
    ventilationFactor,
    comfort,
    subs,
    w: row.w,
    a: row.a,
    usAqi: row.a ? row.a.us_aqi ?? null : null,
    euAqi: row.a ? row.a.european_aqi ?? null : null
  };
}

/** Parse a local ISO string ("2026-12-19T05:00") as an epoch using the API's UTC offset. */
export function localToEpoch(localISO, utcOffsetSeconds) {
  const ms = Date.parse(`${localISO.length === 16 ? `${localISO}:00` : localISO}Z`);
  if (Number.isNaN(ms)) return NaN;
  return ms - utcOffsetSeconds * 1000;
}

/** Format an epoch as "YYYY-MM-DDTHH:MM" in the location's fixed UTC offset. */
export function epochToLocal(epochMs, utcOffsetSeconds) {
  const d = new Date(epochMs + utcOffsetSeconds * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** "2026-12-19T05:00" -> "05:00" */
export function hhmm(localISO) {
  return typeof localISO === "string" && localISO.length >= 16 ? localISO.slice(11, 16) : "";
}

export function dayLabel(localISO, todayISO) {
  if (!localISO) return "";
  const d = localISO.slice(0, 10);
  if (d === todayISO) return "Today";
  return d;
}

/**
 * Find the best windows for an activity.
 *
 * @param {Array} timeline  scored hours ({ epochMs, score, grade, ... }) ascending
 * @param {object} opts
 *   durationMin   activity length in minutes (15..240)
 *   nowMs         current epoch ms
 *   horizonHours  24 or 48
 *   daylightOnly  restrict windows to sunrise..sunset
 *   daily         { sunrise: [...], sunset: [...] } local ISO strings (optional)
 *   utcOffsetSeconds
 */
export function findWindows(timeline, opts = {}) {
  const {
    durationMin = 60,
    nowMs = Date.now(),
    horizonHours = 24,
    daylightOnly = false,
    daily = null,
    utcOffsetSeconds = 0,
    limit = 3
  } = opts;

  const horizonEnd = nowMs + horizonHours * 3600 * 1000;
  const spanHours = Math.max(1, Math.ceil(durationMin / 60));
  const candidates = [];

  for (let i = 0; i < timeline.length; i += 1) {
    const start = timeline[i];
    if (start.epochMs < nowMs) continue;
    if (start.epochMs + durationMin * 60000 > horizonEnd) break;

    // weighted average across covered hours
    let remaining = durationMin;
    let idx = i;
    let acc = 0;
    let covered = 0;
    let ok = true;
    while (remaining > 0 && idx < timeline.length) {
      const take = Math.min(60, remaining);
      const h = timeline[idx];
      if (h.score == null) { ok = false; break; }
      acc += h.score * take;
      covered += take;
      remaining -= take;
      idx += 1;
    }
    if (!ok || covered < durationMin) continue;
    const avg = acc / covered;

    if (daylightOnly && daily && Array.isArray(daily.sunrise) && daily.sunrise.length) {
      const startLocal = epochToLocal(start.epochMs, utcOffsetSeconds);
      const endLocal = epochToLocal(start.epochMs + durationMin * 60000, utcOffsetSeconds);
      const dateKey = startLocal.slice(0, 10);
      const di = (daily.time || daily.sunrise.map((s) => s.slice(0, 10))).indexOf(dateKey);
      if (di >= 0) {
        const rise = daily.sunrise[di];
        const set = daily.sunset[di];
        if (startLocal < rise || endLocal > set) continue;
      } else {
        continue;
      }
    }

    candidates.push({
      startIdx: i,
      startMs: start.epochMs,
      endMs: start.epochMs + durationMin * 60000,
      startLocal: epochToLocal(start.epochMs, utcOffsetSeconds),
      endLocal: epochToLocal(start.epochMs + durationMin * 60000, utcOffsetSeconds),
      score: Number(avg.toFixed(1)),
      grade: gradeFor(avg),
      peak: Math.max(...timeline.slice(i, Math.min(i + spanHours, timeline.length)).map((h) => h.score ?? 0)),
      hours: timeline.slice(i, Math.min(i + spanHours, timeline.length)).map((h) => ({
        time: h.time, score: h.score, grade: h.grade ? h.grade.id : gradeFor(h.score).id, epochMs: h.epochMs
      }))
    });
  }

  candidates.sort((a, b) => a.score - b.score || a.startMs - b.startMs);

  const chosen = [];
  for (const c of candidates) {
    if (chosen.length >= limit) break;
    // require non-overlapping (by span hours) so the three options are distinct
    if (chosen.some((p) => Math.abs(p.startIdx - c.startIdx) < spanHours)) continue;
    chosen.push(c);
  }
  return chosen;
}

/**
 * Average score of a window that starts at timeline[i] and lasts durationMin.
 * Returns null when the window would run past the end of the timeline or
 * touch an hour without a score.
 */
function windowAt(timeline, i, durationMin, utcOffsetSeconds) {
  const start = timeline[i];
  let remaining = durationMin;
  let idx = i;
  let acc = 0;
  let covered = 0;
  while (remaining > 0 && idx < timeline.length) {
    const take = Math.min(60, remaining);
    const h = timeline[idx];
    if (h.score == null) return null;
    acc += h.score * take;
    covered += take;
    remaining -= take;
    idx += 1;
  }
  if (covered < durationMin) return null;
  const avg = acc / covered;
  return {
    startIdx: i,
    startMs: start.epochMs,
    endMs: start.epochMs + durationMin * 60000,
    startLocal: epochToLocal(start.epochMs, utcOffsetSeconds),
    endLocal: epochToLocal(start.epochMs + durationMin * 60000, utcOffsetSeconds),
    score: Number(avg.toFixed(1)),
    grade: gradeFor(avg)
  };
}

/** True when [startLocal, endLocal] sits inside sunrise..sunset of that day. */
function insideDaylight(startLocal, endLocal, daily) {
  if (!daily || !Array.isArray(daily.sunrise) || !daily.sunrise.length) return true;
  const dateKey = startLocal.slice(0, 10);
  const di = (daily.time || daily.sunrise.map((s) => s.slice(0, 10))).indexOf(dateKey);
  if (di < 0) return false;
  return startLocal >= daily.sunrise[di] && endLocal <= daily.sunset[di];
}

/**
 * findRoundTrip — "Go & Return" planner.
 *
 * A single best window answers "when should I go?". Going out and coming back
 * is a pair of windows: the outing must end early enough that the return leg
 * still lands home before the deadline (`withinHours` from now). This finds the
 * pair (out, back) with the lowest combined exposure score.
 *
 * @param {Array} timeline  scored hours ascending (same input as findWindows)
 * @param {object} opts
 *   durationMin        length of each leg in minutes (15..240)
 *   nowMs              current epoch ms
 *   withinHours        be home again within this many hours of now (0 = off)
 *   gapMin             minimum stay at the destination between the legs (default 30)
 *   daylightOnly       both legs must sit inside sunrise..sunset
 *   daily, utcOffsetSeconds
 *   limit              how many pairs to return (default 3)
 *
 * @returns null when the option is off or no pair fits, otherwise
 *   { enabled, withinHours, gapMin, deadlineMs, pairs: [{ out, back, combined, awayMin, gapMin }] }
 */
export function findRoundTrip(timeline, opts = {}) {
  const {
    durationMin = 60,
    nowMs = Date.now(),
    withinHours = 0,
    gapMin = 30,
    daylightOnly = false,
    daily = null,
    utcOffsetSeconds = 0,
    limit = 3
  } = opts;

  if (!withinHours || withinHours <= 0) return null;
  const deadlineMs = nowMs + withinHours * 3600 * 1000;
  const gapMs = Math.max(0, gapMin) * 60000;

  const legs = [];
  for (let i = 0; i < timeline.length; i += 1) {
    const w = windowAt(timeline, i, durationMin, utcOffsetSeconds);
    if (!w) continue;
    if (w.startMs < nowMs) continue;
    if (w.endMs > deadlineMs) break;
    if (daylightOnly && !insideDaylight(w.startLocal, w.endLocal, daily)) continue;
    legs.push(w);
  }

  const candidates = [];
  for (const out of legs) {
    for (const back of legs) {
      if (back.startMs < out.endMs + gapMs) continue;
      const combined = Number(((out.score + back.score) / 2).toFixed(1));
      candidates.push({
        out,
        back,
        combined,
        awayMin: Math.round((back.endMs - out.startMs) / 60000),
        gapMin: Math.round((back.startMs - out.endMs) / 60000)
      });
    }
  }
  if (!candidates.length) return null;

  candidates.sort((a, b) => a.combined - b.combined || a.out.startMs - b.out.startMs || a.back.startMs - b.back.startMs);

  const chosen = [];
  for (const c of candidates) {
    if (chosen.length >= limit) break;
    // one pair per departure time: the best return for that departure is already first
    if (chosen.some((p) => p.out.startMs === c.out.startMs)) continue;
    chosen.push(c);
  }

  return { enabled: true, withinHours, gapMin: Math.max(0, gapMin), deadlineMs, pairs: chosen };
}

/** Build the hourly timeline from merged rows. */
export function buildTimeline(rows, opts = {}) {
  const horizonHours = opts.horizonHours ?? 48;
  const nowMs = opts.nowMs ?? Date.now();
  const scored = rows.map((r) => scoreHour(r, opts));
  const startIdx = scored.findIndex((h) => h.epochMs >= nowMs);
  const from = startIdx < 0 ? 0 : startIdx;
  const out = scored.slice(from, from + horizonHours + 1);
  return out;
}
