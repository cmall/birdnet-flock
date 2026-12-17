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
 * @property {number} [windFromDeg]  compass direction the wind blows FROM, 0–359
 * @property {'haze' | 'smoke'} [smoke]  fine particles in the air (wildfire smoke, mostly), when there are enough to see
 * @property {number} [aurora]       0–1: how strongly the northern or southern lights may show at this house tonight
 * @property {string} [rainEndedAt]  ISO instant: the rain stopped around then (for a rainbow)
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
    ...(Number.isFinite(c.wind_direction_10m) ? {windFromDeg: ((Math.round(c.wind_direction_10m) % 360) + 360) % 360} : {}),
    sunrise,
    sunset,
    credit: 'Weather data by Open-Meteo.com',
  };
}

/**
 * Fine particles (PM2.5, micrograms per cubic metre) to what the sky looks like.
 * Below 35 the air looks clear; from 35 it is hazy; from 80 the sun goes orange.
 * @param {unknown} pm25
 * @returns {'haze' | 'smoke' | undefined}
 */
export function describeSmoke(pm25) {
  if (typeof pm25 !== 'number' || !Number.isFinite(pm25)) return undefined;
  return pm25 >= 80 ? 'smoke' : pm25 >= 35 ? 'haze' : undefined;
}

/**
 * The latest planetary Kp index from NOAA's space weather feed, which has come
 * both as rows of arrays (with a header row) and as rows of objects.
 * @param {unknown} json
 * @returns {number | null}
 */
export function latestKp(json) {
  if (!Array.isArray(json)) return null;
  for (let i = json.length - 1; i >= 0; i--) {
    const row = json[i];
    const raw = Array.isArray(row) ? row[1] : row && typeof row === 'object' ? /** @type {any} */ (row).Kp ?? /** @type {any} */ (row).kp ?? /** @type {any} */ (row).kp_index : undefined;
    const kp = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    if (typeof kp === 'number' && Number.isFinite(kp) && kp >= 0 && kp <= 9) return kp;
  }
  return null;
}

/**
 * How strongly the aurora may show at a latitude for a Kp index: 0 (not at all) to 1.
 * A rough rule of thumb by distance from the pole, erring towards not showing it:
 * the far north sees it at Kp 4, the 49th parallel needs a real storm (Kp 6).
 * @param {number} kp
 * @param {number} latitude
 */
export function auroraStrength(kp, latitude) {
  const lat = Math.abs(latitude);
  const needs = lat >= 58 ? 4 : lat >= 52 ? 5 : lat >= 47 ? 6 : lat >= 43 ? 7 : lat >= 39 ? 8 : 10;
  if (kp < needs) return 0;
  return Math.min(1, +(0.5 + (kp - needs) * 0.25).toFixed(2));
}

/**
 * @param {Object} cfg
 * @param {import('./config.js').Station[]} cfg.stations
 * @param {string} cfg.url        '' or 'off' disables
 * @param {string} [cfg.airUrl]     Open-Meteo air quality; '' or 'off' disables the smoke haze
 * @param {string} [cfg.auroraUrl]  NOAA planetary Kp feed; '' or 'off' disables the aurora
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
  const on = (/** @type {string | undefined} */ url) => Boolean(url) && url !== 'off';
  const headers = {'user-agent': cfg.userAgent};
  // One reading of the Kp index serves every house. An extra, so a failure is only a missing shimmer.
  let kp = /** @type {number | null} */ (null);
  if (on(cfg.auroraUrl)) {
    try {
      const res = await fetchJson(cfg.fetchImpl, /** @type {string} */ (cfg.auroraUrl), {headers, timeoutMs: cfg.timeoutMs});
      kp = res.status === 200 ? latestKp(res.json) : null;
    } catch (err) {
      cfg.logger?.debug('aurora lookup failed', {error: /** @type {any} */ (err)?.message});
    }
  }
  for (const station of located) {
    try {
      const q = new URLSearchParams({
        latitude: /** @type {number} */ (station.latitude).toFixed(2),
        longitude: /** @type {number} */ (station.longitude).toFixed(2),
        current: 'temperature_2m,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m',
        daily: 'sunrise,sunset',
        timeformat: 'unixtime',
        timezone: station.timezone,
        forecast_days: '2',
      });
      const res = await fetchJson(cfg.fetchImpl, `${cfg.url}?${q}`, {headers: {'user-agent': cfg.userAgent}, timeoutMs: cfg.timeoutMs});
      const weather = res.status === 200 ? mapWeather(res.json) : null;
      if (!weather) throw new Error(`weather service responded ${res.status}`);
      const wet = (/** @type {string | undefined} */ c) => c === 'rain' || c === 'drizzle' || c === 'thunder';
      // The moment the rain stops is worth remembering for a while: that is when rainbows happen.
      const before = cache[station.id];
      if (before && !wet(weather.condition)) {
        const ended = wet(before.condition) ? weather.observedAt : before.rainEndedAt;
        if (ended && cfg.now.getTime() - Date.parse(ended) < 3600 * 1000) weather.rainEndedAt = ended;
      }
      if (on(cfg.airUrl)) {
        try {
          const air = new URLSearchParams({latitude: q.get('latitude') ?? '', longitude: q.get('longitude') ?? '', current: 'pm2_5'});
          const got = await fetchJson(cfg.fetchImpl, `${cfg.airUrl}?${air}`, {headers, timeoutMs: cfg.timeoutMs});
          const smoke = got.status === 200 ? describeSmoke(got.json?.current?.pm2_5) : undefined;
          if (smoke) weather.smoke = smoke;
        } catch (err) {
          cfg.logger?.debug('air quality lookup failed', {station: station.id, error: /** @type {any} */ (err)?.message});
        }
      }
      if (kp !== null) {
        const strength = auroraStrength(kp, /** @type {number} */ (station.latitude));
        if (strength > 0) weather.aurora = strength;
      }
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
