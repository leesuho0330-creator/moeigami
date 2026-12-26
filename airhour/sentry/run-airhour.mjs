/**
 * run-airhour.mjs — runs the real AirHour multi-agent pipeline with Sentry
 * Agent Tracing (manual instrumentation, Node SDK 11.x).
 *
 *   node --import ./instrument.mjs run-airhour.mjs \
 *        --scenario '{"location":"Seoul","activity":"walk","durationMin":60,"sensitivity":"general","horizonHours":24,"language":"en"}' \
 *        [--conv conv_xxx] [--model openai-fast]
 *
 * What is traced (OpenTelemetry GenAI semantic conventions, per Sentry docs):
 *   invoke_agent AirHour                     gen_ai.invoke_agent
 *     ├── execute_tool geocode               gen_ai.execute_tool
 *     ├── execute_tool forecast
 *     ├── execute_tool airQuality
 *     ├── execute_tool analyst
 *     ├── execute_tool critic
 *     ├── execute_tool planner               (only when returnWithin > 0)
 *     ├── execute_tool narrative
 *     │     └── chat openai-fast             gen_ai.chat  (input/output tokens, latency)
 *     ├── execute_tool verifier
 *     └── execute_tool memory
 */
import * as Sentry from "@sentry/node";
import { createHttpClient, TTLCache, RateLimiter, CircuitBreaker } from "../src/core/http.js";
import { createOrchestrator } from "../src/agents/orchestrator.js";
import { buildMessages } from "../src/core/llm.js";

// Sentry's span status codes. @sentry/node does not re-export these helpers
// (they live in @sentry/core), so passing Sentry.SPAN_STATUS_OK is undefined
// and every healthy span ends up with status "error" in the Agents dashboard.
const SPAN_OK = 1; // SPAN_STATUS_OK
const SPAN_ERROR = 2; // SPAN_STATUS_ERROR

/* ------------------------------------------------------------------ */
/* args                                                                */
/* ------------------------------------------------------------------ */
function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const scenario = JSON.parse(
  arg("scenario", '{"location":"Seoul","activity":"walk","durationMin":60,"sensitivity":"general","horizonHours":24,"language":"en"}')
);
const convId = arg("conv", `conv_${Math.random().toString(36).slice(2, 10)}`);
const model = arg("model", "openai-fast");
const offline = arg("offline", "") === "1";

/* ------------------------------------------------------------------ */
/* LLM client — Pollinations OpenAI-compatible POST route (keyless,    */
/* open-weight model served on Fireworks). Returns real token usage.   */
/* ------------------------------------------------------------------ */
function createPollinationsLLM({ model, timeoutMs = 25000, maxRetries = 1 }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return {
    provider: "pollinations",
    async complete(messages, opts = {}) {
      const started = Date.now();
      const body = { model, messages, temperature: 0.2 };
      let retries = 0;
      let retryAfterS = 0;
      let lastRateLimit = null;
      for (;;) {
        const res = await fetch("https://text.pollinations.ai/openai", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(opts.timeoutMs ?? timeoutMs),
        });
        if (res.ok) {
          const json = await res.json();
          const text = json?.choices?.[0]?.message?.content;
          if (!text) throw new Error("Model returned no content");
          return {
            text,
            model: json.model || model,
            usage: json.usage || null,
            latencyMs: Date.now() - started,
            responseId: json.id || null,
            finishReason: json?.choices?.[0]?.finish_reason || null,
            retries,
            retryAfterS,
            rateLimit: lastRateLimit,
          };
        }
        // 402 FREE_LIMIT / 429: the server tells us how long to wait in Retry-After.
        const ra = Number(res.headers.get("retry-after") || 0);
        let detail = null;
        try { detail = await res.json(); } catch (_) { /* not json */ }
        if ((res.status === 402 || res.status === 429) && retries < maxRetries && ra > 0 && ra <= 90) {
          lastRateLimit = { status: res.status, code: detail?.error?.code || null, message: detail?.error?.message || null, retryAfterS: ra };
          retries += 1;
          retryAfterS = ra;
          await sleep(ra * 1000 + 750);
          continue;
        }
        const err = new Error(`LLM HTTP ${res.status}${detail?.error?.code ? ` ${detail.error.code}` : ""}`);
        err.status = res.status;
        err.retryAfterS = ra;
        err.rateLimit = detail?.error || null;
        throw err;
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* span bookkeeping for orchestrator step events                       */
/* ------------------------------------------------------------------ */
const stepSpans = new Map(); // step id -> { span, meta }
let stepSeq = 0;

function onEvent(ev) {
  if (ev.type === "span-start") {
    const s = ev.span;
    const toolName = s.name;
    const span = Sentry.startInactiveSpan({
      op: "gen_ai.execute_tool",
      name: `execute_tool ${toolName}`,
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": toolName,
        "gen_ai.tool.call.id": `${ev.runId}-${s.id}`,
        "gen_ai.agent.name": "AirHour",
        "gen_ai.pipeline.name": "airhour-plan",
        "airhour.tool.title": s.title || "",
        "airhour.tool.role": s.role || "",
        "airhour.step.seq": ++stepSeq,
      },
    });
    stepSpans.set(s.id, span);
  } else if (ev.type === "span-end") {
    const s = ev.span;
    const span = stepSpans.get(s.id);
    if (!span) return;
    const ok = s.status === "ok";
    span.setAttributes({
      "airhour.step.status": s.status,
      "airhour.step.duration_ms": s.durationMs,
      "airhour.step.attempts": s.attempts ?? 1,
      "airhour.step.cache_hit": Boolean(s.cacheHit),
      "airhour.step.degraded": Boolean(s.degraded),
      "airhour.step.notes": JSON.stringify(s.notes || []),
    });
    if (!ok) {
      span.setAttributes({
        "error.type": s.code || "AGENT_ERROR",
        "airhour.step.error": s.error || "",
      });
      span.setStatus({ code: SPAN_ERROR, message: s.error || s.code || "error" });
    } else {
      span.setStatus({ code: SPAN_OK });
    }
    span.end(s.startMs + Math.max(0, s.durationMs));
    stepSpans.delete(s.id);
  }
}

/* ------------------------------------------------------------------ */
/* run                                                                 */
/* ------------------------------------------------------------------ */
const http = createHttpClient({
  cache: new TTLCache({ ttlMs: 60000 }),
  limiter: new RateLimiter({ capacity: 10, refillPerSec: 1 }),
  breaker: new CircuitBreaker({ threshold: 50 }),
  timeoutMs: 9000,
  retries: 2,
});

const llm = createPollinationsLLM({ model });

// Wrap the LLM so every model call becomes a gen_ai.chat span with the
// prompt, the reply, token usage and latency as documented by Sentry.
const slimPrompt = arg("slim", "") === "1";

/** Drop duplicated / unused keys from the FACTS JSON the Narrative model sees. */
function slimFactsUserContent(content) {
  const i = content.indexOf("{");
  const j = content.lastIndexOf("}");
  if (i < 0 || j <= i) return content;
  let f;
  try { f = JSON.parse(content.slice(i, j + 1)); } catch (_) { return content; }
  delete f.region; delete f.activityId; delete f.driverKey; delete f.driverGradeKo;
  delete f.mode; delete f.core; delete f.personal; delete f.comfort;
  if (f.best) { delete f.best.startLocal; delete f.best.endLocal; delete f.best.date; delete f.best.gradeKo; delete f.best.score; }
  if (Array.isArray(f.windows)) for (const w of f.windows) { delete w.startLocal; delete w.endLocal; }
  if (f.metrics) { delete f.metrics.nitrogen_dioxide; delete f.metrics.sulphur_dioxide; delete f.metrics.carbon_monoxide; delete f.metrics.us_aqi; delete f.metrics.european_aqi; }
  return content.slice(0, i) + JSON.stringify(f) + content.slice(j + 1);
}

const tracedLlm = {
  provider: llm.provider,
  async complete(messages, opts = {}) {
    let effective = messages;
    if (slimPrompt) {
      effective = messages.map((m) => (m.role === "user" ? { ...m, content: slimFactsUserContent(m.content) } : m));
    }
    const system = effective.find((m) => m.role === "system")?.content || "";
    const userMessages = effective.filter((m) => m.role !== "system");
    return Sentry.startSpan(
      {
        op: "gen_ai.chat",
        name: `chat ${model}`,
        attributes: {
          "gen_ai.operation.name": "chat",
          "gen_ai.provider.name": "openai", // OpenAI-compatible wire protocol
          "gen_ai.request.model": model,
          "gen_ai.request.temperature": 0.2,
          "gen_ai.agent.name": "Narrative Agent",
          "gen_ai.pipeline.name": "airhour-plan",
          "gen_ai.system_instructions": system,
          "gen_ai.input.messages": JSON.stringify(
            userMessages.map((m) => ({ role: m.role, parts: [{ type: "text", content: m.content }] }))
          ),
          "airhour.prompt.slim": slimPrompt,
          "airhour.prompt.system_chars": system.length,
          "airhour.prompt.user_chars": userMessages.reduce((a, m) => a + (m.content?.length || 0), 0),
        },
      },
      async (span) => {
        try {
          const res = await llm.complete(effective, opts);
          span.setAttributes({
            "gen_ai.response.model": res.model,
            "gen_ai.response.id": res.responseId || "",
            "gen_ai.response.finish_reasons": JSON.stringify([res.finishReason || "stop"]),
            "gen_ai.output.messages": JSON.stringify([
              { role: "assistant", parts: [{ type: "text", content: res.text }] },
            ]),
            "gen_ai.usage.input_tokens": res.usage?.prompt_tokens ?? 0,
            "gen_ai.usage.output_tokens": res.usage?.completion_tokens ?? 0,
            "gen_ai.usage.cache_read.input_tokens": res.usage?.prompt_tokens_details?.cached_tokens ?? 0,
            "airhour.llm.latency_ms": res.latencyMs,
            "airhour.llm.requested_model": model,
            "airhour.llm.retry_count": res.retries || 0,
            "airhour.llm.retry_after_s": res.retryAfterS || 0,
            "airhour.llm.rate_limited": Boolean(res.retries),
          });
          if (res.retries) {
            span.addEvent("rate_limited_retry", {
              "http.response.status_code": res.rateLimit?.status ?? 402,
              "airhour.rate_limit.code": res.rateLimit?.code || "FREE_LIMIT",
              "airhour.retry_after_s": res.retryAfterS,
            });
          }
          span.setStatus({ code: SPAN_OK });
          return res;
        } catch (e) {
          span.setAttributes({
            "error.type": e.name === "TimeoutError" ? "TIMEOUT" : (e.status === 402 || e.status === 429 ? "RATE_LIMITED" : "LLM_ERROR"),
            "airhour.llm.error": String(e.message || e),
            "http.response.status_code": e.status ?? 0,
            "airhour.llm.retry_count": 0,
            "airhour.llm.rate_limit.code": e.rateLimit?.code || "",
          });
          span.setStatus({ code: SPAN_ERROR, message: String(e.message || e) });
          throw e;
        }
      }
    );
  },
};

const orchestrator = createOrchestrator({
  http,
  llm: tracedLlm,
  memory: null,
  emit: onEvent,
  ...(offline ? {} : {}),
});

Sentry.setConversationId(convId);
Sentry.setUser({ id: "suho" });

const run = await Sentry.startSpan(
  {
    op: "gen_ai.invoke_agent",
    name: "invoke_agent AirHour",
    attributes: {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": "AirHour",
      "gen_ai.pipeline.name": "airhour-plan",
      "airhour.location": scenario.location || "",
      "airhour.activity": scenario.activity || "",
    },
  },
  async (root) => {
    const r = await orchestrator.run(scenario);
    root.setAttributes({
      "airhour.run.id": r.id,
      "airhour.run.state": r.state,
      "airhour.run.total_ms": r.totalMs,
      "airhour.run.degraded": Boolean(r.analysis?.degraded),
      "airhour.narrative.provider": r.narrative?.provider || "",
      "airhour.narrative.fallback": Boolean(r.narrative?.fallback),
      "airhour.narrative.fallback_reason": r.narrative?.fallbackReason || "",
      "airhour.verification.ok": r.verification?.ok ?? null,
      "airhour.verification.used_fallback": Boolean(r.verification?.usedFallback),
      "airhour.verification.violations": (r.verification?.verification?.violations || []).length,
      "airhour.verification.claims": (r.verification?.verification?.claims || []).length,
      "airhour.verification.first_draft_ok": r.verification?.firstAttempt ? r.verification.firstAttempt.ok : true,
      "airhour.llm.input_tokens": r.narrative?.usage?.prompt_tokens ?? 0,
      "airhour.llm.output_tokens": r.narrative?.usage?.completion_tokens ?? 0,
      "airhour.http.requests": r.stats?.requests ?? 0,
      "airhour.http.retries": r.stats?.retries ?? 0,
      "airhour.http.failures": r.stats?.failures ?? 0,
    });
    const ctx = root.spanContext();
    console.log(JSON.stringify({
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      conversationId: convId,
      runId: r.id,
      state: r.state,
      totalMs: r.totalMs,
      narrative: {
        provider: r.narrative?.provider,
        model: r.narrative?.model,
        fallback: r.narrative?.fallback,
        fallbackReason: r.narrative?.fallbackReason,
        latencyMs: r.narrative?.latencyMs,
        usage: r.narrative?.usage,
        summary: r.narrative?.narrative?.summary,
        tips: r.narrative?.narrative?.tips,
        caution: r.narrative?.narrative?.caution,
      },
      verification: {
        ok: r.verification?.ok,
        usedFallback: r.verification?.usedFallback,
        fallbackReason: r.verification?.fallbackReason,
        claims: r.verification?.verification?.claims?.length,
        violations: r.verification?.verification?.violations,
        banned: r.verification?.verification?.banned,
        schemaErrors: r.verification?.verification?.schemaErrors,
        firstAttempt: r.verification?.firstAttempt ? {
          ok: r.verification.firstAttempt.ok,
          violations: r.verification.firstAttempt.violations,
          banned: r.verification.firstAttempt.banned,
          schemaErrors: r.verification.firstAttempt.schemaErrors,
        } : null,
        finalNarrative: r.verification?.narrative,
      },
      spans: r.spans.map((s) => ({ name: s.name, status: s.status, ms: s.durationMs, attempts: s.attempts, cacheHit: s.cacheHit, notes: s.notes })),
    }, null, 2));
    return r;
  }
);

await Sentry.flush(8000);
