/**
 * smoke.mjs — run the full pipeline against captured fixtures with Node.
 * Usage: node scripts/smoke.mjs [location] [activity] [durationMin] [sensitivity] [horizonHours] [language]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHttpClient, TTLCache, RateLimiter, CircuitBreaker } from "../src/core/http.js";
import { createFixtureTransport } from "../src/core/fixtures.js";
import { createOrchestrator } from "../src/agents/orchestrator.js";
import { createMemory } from "../src/agents/memory.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(fs.readFileSync(path.join(here, "../src/data/fixtures.json"), "utf8"));

const [location = "Seoul", activity = "run", duration = "60", sensitivity = "general", horizon = "24", language = "en"] = process.argv.slice(2);

const http = createHttpClient({
  transport: createFixtureTransport(fixtures),
  cache: new TTLCache({ ttlMs: 600000 }),
  limiter: new RateLimiter(),
  breaker: new CircuitBreaker()
});

const orchestrator = createOrchestrator({
  http,
  llm: { provider: "template" },
  memory: createMemory(null)
});

const run = await orchestrator.run(
  { location, activity, durationMin: Number(duration), sensitivity, horizonHours: Number(horizon), language },
  { onEvent: (ev) => { if (ev.type === "span-end") console.log(`  ${ev.span.status === "ok" ? "✓" : "✗"} ${ev.span.name.padEnd(12)} ${String(ev.span.durationMs).padStart(4)}ms  ${ev.span.notes.join(" · ")}`); } }
);

console.log("\nstate:", run.state, "· total", run.totalMs, "ms");
if (run.error) { console.error(run.error); process.exit(1); }
console.log("facts.best:", JSON.stringify(run.facts.best));
console.log("windows:", run.facts.windows.map((w) => `${w.day} ${w.start}-${w.end} ${w.score} ${w.grade}`).join(" | "));
console.log("metrics:", JSON.stringify(run.facts.metrics));
console.log("confidence:", run.critique.confidence, "· warnings:", run.critique.warnings);
console.log("\nNARRATIVE [", run.verification.provider, "]:");
console.log("  summary:", run.verification.narrative.summary);
for (const t of run.verification.narrative.tips) console.log("  tip:", t);
console.log("  caution:", run.verification.narrative.caution);
console.log("  verifier: ok=", run.verification.ok, "claims=", run.verification.verification.claims.length, "violations=", run.verification.verification.violations.length);
console.log("  spans:", run.spans.map((s) => `${s.name}:${s.status}`).join(" "));
