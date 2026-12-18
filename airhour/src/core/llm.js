/**
 * llm.js — provider abstraction for the Narrative agent.
 *
 * Three providers:
 *   template      offline, deterministic, zero cost (the default and fallback)
 *   pollinations  keyless demo LLM (rate-limited to ~1 request / 45 s per network)
 *   openai        any OpenAI-compatible chat-completions endpoint: the user
 *                 supplies base URL, model and (optionally) a key in Settings.
 *                 The key is stored only in this browser's localStorage.
 *
 * Nothing here is required for AirHour to work: if an LLM call fails, times
 * out, is rate-limited, or returns invalid JSON, the Narrative agent falls
 * back to the template provider and records why in the trace.
 */

export class LLMError extends Error {
  constructor(message, code, info = {}) {
    super(message);
    this.name = "LLMError";
    this.code = code;
    this.info = info;
  }
}

export const PROVIDERS = Object.freeze({
  template: { id: "template", label: "Template (offline, deterministic)" },
  pollinations: { id: "pollinations", label: "Keyless demo LLM (rate-limited)" },
  openai: { id: "openai", label: "OpenAI-compatible endpoint (bring your own key)" }
});

export const SYSTEM_PROMPT = [
  "You are the Narrative Agent inside AirHour, an air-quality exposure planner.",
  "You receive a FACTS JSON object computed by other agents. Write the plan in the requested language.",
  "Rules:",
  "1. Use ONLY numbers that appear in FACTS. Never invent, round to a new value, or calculate new numbers.",
  "2. Do not give medical advice, diagnoses, or medication instructions.",
  "3. Never promise safety or guarantees. This is a model-based estimate.",
  "4. Return ONLY valid JSON with exactly these keys:",
  '   {"summary": string (<= 45 words), "tips": [2-3 short strings], "caution": string (<= 25 words)}',
  "5. No markdown, no code fences, no extra text."
].join("\n");

export function buildMessages(facts, language) {
  const langInstruction = language === "ko"
    ? "Write in Korean. Use polite informal style (존댓말)."
    : "Write in English.";
  return [
    { role: "system", content: `${SYSTEM_PROMPT}\n${langInstruction}` },
    {
      role: "user",
      content: [
        "FACTS:",
        JSON.stringify(facts, null, 0),
        "",
        `Activity: ${facts.activity} for ${facts.durationMin} minutes. Profile: ${facts.sensitivity}.`
      ].join("\n")
    }
  ];
}

/** Extract a JSON object from a model reply (tolerates code fences / prose). */
export function extractJson(text) {
  if (typeof text !== "string") throw new LLMError("Empty model reply", "EMPTY_REPLY");
  let t = text.trim();
  t = t.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const first = t.indexOf("{");
  const last = t.lastIndexOf("}");
  if (first < 0 || last <= first) throw new LLMError("No JSON object in reply", "NO_JSON");
  try {
    return JSON.parse(t.slice(first, last + 1));
  } catch (e) {
    throw new LLMError(`Model reply is not valid JSON: ${e.message}`, "INVALID_JSON");
  }
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * createLLM — returns { provider, complete(messages, opts) }.
 * complete resolves to { text, model, usage, latencyMs }.
 */
export function createLLM(config = {}) {
  const {
    provider = "template",
    baseUrl = "",
    model = "",
    apiKey = "",
    fetchImpl = (...a) => globalThis.fetch(...a),
    timeoutMs = 20000,
    now = () => Date.now(),
    sleep = defaultSleep
  } = config;

  async function complete(messages, opts = {}) {
    if (provider === "template") throw new LLMError("Template provider does not call a model", "TEMPLATE_ONLY");
    const started = now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? timeoutMs);
    try {
      let url;
      let body;
      const headers = { "Content-Type": "application/json" };
      if (provider === "pollinations") {
        url = "https://text.pollinations.ai/openai";
        body = { model: model || "openai-fast", messages, temperature: 0.2 };
      } else if (provider === "openai") {
        if (!baseUrl) throw new LLMError("No base URL configured for the OpenAI-compatible provider", "NO_BASE_URL");
        url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
        body = { model: model || "gpt-4o-mini", messages, temperature: 0.2 };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      } else {
        throw new LLMError(`Unknown provider: ${provider}`, "UNKNOWN_PROVIDER");
      }
      const res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
      if (!res.ok) {
        const retryAfter = res.headers?.get?.("retry-after");
        const err = new LLMError(`LLM HTTP ${res.status}`, res.status === 429 || res.status === 402 ? "RATE_LIMITED" : "HTTP_ERROR", { status: res.status, retryAfter });
        throw err;
      }
      const json = await res.json();
      const text = json?.choices?.[0]?.message?.content;
      if (!text) throw new LLMError("Model returned no content", "EMPTY_REPLY");
      return { text, model: json.model || body.model, usage: json.usage || null, latencyMs: now() - started };
    } catch (e) {
      if (e instanceof LLMError) throw e;
      throw new LLMError(e.name === "AbortError" ? "LLM request timed out" : `LLM request failed: ${e.message}`, e.name === "AbortError" ? "TIMEOUT" : "NETWORK", {});
    } finally {
      clearTimeout(timer);
    }
  }

  return { provider, complete };
}

export { defaultSleep };
