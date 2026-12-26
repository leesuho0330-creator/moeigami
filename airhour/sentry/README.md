# Sentry Agent Tracing (Sentry Agent Tracing Challenge, Dec 2026)

`instrument.mjs` + `run-airhour.mjs` run the real AirHour multi-agent pipeline in Node
and send agent traces to Sentry: an `invoke_agent AirHour` root span, one
`execute_tool <agent>` span per agent in the DAG, and a `gen_ai.chat` span for the
Narrative agent's model call (prompt, reply, token usage, latency, retries).

```bash
npm install @sentry/node        # SDK 11.x
export SENTRY_DSN="https://<key>@<org>.ingest.us.sentry.io/<project>"
node --import ./sentry/instrument.mjs ./sentry/run-airhour.mjs \
  --conv conv_demo1 \
  --scenario '{"location":"Seoul","activity":"walk","durationMin":60,"sensitivity":"general","horizonHours":24,"language":"en"}'

# optional: pass a slimmed FACTS payload to the Narrative model
#   --slim 1
```

The Narrative agent calls a keyless OpenAI-compatible endpoint
(`https://text.pollinations.ai/openai`, open-weight Nemotron Lightning 3.5 30B on
Fireworks). The free tier allows one reply every 45 s per network and answers HTTP 402
with a `Retry-After` header; the client in `run-airhour.mjs` waits that many seconds and
retries once, and records `airhour.llm.retry_count` / `airhour.llm.retry_after_s` plus a
`rate_limited_retry` span event on the `gen_ai.chat` span.
