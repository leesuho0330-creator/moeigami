/**
 * instrument.mjs — Sentry Agent Tracing bootstrap for AirHour.
 *
 * Loaded with `node --import ./instrument.mjs run-airhour.mjs` so that
 * Sentry initialises before any other module is imported.
 */
import * as Sentry from "@sentry/node";

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENV || "challenge",
    tracesSampleRate: 1.0,
    debug: process.env.SENTRY_DEBUG === "1",
    sendDefaultPii: false,
    // Keep GenAI inputs/outputs on the spans (challenge judges need to see
    // the prompt and the model reply next to the latency and token numbers).
    dataCollection: {
      genAI: { inputs: true, outputs: true },
    },
  });
}
