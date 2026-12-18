/**
 * memory.js — the Memory agent's storage layer.
 *
 * Keeps a small, local-only record in localStorage:
 *   - the last request profile (city, activity, sensitivity, duration)
 *   - the last 20 plans (timestamp, city, score, grade, window)
 *
 * Nothing is uploaded. When storage is unavailable (private mode, tests),
 * everything degrades to an in-memory object.
 */

export const STORAGE_KEY = "airhour.v1";

function safeParse(raw) {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : null;
  } catch (_) {
    return null;
  }
}

export function createMemory(storage = null) {
  let fallback = null;

  function read() {
    if (!storage) return fallback || { version: 1, profile: null, history: [] };
    try {
      const parsed = safeParse(storage.getItem(STORAGE_KEY));
      if (parsed && Array.isArray(parsed.history)) return parsed;
    } catch (_) { /* fall through */ }
    return { version: 1, profile: null, history: [] };
  }

  function write(state) {
    if (!storage) { fallback = state; return; }
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {
      fallback = state;
    }
  }

  function load() {
    return read();
  }

  function savePlan({ request, geo, analysis, final }) {
    const state = read();
    const best = analysis.windows[0];
    const entry = {
      at: Date.now(),
      city: geo.name,
      region: [geo.admin1, geo.country].filter(Boolean).join(", "),
      activity: request.activity,
      durationMin: request.durationMin,
      sensitivity: request.sensitivity,
      score: best.score,
      grade: best.grade.label,
      gradeKo: best.grade.ko,
      startLocal: best.startLocal,
      endLocal: best.endLocal,
      provider: final.provider
    };
    state.version = 1;
    state.profile = {
      location: geo.name,
      lat: geo.lat,
      lon: geo.lon,
      activity: request.activity,
      sensitivity: request.sensitivity,
      durationMin: request.durationMin,
      horizonHours: request.horizonHours,
      language: request.language,
      daylightOnly: request.daylightOnly
    };
    state.history = [entry, ...(state.history || [])].slice(0, 20);
    write(state);
    return { saved: true, historyCount: state.history.length, profile: state.profile };
  }

  function clear() {
    if (!storage) { fallback = null; return; }
    try { storage.removeItem(STORAGE_KEY); } catch (_) { /* ignore */ }
  }

  return { load, savePlan, clear, STORAGE_KEY };
}
