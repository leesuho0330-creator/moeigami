import test from "node:test";
import assert from "node:assert/strict";
import { createLLM, LLMError, buildMessages, extractJson } from "../src/core/llm.js";

const facts = {
  city: "Seoul", activity: "Run", durationMin: 60, sensitivity: "General adult",
  best: { day: "Today", start: "17:00", end: "18:00", score: 28.1, grade: "Moderate", gradeKo: "보통" },
  windows: [{ start: "17:00", end: "18:00", score: 28.1 }, { start: "18:00", end: "19:00", score: 30 }],
  metrics: { pm2_5: 7.7, pm10: 8.7, ozone: 61, temp_c: -0.2, apparent_c: -5, precip_prob: 0, uv: 0.3 },
  score: 28.1, driverLabel: "Ozone", driverValue: 61, driverGrade: "Low"
};

test("buildMessages includes the fact sheet and the language instruction", () => {
  const ko = buildMessages(facts, "ko");
  assert.equal(ko.length, 2);
  assert.match(ko[0].content, /Korean/);
  assert.match(ko[1].content, /"city":"Seoul"/);
  assert.match(buildMessages(facts, "en")[0].content, /English/);
});

test("extractJson tolerates fences and surrounding prose, rejects non-JSON", () => {
  assert.deepEqual(extractJson('```json\n{"summary":"ok"}\n```'), { summary: "ok" });
  assert.deepEqual(extractJson('Here you go: {"a":1} thanks'), { a: 1 });
  assert.throws(() => extractJson("no json here"), (e) => e instanceof LLMError && e.code === "NO_JSON");
  assert.throws(() => extractJson("{broken"), (e) => e.code === "NO_JSON");
  assert.throws(() => extractJson("{bad json}"), (e) => e.code === "INVALID_JSON");
});

test("pollinations provider calls the GET endpoint and parses plain text", async () => {
  let calledUrl = null;
  const llm = createLLM({
    provider: "pollinations",
    fetchImpl: async (url) => {
      calledUrl = url;
      return { ok: true, status: 200, text: async () => '{"summary":"Good window at 17:00.","tips":["PM2.5 is 7.7 µg/m³."],"caution":"Model estimate."}' };
    }
  });
  const out = await llm.complete(buildMessages(facts, "en"));
  assert.ok(calledUrl.startsWith("https://text.pollinations.ai/"));
  assert.match(calledUrl, /model=openai-fast/);
  assert.match(out.text, /Good window/);
  assert.equal(out.model, "openai-fast");
});

test("pollinations provider maps 402 to RATE_LIMITED and 500 to HTTP_ERROR", async () => {
  const limited = createLLM({ provider: "pollinations", fetchImpl: async () => ({ ok: false, status: 402 }) });
  await assert.rejects(() => limited.complete(buildMessages(facts, "en")), (e) => e.code === "RATE_LIMITED");
  const broken = createLLM({ provider: "pollinations", fetchImpl: async () => ({ ok: false, status: 500 }) });
  await assert.rejects(() => broken.complete(buildMessages(facts, "en")), (e) => e.code === "HTTP_ERROR");
});

test("openai-compatible provider posts messages with a bearer key and no key when omitted", async () => {
  const calls = [];
  const llm = createLLM({
    provider: "openai", baseUrl: "https://example.test/v1/", model: "my-model", apiKey: "sk-test",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "{\"summary\":\"x\"}" } }], usage: { total_tokens: 9 }, model: "my-model" }) };
    }
  });
  const out = await llm.complete(buildMessages(facts, "en"));
  assert.equal(calls[0].url, "https://example.test/v1/chat/completions");
  assert.equal(calls[0].init.headers.Authorization, "Bearer sk-test");
  assert.equal(out.usage.total_tokens, 9);

  const noKey = createLLM({ provider: "openai", baseUrl: "https://example.test/v1", model: "m", fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "{}" } }] }) }; } });
  await noKey.complete(buildMessages(facts, "en"));
  assert.equal(calls[1].init.headers.Authorization, undefined);
});

test("template provider refuses to call a model", async () => {
  const llm = createLLM({ provider: "template" });
  await assert.rejects(() => llm.complete([]), (e) => e.code === "TEMPLATE_ONLY");
});
