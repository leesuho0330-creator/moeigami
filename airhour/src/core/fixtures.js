/**
 * fixtures.js — offline demo transport.
 *
 * Replays live Open-Meteo responses captured on 2026-12-18T19:16Z for Seoul,
 * Busan and Tokyo, so the entire agent pipeline can run with no network.
 * The transport plugs into createHttpClient() exactly where fetch would.
 */

import { HttpError } from "./http.js";

const CITY_KEYS = ["seoul", "busan", "tokyo"];

function nearestCity(lat, lon) {
  // Approximate city centres; fixture data itself carries the exact grid cell.
  const centres = {
    seoul: [37.5665, 126.978],
    busan: [35.1796, 129.0756],
    tokyo: [35.6762, 139.6503]
  };
  let best = null;
  let bestD = Infinity;
  for (const [key, [clat, clon]] of Object.entries(centres)) {
    const d = Math.abs(clat - lat) + Math.abs(clon - lon);
    if (d < bestD) { bestD = d; best = key; }
  }
  return bestD <= 1.5 ? best : null;
}

export function createFixtureTransport(fixtures) {
  const cities = fixtures?.cities || {};
  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  return async function transport(url) {
    const u = new URL(url);
    const host = u.hostname;
    if (host.startsWith("geocoding-api.")) {
      const name = (u.searchParams.get("name") || "").trim().toLowerCase();
      const key = CITY_KEYS.find((c) => name === c || name.startsWith(c));
      if (!key || !cities[`geocode-${key}`]) {
        throw new HttpError(`Fixture mode has no geocoding data for "${name}" (try Seoul, Busan or Tokyo)`, { status: 404, host });
      }
      return clone(cities[`geocode-${key}`]);
    }
    if (host.startsWith("api.open-meteo.com")) {
      const key = nearestCity(Number(u.searchParams.get("latitude")), Number(u.searchParams.get("longitude")));
      if (!key || !cities[`forecast-${key}`]) throw new HttpError("No forecast fixture for these coordinates", { status: 404, host });
      return clone(cities[`forecast-${key}`]);
    }
    if (host.startsWith("air-quality-api.")) {
      const key = nearestCity(Number(u.searchParams.get("latitude")), Number(u.searchParams.get("longitude")));
      if (!key || !cities[`air-${key}`]) throw new HttpError("No air-quality fixture for these coordinates", { status: 404, host });
      return clone(cities[`air-${key}`]);
    }
    throw new HttpError(`No fixture for ${host}`, { status: 404, host });
  };
}
