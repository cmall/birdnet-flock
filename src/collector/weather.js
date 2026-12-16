/**
 * Current weather and sun times for each house, so the family site can paint its
 * sky to match: cloud, rain, snow, the temperature, and where the sun is.
 *
 * Source: Open-Meteo (https://open-meteo.com) — no key, free for non-commercial
 * use, data under CC BY 4.0 (the site credits it in its footer). One request per
 * station per run. A station needs "latitude" and "longitude" in the station list;
 * they are rounded to two decimals before they leave the server and are never
 * written to the public feeds.
 *
 * The last good reading is cached in the data dir and reused for up to three
 * hours, so a failed request doesn't blank the sky.
 * @module collector/weather
 */

import {fetchJson} from './http.js';
import {readJson, writeJson} from '../util/json-file.js';

const STALE_MS = 3 * 3600 * 1000;

/**
 * @typedef {'clear' | 'partly-cloudy' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'thunder'} Condition
 *
 * @typedef {Object} Weather
 * @property {string} observedAt     ISO instant of the reading
 * @property {number} temperatureC   whole degrees
 * @property {Condition} condition   what the sky should look like
 * @property {string} summary        plain words, e.g. "Light rain"
 * @property {number} cloudCover     0–100
 * @property {number} windKph
 * @property {string[]} sunrise      ISO instants, today then tomorrow (station-local days)
 * @property {string[]} sunset
 * @property {string} credit
 */

/** @type {Record<number, [Condition, string]>} WMO weather interpretation codes */
const CODES = {
  0: ['clear', 'Clear'],
  1: ['clear', 'Mostly clear'],
  2: ['partly-cloudy', 'Partly cloudy'],
  3: ['cloudy', 'Cloudy'],
  45: ['fog', 'Foggy'],
  48: ['fog', 'Freezing fog'],
  51: ['drizzle', 'Light drizzle'],
  53: ['drizzle', 'Drizzle'],
  55: ['drizzle', 'Heavy drizzle'],
  56: ['drizzle', 'Freezing drizzle'],
  57: ['drizzle', 'Freezing drizzle'],
  61: ['rain', 'Light rain'],
  63: ['rain', 'Rain'],
  65: ['rain', 'Heavy rain'],
  66: ['rain', 'Freezing rain'],
  67: ['rain', 'Freezing rain'],
  71: ['snow', 'Light snow'],
  73: ['snow', 'Snow'],
  75: ['snow', 'Heavy snow'],
  77: ['snow', 'Snow'],
  80: ['rain', 'Light showers'],
  81: ['rain', 'Showers'],
  82: ['rain', 'Heavy showers'],
  85: ['snow', 'Snow showers'],
  86: ['snow', 'Heavy snow showers'],
  95: ['thunder', 'Thunderstorm'],
  96: ['thunder', 'Thunderstorm'],
  97: ['thunder', 'Thunderstorm'],
  99: ['thunder', 'Thunderstorm'],
};

/** @param {number} code @returns {{condition: Condition, summary: string}} */
export function describeWeatherCode(code) {
  const [condition, summary] = CODES[code] ?? ['cloudy', 'Cloudy'];
  return {condition, summary};
}

/** @param {any} json an Open-Meteo forecast response (timeformat=unixtime) @returns {Weather | null} */
export function mapWeather(json) {
  const c = json?.current;
  const d = json?.daily;
  if (!c || !Number.isFinite(c.temperature_2m) || !Number.isFinite(c.time)) return null;
  const iso = (/** @type {unknown} */ list) =>
    (Array.isArray(list) ? list : []).filter(Number.isFinite).map((s) => new Date(s * 1000).toISOString());
  const sunrise = iso(d?.sunrise);
  const sunset = iso(d?.sunset);
  if (sunrise.length === 0 || sunset.length === 0) return null;
  return {
    observedAt: new Date(c.time * 1000).toISOString(),
    temperatureC: Math.round(c.temperature_2m),
    ...describeWeatherCode(Number(c.weather_code)),
    cloudCover: Number.isFinite(c.cloud_cover) ? Math.round(c.cloud_cover) : 0,
    windKph: Number.isFinite(c.wind_speed_10m) ? Math.round(c.wind_speed_10m) : 0,
    sunrise,
    sunset,
    credit: 'Weather data by Open-Meteo.com',
  };
}

/**
 * @param {Object} cfg
 * @param {import('./config.js').Station[]} cfg.stations
 * @param {string} cfg.url        '' or 'off' disables
 * @param {string} cfg.cacheFile
 * @param {typeof fetch} cfg.fetchImpl
 * @param {string} cfg.userAgent
 * @param {number} [cfg.timeoutMs]
 * @param {Date} cfg.now
 * @param {import('../logger.js').Logger} [cfg.logger]
 * @returns {Promise<Record<string, Weather>>} by station id; a station with no usable reading is absent
 */
export async function loadWeather(cfg) {
  /** @type {Record<string, Weather>} */
  const out = {};
  if (!cfg.url || cfg.url === 'off') return out;
  const located = cfg.stations.filter((s) => s.latitude !== null && s.longitude !== null);
  if (located.length === 0) return out;
  /** @type {Record<string, Weather>} */
  const cache = await readJson(cfg.cacheFile, {});
  for (const station of located) {
    try {
      const q = new URLSearchParams({
        latitude: /** @type {number} */ (station.latitude).toFixed(2),
        longitude: /** @type {number} */ (station.longitude).toFixed(2),
        current: 'temperature_2m,weather_code,cloud_cover,wind_speed_10m',
        daily: 'sunrise,sunset',
        timeformat: 'unixtime',
        timezone: station.timezone,
        forecast_days: '2',
      });
      const res = await fetchJson(cfg.fetchImpl, `${cfg.url}?${q}`, {headers: {'user-agent': cfg.userAgent}, timeoutMs: cfg.timeoutMs});
      const weather = res.status === 200 ? mapWeather(res.json) : null;
      if (!weather) throw new Error(`weather service responded ${res.status}`);
      out[station.id] = weather;
    } catch (err) {
      const kept = cache[station.id];
      const fresh = kept && cfg.now.getTime() - Date.parse(kept.observedAt) < STALE_MS;
      if (fresh) out[station.id] = kept;
      cfg.logger?.warn(fresh ? 'weather lookup failed; using the last reading' : 'weather lookup failed', {
        station: station.id,
        error: /** @type {any} */ (err)?.message,
      });
    }
  }
  await writeJson(cfg.cacheFile, out);
  return out;
}
