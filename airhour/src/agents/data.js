/**
 * data.js — the three data agents: Geocoder, Forecast, AirQuality.
 *
 * Each agent owns one external tool (an Open-Meteo endpoint), normalizes the
 * response into AirHour's internal shape, and throws typed errors the
 * orchestrator can classify as retryable / fatal / degradable.
 */

import { localToEpoch } from "../core/scoring.js";

export const ENDPOINTS = Object.freeze({
  geocode: (q) =>
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=en&format=json`,
  forecast: (lat, lon) =>
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    "&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation," +
    "wind_speed_10m,wind_gusts_10m,relative_humidity_2m,cloud_cover,uv_index,visibility,weather_code" +
    "&daily=sunrise,sunset&current=temperature_2m,apparent_temperature,precipitation,weather_code" +
    "&timezone=auto&forecast_days=3",
  airQuality: (lat, lon) =>
    `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
    "&hourly=pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone,uv_index,us_aqi,european_aqi" +
    "&timezone=auto&forecast_days=3"
});

export class AgentError extends Error {
  constructor(message, code, info = {}) {
    super(message);
    this.name = "AgentError";
    this.code = code;
    this.detail = info.detail ?? null;
  }
}

const COORDS = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

/** Geocoder agent: place name (or "lat,lon") -> { name, lat, lon, ... } */
export async function geocodeAgent(request, { http }) {
  const q = String(request.location || "").trim();
  const m = q.match(COORDS);
  if (m) {
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      throw new AgentError("Coordinates out of range", "BAD_COORDINATES");
    }
    return {
      result: { name: `${lat.toFixed(3)}, ${lon.toFixed(3)}`, lat, lon, country: "", admin1: "", timezone: null, source: "coordinates", alternatives: [] },
      notes: ["Parsed lat,lon directly"],
      fetchedAt: null
    };
  }

  const { data, cacheHit, attempts, fetchedAt } = await http.getJson(ENDPOINTS.geocode(q));
  const results = Array.isArray(data.results) ? data.results : [];
  if (!results.length) {
    throw new AgentError(`No place found for "${q}"`, "PLACE_NOT_FOUND");
  }
  const ql = q.toLowerCase();
  const exact = results.find((r) => String(r.name || "").toLowerCase() === ql);
  const pick = exact || results[0];
  const geo = {
    name: pick.name,
    admin1: pick.admin1 || "",
    country: pick.country || "",
    countryCode: pick.country_code || "",
    lat: pick.latitude,
    lon: pick.longitude,
    timezone: pick.timezone || null,
    population: pick.population ?? null,
    source: "geocoding",
    alternatives: results
      .filter((r) => r.id !== pick.id)
      .map((r) => ({ name: r.name, admin1: r.admin1 || "", country: r.country || "", lat: r.latitude, lon: r.longitude }))
  };
  return {
    result: geo,
    cacheHit,
    attempts,
    fetchedAt,
    notes: [geo.admin1 ? `${geo.name}, ${geo.admin1}, ${geo.country}` : `${geo.name}, ${geo.country}`]
  };
}

/** Forecast agent: hourly weather + daily sunrise/sunset. */
export async function forecastAgent(geo, { http }) {
  const { data, cacheHit, attempts, fetchedAt } = await http.getJson(ENDPOINTS.forecast(geo.lat, geo.lon));
  const h = data.hourly || {};
  if (!Array.isArray(h.time) || !h.time.length) {
    throw new AgentError("Forecast response has no hourly series", "BAD_FORECAST_RESPONSE");
  }
  const tzOffset = data.utc_offset_seconds ?? 0;
  const rows = h.time.map((time, i) => ({
    time,
    epochMs: localToEpoch(time, tzOffset),
    w: {
      temp: h.temperature_2m ? h.temperature_2m[i] : null,
      apparent: h.apparent_temperature ? h.apparent_temperature[i] : null,
      precipProb: h.precipitation_probability ? h.precipitation_probability[i] : null,
      precip: h.precipitation ? h.precipitation[i] : null,
      wind: h.wind_speed_10m ? h.wind_speed_10m[i] : null,
      gust: h.wind_gusts_10m ? h.wind_gusts_10m[i] : null,
      humidity: h.relative_humidity_2m ? h.relative_humidity_2m[i] : null,
      cloud: h.cloud_cover ? h.cloud_cover[i] : null,
      uv: h.uv_index ? h.uv_index[i] : null,
      visibility: h.visibility ? h.visibility[i] : null,
      code: h.weather_code ? h.weather_code[i] : null
    }
  }));
  return {
    result: {
      rows,
      timezone: data.timezone || null,
      timezoneAbbreviation: data.timezone_abbreviation || "",
      tzOffset,
      daily: data.daily || null,
      current: data.current || null,
      grid: { lat: data.latitude, lon: data.longitude, elevation: data.elevation ?? null },
      hours: rows.length
    },
    cacheHit,
    attempts,
    fetchedAt,
    notes: [`${rows.length} hourly rows · ${data.timezone || "timezone ?"}`]
  };
}

/** Air quality agent: hourly pollutants, US/European AQI. */
export async function airQualityAgent(geo, { http }) {
  const { data, cacheHit, attempts, fetchedAt } = await http.getJson(ENDPOINTS.airQuality(geo.lat, geo.lon));
  const h = data.hourly || {};
  if (!Array.isArray(h.time) || !h.time.length) {
    throw new AgentError("Air quality response has no hourly series", "BAD_AIR_RESPONSE");
  }
  const rows = h.time.map((time, i) => ({
    time,
    a: {
      pm2_5: h.pm2_5 ? h.pm2_5[i] : null,
      pm10: h.pm10 ? h.pm10[i] : null,
      ozone: h.ozone ? h.ozone[i] : null,
      nitrogen_dioxide: h.nitrogen_dioxide ? h.nitrogen_dioxide[i] : null,
      sulphur_dioxide: h.sulphur_dioxide ? h.sulphur_dioxide[i] : null,
      carbon_monoxide: h.carbon_monoxide ? h.carbon_monoxide[i] : null,
      us_aqi: h.us_aqi ? h.us_aqi[i] : null,
      european_aqi: h.european_aqi ? h.european_aqi[i] : null,
      uv: h.uv_index ? h.uv_index[i] : null
    }
  }));
  return {
    result: {
      rows,
      timezone: data.timezone || null,
      tzOffset: data.utc_offset_seconds ?? 0,
      grid: { lat: data.latitude, lon: data.longitude, elevation: data.elevation ?? null },
      hours: rows.length
    },
    cacheHit,
    attempts,
    fetchedAt,
    notes: [`${rows.length} hourly rows · pollutants PM2.5/PM10/O₃/NO₂/SO₂/CO`]
  };
}
