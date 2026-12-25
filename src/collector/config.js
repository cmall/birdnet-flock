/**
 * Collector configuration: env settings plus the station list. Kept apart from
 * src/config.js so the bird-background worker's config is untouched.
 * @module collector/config
 */

import path from 'node:path';
import {readJson} from '../util/json-file.js';
import {isValidTimeZone} from './time.js';

const STATION_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const ADAPTERS = new Set(['birdnet-pi']);

/**
 * @typedef {Object} Station
 * @property {string} id            slug; becomes a folder name in the feeds
 * @property {string} label         what the family calls it ("Grandma's garden")
 * @property {string} baseUrl       the Pi's address, e.g. https://birdnet.example.org
 * @property {string} timezone      IANA zone the Pi's clock is set to
 * @property {string} adapter       'birdnet-pi'
 * @property {number} minConfidence detections below this never reach the feeds
 * @property {boolean} access       send the Cloudflare Access service token
 * @property {string[]} blockSpecies scientific names never shown for this station
 * @property {string | null} color  the house's colour on the family site (#rrggbb), optional
 * @property {string | null} siteUrl  the house's own address on the family site, e.g. https://garden.example.org (optional)
 * @property {number | null} latitude   rough position, for the weather and sun (optional; never published)
 * @property {number | null} longitude
 */

/**
 * Validate one raw station entry. Throws with a message naming the entry.
 * @param {any} raw
 * @param {number} index
 * @returns {Station}
 */
export function parseStation(raw, index) {
  const where = `stations[${index}]`;
  if (!raw || typeof raw !== 'object') throw new Error(`${where} must be an object`);
  const id = String(raw.id ?? '');
  if (!STATION_ID_PATTERN.test(id)) throw new Error(`${where}.id "${id}" must be a lowercase slug (a-z, 0-9, -)`);
  let url;
  try {
    url = new URL(String(raw.baseUrl ?? ''));
  } catch {
    throw new Error(`${where}.baseUrl is not a URL`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`${where}.baseUrl must be http(s)`);
  const timezone = String(raw.timezone ?? '');
  if (!timezone || !isValidTimeZone(timezone)) throw new Error(`${where}.timezone "${timezone}" is not an IANA time zone`);
  const adapter = String(raw.adapter ?? 'birdnet-pi');
  if (!ADAPTERS.has(adapter)) throw new Error(`${where}.adapter "${adapter}" is not supported (${[...ADAPTERS].join(', ')})`);
  const minConfidence = raw.minConfidence === undefined ? 0.7 : Number(raw.minConfidence);
  if (!(minConfidence >= 0 && minConfidence <= 1)) throw new Error(`${where}.minConfidence must be between 0 and 1`);
  const color = raw.color === undefined || raw.color === null ? null : String(raw.color);
  if (color !== null && !/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error(`${where}.color must look like #2e7d4f`);
  const coord = (/** @type {string} */ key, /** @type {number} */ max) => {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') return null;
    const n = Number(raw[key]);
    if (!(Math.abs(n) <= max)) throw new Error(`${where}.${key} must be a number between -${max} and ${max}`);
    return n;
  };
  const latitude = coord('latitude', 90);
  const longitude = coord('longitude', 180);
  if ((latitude === null) !== (longitude === null)) throw new Error(`${where} needs both latitude and longitude, or neither`);
  let siteUrl = null;
  if (raw.siteUrl !== undefined && raw.siteUrl !== null && raw.siteUrl !== '') {
    let site;
    try {
      site = new URL(String(raw.siteUrl));
    } catch {
      throw new Error(`${where}.siteUrl is not a URL`);
    }
    if (site.protocol !== 'https:' && site.protocol !== 'http:') throw new Error(`${where}.siteUrl must be http(s)`);
    // A station that polls its own family page would only ever read HTML.
    if (site.host === url.host) throw new Error(`${where}.siteUrl and baseUrl must be different hosts: baseUrl is the Pi, siteUrl is the family page`);
    siteUrl = site.origin;
  }
  return {
    id,
    color,
    siteUrl,
    latitude,
    longitude,
    label: String(raw.label ?? id),
    baseUrl: url.origin + url.pathname.replace(/\/+$/, ''),
    timezone,
    adapter,
    minConfidence,
    access: Boolean(raw.access),
    blockSpecies: Array.isArray(raw.blockSpecies) ? raw.blockSpecies.map(String) : [],
  };
}

/**
 * @param {any} raw the parsed stations file
 * @returns {Station[]}
 */
export function parseStations(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('station list must be a non-empty array');
  const stations = raw.map(parseStation);
  const ids = new Set();
  for (const s of stations) {
    if (ids.has(s.id)) throw new Error(`duplicate station id "${s.id}"`);
    ids.add(s.id);
  }
  return stations;
}

export const MAX_HOUSE_NAME = 40;

/**
 * Change what the family calls a house. Only the words on the pages change: its id,
 * web addresses, colour and history stay as they are.
 * @param {any[]} raw the parsed stations file; not modified
 * @param {string} id
 * @param {string} name
 * @returns {{list: any[], before: string, after: string}}
 */
export function renameHouse(raw, id, name) {
  const after = String(name).replace(/\s+/g, ' ').trim();
  if (!after) throw new Error('the new name is empty');
  if (/\p{C}/u.test(after)) throw new Error('the new name has characters that cannot be shown');
  if ([...after].length > MAX_HOUSE_NAME) throw new Error(`the new name is too long (${[...after].length} letters; the most is ${MAX_HOUSE_NAME})`);
  const at = raw.findIndex((s) => s.id === id);
  if (at < 0) throw new Error(`there is no house "${id}"; the houses are: ${raw.map((s) => s.id).join(', ')}`);
  if (raw.some((s, i) => i !== at && String(s.label ?? s.id).toLowerCase() === after.toLowerCase())) throw new Error(`another house is already called "${after}"`);
  const list = raw.map((s, i) => (i === at ? {...s, label: after} : s));
  return {list, before: String(raw[at].label ?? id), after};
}

/**
 * @param {import('../config.js').BirdConfig} config
 * @param {NodeJS.ProcessEnv} [env]
 */
export function loadCollectorConfig(config, env = process.env) {
  const str = (/** @type {string} */ name, /** @type {string} */ fallback) => {
    const v = env[name];
    return v === undefined || v === '' ? fallback : v;
  };
  const num = (/** @type {string} */ name, /** @type {number} */ fallback) => {
    const v = env[name];
    if (v === undefined || v === '') return fallback;
    const n = Number(v);
    if (Number.isNaN(n)) throw new Error(`Env ${name} must be a number, got "${v}"`);
    return n;
  };
  return Object.freeze({
    stationsFile: path.resolve(config.dataDir, str('BIRD_STATIONS_FILE', 'stations.json')),
    bodyLengthsFile: path.resolve(config.dataDir, str('BIRD_BODY_LENGTHS_FILE', 'body-lengths.json')),
    wikipediaOverridesFile: path.resolve(config.dataDir, str('BIRD_WIKIPEDIA_OVERRIDES_FILE', 'wikipedia-overrides.json')),
    dbFile: path.resolve(config.dataDir, str('BIRD_COLLECTOR_DB', 'collector.sqlite')),
    // Web-served folder the static feeds are written into.
    feedDir: path.resolve(str('BIRD_FEED_DIR', path.join(config.storageDir, 'bird-feeds'))),
    feedPublicBaseUrl: str('BIRD_FEED_PUBLIC_BASE_URL', '/bird-feeds').replace(/\/+$/, ''),
    // Where the family site's bird art comes from: the public bird API of the
    // bird-background worker. 'off' disables.
    illustrationsUrl: str(
      'BIRD_ILLUSTRATIONS_URL',
      config.publicSiteUrl ? `${config.publicSiteUrl}${config.publicBaseUrl.replace(/\/+$/, '')}/api/v1/birds.json` : ''
    ),
    // Where the family site's bird pictures come from:
    //   generated  the illustration generator's public API (BIRD_ILLUSTRATIONS_URL), with
    //              Wikipedia photos filling in for species it has not drawn yet
    //   wikipedia  the lead photo of each bird's Wikipedia article
    //   none       no pictures: a coloured tile with the bird's initial
    // Left unset it is 'generated' when there is an API to read, otherwise 'wikipedia'.
    illustrations: /** @type {'generated' | 'wikipedia' | 'none' | ''} */ (str('BIRD_ILLUSTRATIONS', '')),
    illustrationsCacheFile: path.resolve(config.dataDir, 'illustrations-cache.json'),
    // Extra poses kept locally (manifest.json + image files); copied into the feeds.
    posesDir: path.resolve(config.dataDir, str('BIRD_POSES_DIR', 'poses')),
    // Weather and sun times for the family site's sky (Open-Meteo). 'off' disables.
    weatherUrl: str('BIRD_WEATHER_URL', 'https://api.open-meteo.com/v1/forecast'),
    weatherCacheFile: path.resolve(config.dataDir, 'weather-cache.json'),
    // Extras for the sky, read with the weather. 'off' disables each.
    //   air     fine particles, for a smoke haze (Open-Meteo air quality, no key)
    //   aurora  the planetary Kp index, for the northern lights (NOAA, no key)
    airUrl: str('BIRD_AIR_URL', 'https://air-quality-api.open-meteo.com/v1/air-quality'),
    auroraUrl: str('BIRD_AURORA_URL', 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json'),
    // A free xeno-canto key turns on a clean reference recording for each bird — SECRET.
    xenoCantoKey: env.BIRD_XENO_CANTO_KEY || undefined,
    referenceSongsCacheFile: path.resolve(config.dataDir, 'reference-songs.json'),
    // 'off' makes the family site stand still for everyone unless a reader turns movement on.
    siteAnimations: str('BIRD_SITE_ANIMATIONS', 'on') !== 'off',
    // Cloudflare Access service token — SECRET, sent only to stations with "access": true.
    accessClientId: env.BIRD_ACCESS_CLIENT_ID || undefined,
    accessClientSecret: env.BIRD_ACCESS_CLIENT_SECRET || undefined,
    visitGapMinutes: num('BIRD_VISIT_GAP_MINUTES', 10),
    // A species heard on no more than this share of a station's days is a rare visitor there.
    rareShare: num('BIRD_RARE_SHARE', 0.02),
    // A new station knows no birds yet: no "first visit" or "rare" flags until it has this many days.
    settleDays: num('BIRD_STATION_SETTLE_DAYS', 14),
    pageSize: num('BIRD_COLLECTOR_PAGE_SIZE', 1000),
    maxPagesPerRun: num('BIRD_COLLECTOR_MAX_PAGES', 50),
    // Before the cursor shim is installed on a Pi, fall back to the rolling window.
    fallbackWindowHours: num('BIRD_COLLECTOR_FALLBACK_HOURS', 168),
    clipsEnabled: str('BIRD_COLLECTOR_CLIPS', 'true') !== 'false',
    clipLookbackDays: num('BIRD_COLLECTOR_CLIP_DAYS', 2),
    // Clips and spectrograms older than this many days are deleted. 0 keeps them forever.
    clipKeepDays: num('BIRD_COLLECTOR_CLIP_KEEP_DAYS', 60),
    wikipediaMaxPerRun: num('BIRD_WIKIPEDIA_MAX_PER_RUN', 40),
    // Wikimedia asks identified clients to send contact details.
    // Set this to something that identifies you (a site or an email address).
    userAgent: str('BIRD_COLLECTOR_USER_AGENT', 'birdnet-flock/0.1'),
    timeoutMs: num('BIRD_COLLECTOR_TIMEOUT_MS', 20000),
  });
}

/** @typedef {ReturnType<typeof loadCollectorConfig>} CollectorConfig */

/** @param {CollectorConfig} cc @returns {Promise<Station[]>} */
export async function loadStations(cc) {
  const raw = await readJson(cc.stationsFile, null);
  if (raw === null) {
    throw new Error(`no station list at ${cc.stationsFile} — run "node bin/birds.js setup" (or copy stations.example.json there and edit it)`);
  }
  return parseStations(raw);
}
