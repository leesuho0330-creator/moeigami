# AirHour — Disclosures & credits

## Third-party services and data

| Service | Use | License / terms |
| --- | --- | --- |
| [Open-Meteo Forecast API](https://open-meteo.com/en/docs) | hourly weather, sunrise/sunset, current conditions | Open-Meteo data under CC BY 4.0; free for non-commercial |
| [Open-Meteo Air Quality API](https://open-meteo.com/en/docs/air-quality-api) | hourly PM2.5, PM10, O₃, NO₂, SO₂, CO, UV, US/EU AQI | CC BY 4.0 |
| [Open-Meteo Geocoding API](https://open-meteo.com/en/docs/geocoding-api) | place → coordinates | CC BY 4.0 |
| Pollinations text API (optional, keyless demo provider) | narrative phrasing only | optional; falls back to the deterministic template |
| OpenAI-compatible chat-completions endpoint (optional, user-supplied) | narrative phrasing only | optional; user provides their own key in Settings |

No other third-party libraries are loaded by the web app. The UI is plain HTML, CSS and ES modules
with no framework, no bundler, and no CDN scripts.

## References for thresholds

* WHO Global Air Quality Guidelines (2021): PM2.5 24-h 15 µg/m³, PM10 45 µg/m³, NO₂ 24-h 25 µg/m³, O₃ peak season 100 µg/m³, SO₂ 24-h 40 µg/m³, CO 24-h 4 mg/m³.
* Korean Ministry of Environment PM2.5 grade bands: 좋음 ≤ 15, 보통 ≤ 35, 나쁨 ≤ 75, 매우 나쁨 > 75 µg/m³; PM10: 좋음 ≤ 30, 보통 ≤ 80, 나쁨 ≤ 150, 매우 나쁨 > 150 µg/m³.

The piecewise anchor tables in `src/core/scoring.js` interpolate between these values; they are
our own design choices and not official indices.

## AI tools used to build this project

* **Claude Code-style coding agent (Pickle)** — architecture drafting, implementation, tests, documentation, and the demo video narration/assembly were produced with AI assistance.
* **Media generation** — the demo video narration was synthesized with an AI text-to-speech voice; the screenshots are real captures of the running app.
* No pre-existing code, templates, or third-party repositories were copied. The implementation was written for this hackathon during the submission window (Dec 2026).

## Fixtures

`src/data/fixtures.json` holds live Open-Meteo responses for Seoul, Busan and Tokyo captured at
2026-12-18T19:16Z. They exist so the app can demo and be tested offline. When the "Offline demo
fixtures" toggle is off, the app calls the live APIs.

## Disclaimer

AirHour is an educational planning aid. It estimates personal exposure from public forecast data
and does not diagnose, treat, or prevent any condition. Users with heart or lung conditions should
follow local advisories and their clinician's guidance.
