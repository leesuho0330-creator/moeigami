import test from "node:test";
import assert from "node:assert/strict";
import {
  piecewise, subScore, koreanGrade, gradeFor, comfortPenalty, scoreHour,
  findWindows, localToEpoch, epochToLocal, hhmm, buildTimeline
} from "../src/core/scoring.js";

const hour = (iso, offsetHours, scores) => ({ time: iso, epochMs: localToEpoch(iso, offsetHours), score: scores, grade: gradeFor(scores) });

function row(time, epochMs, over = {}) {
  return {
    time,
    epochMs,
    w: { temp: 15, apparent: 15, precipProb: 0, precip: 0, wind: 5, gust: 10, humidity: 40, cloud: 0, uv: 0, visibility: 20000, code: 0, ...(over.w || {}) },
    a: over.a === null ? null : { pm2_5: 10, pm10: 15, ozone: 50, nitrogen_dioxide: 10, sulphur_dioxide: 5, carbon_monoxide: 200, us_aqi: 40, european_aqi: 20, ...(over.a || {}) }
  };
}

test("piecewise interpolates anchors and clamps outside them", () => {
  const a = [[0, 0], [10, 50], [20, 100]];
  assert.equal(piecewise(-5, a), 0);
  assert.equal(piecewise(0, a), 0);
  assert.equal(piecewise(5, a), 25);
  assert.equal(piecewise(10, a), 50);
  assert.equal(piecewise(25, a), 100);
  assert.equal(piecewise(null, a), null);
});

test("PM2.5 sub-index follows the Korean grade anchors", () => {
  assert.equal(subScore("pm2_5", 0), 0);
  assert.equal(subScore("pm2_5", 15), 20);
  assert.equal(subScore("pm2_5", 35), 45);
  assert.equal(subScore("pm2_5", 75), 75);
  assert.equal(subScore("pm2_5", 150), 100);
  assert.equal(subScore("pm2_5", 500), 100);
});

test("koreanGrade boundaries for PM2.5 and PM10", () => {
  assert.equal(koreanGrade("pm2_5", 15).id, "good");
  assert.equal(koreanGrade("pm2_5", 15.1).id, "moderate");
  assert.equal(koreanGrade("pm2_5", 35).id, "moderate");
  assert.equal(koreanGrade("pm2_5", 35.1).id, "unhealthy");
  assert.equal(koreanGrade("pm2_5", 75).id, "unhealthy");
  assert.equal(koreanGrade("pm2_5", 75.1).id, "very-unhealthy");
  assert.equal(koreanGrade("pm10", 30).id, "good");
  assert.equal(koreanGrade("pm10", 80).id, "moderate");
  assert.equal(koreanGrade("pm10", 150).id, "unhealthy");
  assert.equal(koreanGrade("pm10", 151).id, "very-unhealthy");
  assert.equal(koreanGrade("pm2_5", null).id, "unknown");
});

test("gradeFor cutoffs", () => {
  assert.equal(gradeFor(0).id, "low");
  assert.equal(gradeFor(24.99).id, "low");
  assert.equal(gradeFor(25).id, "moderate");
  assert.equal(gradeFor(49.99).id, "moderate");
  assert.equal(gradeFor(50).id, "high");
  assert.equal(gradeFor(74.99).id, "high");
  assert.equal(gradeFor(75).id, "very-high");
  assert.equal(gradeFor(100).id, "very-high");
});

test("comfort penalty adds weather stressors and caps at 30", () => {
  assert.equal(comfortPenalty({ apparent: 15, precipProb: 0, gust: 10, uv: 2, visibility: 20000 }).total, 0);
  assert.equal(comfortPenalty({ apparent: 8 }).total, 0);
  assert.equal(comfortPenalty({ apparent: -2, precipProb: 0, gust: 0, uv: 0 }).total, 12); // (8-(-2))*1.2 = 12
  assert.equal(comfortPenalty({ apparent: 28 }).total, 6); // (28-24)*1.5
  assert.equal(comfortPenalty({ precipProb: 100 }).total, 15);
  assert.equal(comfortPenalty({ precipProb: 60 }).total, 7.5);
  assert.equal(comfortPenalty({ gust: 75 }).total, 10);
  assert.equal(comfortPenalty({ uv: 10 }).total, 6);
  assert.equal(comfortPenalty({ visibility: 1000 }).total, 4);
  const all = comfortPenalty({ apparent: -10, precipProb: 100, gust: 120, uv: 12, visibility: 500 });
  assert.equal(all.total, 30);
  assert.ok(all.breakdown.precip > 0 && all.breakdown.cold > 0);
});

test("scoreHour applies sensitivity and ventilation multipliers", () => {
  const r = row("2026-12-19T17:00", 1000, { a: { pm2_5: 35, pm10: 20, ozone: 40, nitrogen_dioxide: 10 } });
  const general = scoreHour(r, { sensitivity: "general", activity: "walk" });
  assert.equal(general.core, 45);
  assert.equal(general.score, 45);
  assert.equal(general.driver, "pm2_5");

  const respiratory = scoreHour(r, { sensitivity: "respiratory", activity: "walk" });
  assert.equal(respiratory.personal, 65.3); // 45 * 1.45 = 65.25 -> 65.3
  assert.equal(respiratory.grade.id, "high");

  const run = scoreHour(r, { sensitivity: "general", activity: "run" });
  assert.equal(run.personal, 69.8); // 45 * 1.55 = 69.75
  assert.equal(run.grade.id, "high");
});

test("scoreHour marks weather-only mode when air data is missing", () => {
  const r = row("2026-12-19T17:00", 1000, { a: null, w: { precipProb: 100 } });
  const s = scoreHour(r, {});
  assert.equal(s.mode, "weather-only");
  assert.equal(s.personal, null);
  assert.equal(s.score, 30); // comfort 15 * 2
  assert.equal(s.grade.id, "moderate");
});

test("localToEpoch and epochToLocal round-trip with a fixed offset", () => {
  const offset = 9 * 3600;
  const ep = localToEpoch("2026-12-19T05:00", offset);
  assert.equal(epochToLocal(ep, offset), "2026-12-19T05:00");
  assert.equal(hhmm("2026-12-19T05:00"), "05:00");
  // 05:00 KST is 20:00 UTC the previous day
  assert.equal(new Date(ep).toISOString(), "2026-12-18T20:00:00.000Z");
});

test("buildTimeline starts at the next future hour and respects the horizon", () => {
  const offset = 0;
  const now = Date.parse("2026-12-19T04:15:00Z");
  const rows = [];
  for (let i = 0; i < 72; i += 1) {
    const time = epochToLocal(now + i * 3600000, 0).slice(0, 13) + ":00";
    rows.push(row(time, localToEpoch(time, 0)));
  }
  const tl = buildTimeline(rows, { nowMs: now, horizonHours: 24, sensitivity: "general", activity: "walk" });
  assert.equal(tl[0].time, "2026-12-19T05:00");
  assert.equal(tl.length, 25); // 24 h + 1 endpoint
});

test("findWindows picks the lowest scores, non-overlapping, weighted by duration", () => {
  const base = Date.parse("2026-12-19T05:00:00Z");
  const timeline = [
    { time: "2026-12-19T05:00", epochMs: base + 0 * 3600000, score: 60 },
    { time: "2026-12-19T06:00", epochMs: base + 1 * 3600000, score: 20 },
    { time: "2026-12-19T07:00", epochMs: base + 2 * 3600000, score: 30 },
    { time: "2026-12-19T08:00", epochMs: base + 3 * 3600000, score: 10 },
    { time: "2026-12-19T09:00", epochMs: base + 4 * 3600000, score: 80 }
  ];
  const now = base - 60000;
  const w = findWindows(timeline, { durationMin: 60, nowMs: now, horizonHours: 24, utcOffsetSeconds: 0 });
  assert.equal(w.length, 3);
  assert.equal(w[0].startLocal, "2026-12-19T08:00");
  assert.equal(w[0].score, 10);
  assert.equal(w[1].startLocal, "2026-12-19T06:00");
  assert.equal(w[2].startLocal, "2026-12-19T07:00");
  assert.ok(w[0].endLocal.endsWith("09:00"));

  // 90-minute window starting 06:00 averages 06:00 (60 min) and 07:00 (30 min): (20*60 + 30*30)/90 = 23.3
  const w90 = findWindows(timeline, { durationMin: 90, nowMs: now, horizonHours: 24, utcOffsetSeconds: 0, limit: 1 });
  assert.equal(w90[0].startLocal, "2026-12-19T06:00");
  assert.equal(w90[0].score, 23.3);
});

test("findWindows honourdaylightOnly with daily sunrise/sunset", () => {
  const base = Date.parse("2026-12-19T05:00:00Z");
  const timeline = [5, 6, 7, 8, 9].map((h, i) => ({
    time: `2026-12-19T0${h}:00`, epochMs: base + i * 3600000, score: 10 + i
  }));
  const daily = { sunrise: ["2026-12-19T07:00"], sunset: ["2026-12-19T09:00"] };
  const w = findWindows(timeline, {
    durationMin: 60, nowMs: base - 60000, horizonHours: 24, daylightOnly: true, daily, utcOffsetSeconds: 0
  });
  assert.deepEqual(w.map((x) => x.startLocal), ["2026-12-19T07:00", "2026-12-19T08:00"]);
});

test("findWindows returns nothing when the horizon cannot fit the duration", () => {
  const base = Date.parse("2026-12-19T05:00:00Z");
  const timeline = [{ time: "2026-12-19T05:00", epochMs: base, score: 10 }];
  const w = findWindows(timeline, { durationMin: 120, nowMs: base - 1000, horizonHours: 1, utcOffsetSeconds: 0 });
  assert.equal(w.length, 0);
});
