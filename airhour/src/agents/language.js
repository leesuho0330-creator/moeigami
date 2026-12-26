/**
 * language.js — Narrative agent and Verifier (guardrail) agent.
 *
 * Narrative: asks the configured LLM for a short plan grounded in FACTS,
 *            with a deterministic template fallback that uses only FACT numbers.
 * Verifier:  schema-checks the narrative, blocks guarantee/medical language,
 *            and grounds every number that carries a unit against the facts
 *            computed by the Analyst agent. A failing narrative is replaced
 *            by the template, which is then re-verified.
 */

import { buildMessages, extractJson, LLMError } from "../core/llm.js";

const n = (v) => v != null && !Number.isNaN(v);

function num(v, digits = 1) {
  if (!n(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function dayText(day, language) {
  if (language === "ko") return day === "Today" ? "오늘" : day;
  return day;
}

/**
 * Deterministic template narrative. Every number it prints comes straight
 * from FACTS, so it always passes the Verifier's grounding check.
 */
export function templateNarrative(facts, language = "en") {
  const m = facts.metrics || {};
  const w = facts.windows || [];
  const alt = w[1];
  const best = facts.best;
  const score = num(facts.score, 1);

  if (language === "ko") {
    const driverPart = facts.degraded
      ? "대기질 자료를 받지 못해 날씨 쾌적도만으로 계산한 결과입니다."
      : `가장 큰 요인은 ${facts.driverLabel} ${num(facts.driverValue, 1)}µg/m³(${facts.driverGradeKo})입니다.`;
    const summary = `${facts.city}의 ${dayText(best.day, "ko")} ${best.start}~${best.end}가 가장 좋은 시간대입니다. ${facts.activity} ${facts.durationMin}분, ${facts.sensitivity} 기준 노출 위험 ${score}/100(${best.gradeKo}). ${driverPart}`;
    const tips = [];
    if (alt) tips.push(`다음으로 좋은 시간대는 ${dayText(alt.day, "ko")} ${alt.start}~${alt.end} (${alt.score}/100)입니다.`);
    const pr = facts.pair;
    if (pr && pr.available) {
      tips.push(`왕복(${pr.withinHours}시간 안에 귀가): ${dayText(pr.out.day, "ko")} ${pr.out.start}~${pr.out.end}에 나가서 ${dayText(pr.back.day, "ko")} ${pr.back.start}~${pr.back.end}에 돌아오는 조합이 가장 좋습니다(나가기 ${num(pr.out.score)}/100, 돌아오기 ${num(pr.back.score)}/100).`);
    } else if (pr && pr.available === false) {
      tips.push(`${pr.withinHours}시간 안에 다녀오는 왕복 조합을 찾지 못했습니다. 시간을 더 늘려 보세요.`);
    }
    if (n(m.precip_prob) && m.precip_prob >= 40) tips.push(`강수 확률이 ${num(m.precip_prob, 0)}%입니다. 우산을 챙기세요.`);
    else if (n(m.apparent_c) && m.apparent_c <= 2) tips.push(`체감 온도가 ${num(m.apparent_c, 1)}°C입니다. 따뜻하게 입으세요.`);
    else if (n(m.uv) && m.uv >= 5) tips.push(`자외선 지수가 ${num(m.uv, 1)}입니다. 자외선 차단에 신경 쓰세요.`);
    else if (n(m.temp_c)) tips.push(`기온은 ${num(m.temp_c, 1)}°C, 체감 ${num(m.apparent_c, 1)}°C이며 강수 확률은 ${num(m.precip_prob, 0)}%입니다.`);
    if (!facts.degraded && n(m.pm2_5)) {
      tips.push(`시작 시각 기준 PM2.5 ${num(m.pm2_5, 1)}µg/m³, PM10 ${num(m.pm10, 1)}µg/m³, 오존 ${num(m.ozone, 1)}µg/m³입니다.`);
    }
    const caution = "예보 모델 기반 추정치이며 의학적 조언이 아닙니다. 심장·폐 질환이 있다면 현지 주의보를 확인하세요.";
    return { summary, tips, caution };
  }

  const driverPart = facts.degraded
    ? "Air-quality data was unavailable, so this is a weather-comfort estimate only."
    : `Main driver: ${facts.driverLabel} at ${num(facts.driverValue, 1)} µg/m³ (${facts.driverGrade}).`;
  const summary = `Best window: ${best.day} ${best.start}–${best.end} in ${facts.city} — exposure risk ${score}/100 (${best.grade}) for ${facts.durationMin} min of ${facts.activity.toLowerCase()} as a ${facts.sensitivity.toLowerCase()} profile. ${driverPart}`;
  const tips = [];
  if (alt) tips.push(`Next best: ${alt.day} ${alt.start}–${alt.end} at ${alt.score}/100.`);
  const pr = facts.pair;
  if (pr && pr.available) {
    tips.push(`Go & return (home within ${pr.withinHours} h): leave ${pr.out.day} ${pr.out.start}–${pr.out.end}, head back ${pr.back.day} ${pr.back.start}–${pr.back.end} — out ${num(pr.out.score)}/100, return ${num(pr.back.score)}/100.`);
  } else if (pr && pr.available === false) {
    tips.push(`No go-&-return pair fits within ${pr.withinHours} h — try a longer window.`);
  }
  if (n(m.precip_prob) && m.precip_prob >= 40) tips.push(`Precipitation chance is ${num(m.precip_prob, 0)}% — take rain protection.`);
  else if (n(m.apparent_c) && m.apparent_c <= 2) tips.push(`It will feel like ${num(m.apparent_c, 1)}°C — dress in warm layers.`);
  else if (n(m.uv) && m.uv >= 5) tips.push(`UV index reaches ${num(m.uv, 1)} — use sun protection.`);
  else if (n(m.temp_c)) tips.push(`Temperature ${num(m.temp_c, 1)}°C (feels like ${num(m.apparent_c, 1)}°C), ${num(m.precip_prob, 0)}% precipitation chance.`);
  if (!facts.degraded && n(m.pm2_5)) {
    tips.push(`At the start hour: PM2.5 ${num(m.pm2_5, 1)} µg/m³ · PM10 ${num(m.pm10, 1)} µg/m³ · O₃ ${num(m.ozone, 1)} µg/m³.`);
  }
  const caution = "Model-based estimate from Open-Meteo forecast data — not medical advice. People with heart or lung conditions should follow local advisories.";
  return { summary, tips, caution };
}

const SHAPE = (narr) => {
  const errors = [];
  if (!narr || typeof narr !== "object") return ["narrative is not an object"];
  if (typeof narr.summary !== "string" || narr.summary.trim().length < 10 || narr.summary.length > 600) errors.push("summary must be 10-600 characters");
  if (!Array.isArray(narr.tips) || narr.tips.length < 1 || narr.tips.length > 5) errors.push("tips must be an array of 1-5 strings");
  else if (narr.tips.some((t) => typeof t !== "string" || !t.trim() || t.length > 240)) errors.push("each tip must be a non-empty string under 240 characters");
  if (typeof narr.caution !== "string" || !narr.caution.trim() || narr.caution.length > 300) errors.push("caution must be a non-empty string under 300 characters");
  return errors;
};

export function normalizeNarrative(raw) {
  return {
    summary: String(raw.summary || "").trim(),
    tips: (Array.isArray(raw.tips) ? raw.tips : []).filter((t) => typeof t === "string").map((t) => t.trim()).filter(Boolean),
    caution: String(raw.caution || "").trim()
  };
}

/**
 * Narrative agent: template or LLM, with fallback metadata.
 */
export async function narrativeAgent({ facts, language, llm }) {
  const tpl = templateNarrative(facts, language);
  if (!llm || llm.provider === "template") {
    return {
      result: { narrative: tpl, provider: "template", model: "deterministic-template", usage: null, latencyMs: 0, fallback: false, fallbackReason: null },
      notes: ["template provider (offline)"]
    };
  }
  try {
    const res = await llm.complete(buildMessages(facts, language), { timeoutMs: 20000 });
    const parsed = extractJson(res.text);
    const errors = SHAPE(parsed);
    if (errors.length) throw new LLMError(`Narrative failed schema check: ${errors[0]}`, "SCHEMA");
    return {
      result: { narrative: normalizeNarrative(parsed), provider: llm.provider, model: res.model, usage: res.usage, latencyMs: res.latencyMs, fallback: false, fallbackReason: null },
      notes: [`${res.model} · ${res.latencyMs} ms${res.usage?.total_tokens ? ` · ${res.usage.total_tokens} tokens` : ""}`]
    };
  } catch (e) {
    return {
      result: {
        narrative: tpl,
        provider: "template",
        model: "deterministic-template",
        usage: null,
        latencyMs: 0,
        fallback: true,
        fallbackReason: e instanceof LLMError ? `${e.code}: ${e.message}` : String(e.message || e)
      },
      notes: [`LLM unavailable (${e.code || "error"}) -> template fallback`]
    };
  }
}

/* ------------------------------------------------------------------ */
/* Verifier                                                            */
/* ------------------------------------------------------------------ */

const BANNED = [
  {
    id: "guarantee",
    re: /\b(guarantee[ds]?|100%\s*safe|completely\s+safe|totally\s+safe|zero\s+risk|no\s+risk\s+at\s+all|risk[-\s]?free)\b|100%\s*안전|무조건\s*안전|위험\s*없(음|습니다|다)|완전히\s*안전/i
  },
  {
    id: "medical",
    re: /\b(prescrib\w*|you should (take|stop|start) (your )?(medication|medicine|inhaler|dose)|increase (your )?(dose|medication)|diagnos\w+)\b|처방|복용량|복용하(세요|십시오)|진단(을|하)/i
  }
];

const CLAIM_RE = /(-?\d+(?:\.\d+)?)\s*(µg\/m³|㎍\/㎥|ug\/m3|µg\/m3|°C|℃|%|km\/h|km|UV(?:\s*index)?)/gi;
const SCORE_RE = /(-?\d+(?:\.\d+)?)\s*\/\s*100\b/g;

function unitFamily(rawUnit) {
  const u = rawUnit.toLowerCase();
  if (u.includes("g/m") || u.includes("g/㎥") || u.includes("㎍")) return "ugm3";
  if (u.includes("°c") || u.includes("℃")) return "c";
  if (u === "%") return "pct";
  if (u.includes("km/h")) return "kmh";
  if (u === "km") return "km";
  if (u.startsWith("uv")) return "uv";
  return null;
}

export function factFamilies(facts) {
  const m = facts.metrics || {};
  const pick = (...vals) => vals.filter(n);
  const pair = facts.pair && facts.pair.available ? [facts.pair.combined, facts.pair.out?.score, facts.pair.back?.score] : [];
  const scores = [facts.score, facts.core, facts.personal, ...(facts.windows || []).map((w) => w.score), ...pair];
  return {
    ugm3: pick(m.pm2_5, m.pm10, m.ozone, m.nitrogen_dioxide, m.sulphur_dioxide, m.carbon_monoxide, facts.core),
    c: pick(m.temp_c, m.apparent_c),
    pct: pick(m.precip_prob, m.humidity),
    kmh: pick(m.wind_kmh, m.gust_kmh),
    km: pick(m.visibility_km),
    uv: pick(m.uv),
    score: pick(...scores)
  };
}

function toleranceFor(family, value) {
  if (family === "pct") return 1;
  if (family === "c") return 0.6;
  if (family === "uv") return 0.5;
  if (family === "score") return 1;
  if (family === "kmh") return 1;
  if (family === "km") return Math.max(1, Math.abs(value) * 0.05);
  return Math.max(0.6, Math.abs(value) * 0.02);
}

/**
 * Verify a narrative against the facts. Pure function.
 * Returns { ok, schemaErrors, banned, claims, violations }.
 */
export function verifyNarrative(narrative, facts) {
  const result = { ok: true, schemaErrors: [], banned: [], claims: [], violations: [] };
  const shapeErrors = SHAPE(narrative);
  result.schemaErrors = shapeErrors;
  if (shapeErrors.length) result.ok = false;

  const text = [narrative?.summary, ...(narrative?.tips || []), narrative?.caution].filter(Boolean).join("\n");
  for (const b of BANNED) {
    const m = text.match(b.re);
    if (m) {
      result.banned.push({ id: b.id, match: m[0] });
      result.ok = false;
    }
  }

  const families = factFamilies(facts);
  const seen = new Set();

  let m;
  CLAIM_RE.lastIndex = 0;
  while ((m = CLAIM_RE.exec(text)) !== null) {
    const value = Number(m[1]);
    const family = unitFamily(m[2]);
    const claimText = m[0].trim();
    if (seen.has(claimText)) continue;
    seen.add(claimText);
    const pool = families[family] || [];
    const match = pool.find((v) => Math.abs(v - value) <= toleranceFor(family, value));
    const claim = { text: claimText, value, unit: m[2], family, matched: match != null, matchedTo: match ?? null };
    result.claims.push(claim);
    if (match == null) {
      result.violations.push({ claim: claimText, reason: `No ${family} fact within tolerance of ${value}` });
      result.ok = false;
    }
  }

  SCORE_RE.lastIndex = 0;
  while ((m = SCORE_RE.exec(text)) !== null) {
    const value = Number(m[1]);
    const claimText = m[0].trim();
    if (seen.has(claimText)) continue;
    seen.add(claimText);
    const pool = families.score;
    const match = pool.find((v) => Math.abs(v - value) <= toleranceFor("score", value));
    const claim = { text: claimText, value, unit: "/100", family: "score", matched: match != null, matchedTo: match ?? null };
    result.claims.push(claim);
    if (match == null) {
      result.violations.push({ claim: claimText, reason: `No score fact within tolerance of ${value}` });
      result.ok = false;
    }
  }

  return result;
}

/**
 * Verifier agent: verify; if the LLM narrative fails, replace with the template
 * and verify the template too (it must always pass).
 */
export function verifierAgent({ narrativeResult, facts, language }) {
  const first = verifyNarrative(narrativeResult.narrative, facts);
  if (first.ok) {
    return {
      result: {
        ok: true,
        usedFallback: narrativeResult.fallback,
        fallbackReason: narrativeResult.fallbackReason,
        narrative: narrativeResult.narrative,
        provider: narrativeResult.provider,
        model: narrativeResult.model,
        verification: first
      },
      notes: [`${first.claims.length} numeric claim(s) grounded · ${first.banned.length} banned phrase(s)`]
    };
  }
  const tpl = templateNarrative(facts, language);
  const second = verifyNarrative(tpl, facts);
  return {
    result: {
      ok: second.ok,
      usedFallback: true,
      fallbackReason: `verification failed (${first.violations.length} violation(s), ${first.banned.length} banned) -> template`,
      narrative: tpl,
      provider: "template",
      model: "deterministic-template",
      verification: second,
      firstAttempt: first
    },
    notes: [`first draft rejected: ${first.violations.length} violation(s) · replaced with verified template`]
  };
}
