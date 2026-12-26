import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import readline from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(here, "../mcp/airhour-mcp.mjs");

function startServer() {
  const child = spawn(process.execPath, [serverPath], {
    // Pin the clock to the fixture snapshot day (2026-12-19 01:00 KST).
    env: { ...process.env, AIRHOUR_OFFLINE: "1", AIRHOUR_NOW: "2026-12-18T16:00:00Z" },
    stdio: ["pipe", "pipe", "inherit"]
  });
  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 0;
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch (_) { return; }
    if (msg.id != null && pending.has(msg.id)) {
      const { resolve, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${method}`)); }, 15000);
    pending.set(id, { resolve, timer });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  const notify = (method) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  return { child, request, notify, rl };
}

test("MCP server: initialize, list tools, and call tools over stdio", async () => {
  const { child, request, notify, rl } = startServer();
  try {

  const init = await request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.result.serverInfo.name, "airhour-mcp");
  assert.equal(init.result.protocolVersion, "2024-11-05");
  notify("notifications/initialized");

  const list = await request("tools/list", {});
  const names = list.result.tools.map((x) => x.name).sort();
  assert.deepEqual(names, ["air_quality_now", "geocode_place", "plan_outdoor_window", "score_conditions"]);
  const planTool = list.result.tools.find((x) => x.name === "plan_outdoor_window");
  assert.deepEqual(planTool.inputSchema.required, ["location"]);
  assert.ok(planTool.inputSchema.properties.returnWithin, "Go & Return option is exposed to MCP clients");

  // Pure tool: PM2.5 = 35 -> sub-index 45 for a general adult walking
  const scored = await request("tools/call", { name: "score_conditions", arguments: { pm2_5: 35, pm10: 20, ozone: 40, temperature_c: 15, apparent_c: 15 } });
  const scoredBody = JSON.parse(scored.result.content[0].text);
  assert.equal(scoredBody.score, 45);
  assert.equal(scoredBody.grade.id, "moderate");
  assert.equal(scoredBody.driver, "pm2_5");

  // Full pipeline against fixtures
  const plan = await request("tools/call", { name: "plan_outdoor_window", arguments: { location: "Seoul", activity: "run", durationMin: 60 } });
  const planBody = JSON.parse(plan.result.content[0].text);
  assert.equal(planBody.state, "completed");
  assert.equal(planBody.city, "Seoul");
  assert.ok(planBody.facts.windows.length === 3);
  assert.equal(planBody.verification.ok, true);
  assert.ok(planBody.trace.length === 9);

  const geo = await request("tools/call", { name: "geocode_place", arguments: { location: "Busan" } });
  const geoBody = JSON.parse(geo.result.content[0].text);
  assert.equal(geoBody.name, "Busan");

  const bad = await request("tools/call", { name: "nope", arguments: {} });
  assert.equal(bad.result.isError, true);

  const unknown = await request("does/not/exist", {});
  assert.equal(unknown.error.code, -32601);
  } finally {
    try { child.stdin.end(); } catch (_) { /* ignore */ }
    rl.close();
    child.kill();
  }
});
