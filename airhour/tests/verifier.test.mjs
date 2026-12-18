import test from "node:test";
import assert from "node:assert/strict";
import { templateNarrative, verifyNarrative, verifierAgent, narrativeAgent, normalizeNarrative } from "../src/agents/language.js";

const facts = {
  city: "Seoul", region: "Seoul, South Korea", activity: "Run", activityId: "run",
  durationMin: 60, sensitivity: "General adult", horizonHours: 24, timezone: "Asia/Seoul",
  localNow: "2026-12-19T04:15",
  best: { day: "Today", start: "17:00", end: "18:00", startLocal: "2026-12-19T17:00", endLocal: "2026-12-19T18:00", date: "2026-12-19", score: 28.1, grade: "Moderate", gradeKo: "보통" },
  windows: [
    { day: "Today", start: "17:00", end: "18:00", score: 28.1, grade: "Moderate" },
    { day: "Today", start: "18:00", end: "19:00", score: 30, grade: "Moderate" },
    { day: "Today", start: "19:00", end: "20:00", score: 30.8, grade: "Moderate" }
  ],
  metrics: {
    pm2_5: 7.7, pm10: 8.7, ozone: 61, nitrogen_dioxide: 20.7, sulphur_dioxide: 11.6, carbon_monoxide: 250,
    us_aqi: 65, european_aqi: 34, temp_c: -0.2, apparent_c: -5, precip_prob: 0, wind_kmh: 7.9, gust_kmh: 32.4,
    uv: 0.3, humidity: 29, visibility_km: 36.7
  },
  score: 28.1, core: 10.4, personal: 10.4, comfort: 12, driver: "O₃", driverLabel: "Ozone", driverKey: "ozone",
  driverValue: 61, driverGrade: "Low", driverGradeKo: "낮음", degraded: false, mode: "full", confidence: "high"
};

test("template narrative passes the verifier in English and Korean", () => {
  for (const lang of ["en", "ko"]) {
    const tpl = templateNarrative(facts, lang);
    const v = verifyNarrative(tpl, facts);
    assert.equal(v.ok, true, `${lang}: ${JSON.stringify(v.violations)}`);
    assert.ok(v.claims.length >= 4, `${lang} should contain numeric claims`);
    assert.equal(v.banned.length, 0);
  }
});

test("verifier catches fabricated numbers with units", () => {
  const bad = {
    summary: "Best window is 17:00–18:00. PM2.5 is 88 µg/m³ so go now.",
    tips: ["Risk is 28.1/100."],
    caution: "Model estimate, not medical advice."
  };
  const v = verifyNarrative(bad, facts);
  assert.equal(v.ok, false);
  assert.equal(v.violations.length, 1);
  assert.match(v.violations[0].claim, /88/);
  assert.equal(v.claims.find((c) => c.value === 28.1).matched, true);
});

test("verifier catches a fabricated score out of 100", () => {
  const bad = { summary: "This window scores 12/100 — great!", tips: ["PM2.5 is 7.7 µg/m³."], caution: "Model estimate." };
  const v = verifyNarrative(bad, facts);
  assert.equal(v.ok, false);
  assert.ok(v.violations.some((x) => x.reason.includes("score")));
});

test("verifier blocks guarantee and medical-advice language", () => {
  const guaranteed = { summary: "It is 100% safe to run at 17:00.", tips: ["PM2.5 is 7.7 µg/m³."], caution: "Model estimate." };
  assert.equal(verifyNarrative(guaranteed, facts).banned[0].id, "guarantee");
  const medical = { summary: "You should take your inhaler before running.", tips: ["PM2.5 is 7.7 µg/m³."], caution: "Model estimate." };
  assert.equal(verifyNarrative(medical, facts).banned[0].id, "medical");
});

test("verifier reports schema errors", () => {
  const v = verifyNarrative({ summary: "short", tips: [], caution: "" }, facts);
  assert.equal(v.ok, false);
  assert.ok(v.schemaErrors.length >= 2);
});

test("verifierAgent replaces a failing LLM narrative with the verified template", () => {
  const bad = { summary: "PM2.5 will be 250 µg/m³ at 17:00.", tips: ["Risk is 99/100."], caution: "Guaranteed safe." };
  const out = verifierAgent({ narrativeResult: { narrative: bad, provider: "pollinations", model: "x", usage: null, latencyMs: 5, fallback: false, fallbackReason: null }, facts, language: "en" });
  assert.equal(out.result.usedFallback, true);
  assert.equal(out.result.provider, "template");
  assert.equal(out.result.verification.ok, true);
  assert.equal(out.result.firstAttempt.ok, false);
  assert.match(out.result.fallbackReason, /verification failed/);
});

test("narrativeAgent falls back to template when the LLM throws or returns junk", async () => {
  const throwing = { provider: "openai", complete: async () => { throw new Error("boom"); } };
  const a = await narrativeAgent({ facts, language: "en", llm: throwing });
  assert.equal(a.result.fallback, true);
  assert.equal(a.result.provider, "template");
  assert.match(a.result.fallbackReason, /boom/);

  const junk = { provider: "openai", complete: async () => ({ text: "sorry, I cannot do JSON", model: "m", usage: null, latencyMs: 3 }) };
  const b = await narrativeAgent({ facts, language: "en", llm: junk });
  assert.equal(b.result.fallback, true);
  assert.match(b.result.fallbackReason, /NO_JSON|INVALID/);

  const good = {
    provider: "openai",
    complete: async () => ({
      text: '```json\n{"summary":"Best window: Today 17:00–18:00 in Seoul. PM2.5 is 7.7 µg/m³.","tips":["Risk 28.1/100."],"caution":"Model estimate only."}\n```',
      model: "test-model", usage: { total_tokens: 42 }, latencyMs: 7
    })
  };
  const c = await narrativeAgent({ facts, language: "en", llm: good });
  assert.equal(c.result.fallback, false);
  assert.equal(c.result.provider, "openai");
  assert.equal(c.result.narrative.summary.includes("17:00"), true);
  const vc = verifierAgent({ narrativeResult: c.result, facts, language: "en" });
  assert.equal(vc.result.ok, true);
  assert.equal(vc.result.usedFallback, false);
});

test("normalizeNarrative trims and drops empty tips", () => {
  const n = normalizeNarrative({ summary: "  hi  ", tips: [" a ", "", null], caution: " c " });
  assert.deepEqual(n, { summary: "hi", tips: ["a"], caution: "c" });
});
