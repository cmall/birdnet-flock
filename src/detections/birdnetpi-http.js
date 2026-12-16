/**
 * BirdNetPI HTTP detection source.
 *
 * The stock Nachtzuster BirdNET-Pi fork does not expose a JSON detections API
 * (only /api/v1/image/{sciName}). This adapter therefore targets the small JSON
 * shim shipped in `integration/birdnetpi/recent-detections.php` — copy it into
 * your BirdNET-Pi web root once, and it reuses BirdNET-Pi's own read-only DB
 * handle. The adapter still accepts a few common field spellings so it also works
 * against BirdNET-Go (`/api/v2/detections`) or a custom feed with no code change.
 *
 * SSRF-safe: it only ever calls the single configured base URL; it never follows
 * URLs embedded in the response.
 * @module detections/birdnetpi-http
 */

import {sanitizeName} from '../species/normalize.js';

/** @typedef {import('../types.js').BirdDetection} BirdDetection */

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** Read a field by any of several candidate keys. */
function pick(obj, keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
}

/**
 * Coerce one raw record (from the shim or a compatible feed) into a BirdDetection.
 * Handles BirdNET-Pi's split Date/Time columns as well as a single timestamp.
 * @param {Record<string, any>} row
 * @returns {BirdDetection | null}
 */
export function mapDetectionRow(row) {
  const commonName = pick(row, ['commonName', 'Com_Name', 'com_name', 'common_name']);
  if (!commonName) return null;
  const scientificName = pick(row, ['scientificName', 'Sci_Name', 'sci_name', 'scientific_name']);
  const confidenceRaw = pick(row, ['confidence', 'Confidence']);

  let detectedAt = pick(row, ['detectedAt', 'timestamp', 'datetime']);
  if (!detectedAt) {
    const date = pick(row, ['Date', 'date']);
    const time = pick(row, ['Time', 'time']);
    if (date) detectedAt = `${date}T${time ?? '00:00:00'}`;
  }
  const ts = detectedAt ? Date.parse(detectedAt) : NaN;

  return {
    commonName: sanitizeName(String(commonName)),
    scientificName: scientificName ? sanitizeName(String(scientificName)) : undefined,
    detectedAt: Number.isNaN(ts) ? new Date().toISOString() : new Date(ts).toISOString(),
    confidence: confidenceRaw !== undefined ? Number(confidenceRaw) : undefined,
    source: 'birdnetpi',
  };
}

/**
 * @param {Object} cfg
 * @param {string} cfg.baseUrl                 e.g. https://birdnet.example.org
 * @param {string} [cfg.path='/recent-detections.php']
 * @param {string} [cfg.authHeader]            single "Header: value" pair, optional
 * @param {number} [cfg.timeoutMs=15000]
 * @param {import('../logger.js').Logger} [cfg.logger]
 */
export function createBirdNetPiSource(cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const path = cfg.path ?? '/recent-detections.php';
  const timeoutMs = cfg.timeoutMs ?? 15000;
  const log = cfg.logger;

  /** @type {Record<string, string>} */
  const headers = {accept: 'application/json'};
  if (cfg.authHeader && cfg.authHeader.includes(':')) {
    const idx = cfg.authHeader.indexOf(':');
    headers[cfg.authHeader.slice(0, idx).trim()] = cfg.authHeader.slice(idx + 1).trim();
  }

  /** Shared fetch+parse for a shim URL returning {detections:[...]}. */
  async function fetchDetections(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {headers, signal: controller.signal, redirect: 'error'});
      if (!res.ok) throw new Error(`detector responded ${res.status}`);
      const text = await res.text();
      if (text.length > MAX_RESPONSE_BYTES) throw new Error('detector response too large');
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error('detector did not return JSON (is the shim installed?)');
      }
      const rows = Array.isArray(json) ? json : json.detections ?? json.data ?? json.results ?? [];
      return /** @type {BirdDetection[]} */ (rows.map(mapDetectionRow).filter(Boolean));
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    name: 'birdnetpi-http',
    /**
     * @param {{hours?: number}} [opts]
     * @returns {Promise<BirdDetection[]>}
     */
    async getDetections(opts = {}) {
      const hours = opts.hours ?? 24;
      const detections = await fetchDetections(`${base}${path}?hours=${encodeURIComponent(String(hours))}`);
      log?.info('fetched detections', {count: detections.length, hours});
      return detections;
    },
    /**
     * All-time distinct species (shim ?all=1) — one representative row per
     * species, used by the `generate-all` backfill command.
     * @returns {Promise<BirdDetection[]>}
     */
    async getAllSpecies() {
      const species = await fetchDetections(`${base}${path}?all=1`);
      log?.info('fetched all-time species', {count: species.length});
      return species;
    },
  };
}
