/**
 * BirdNetPI "scrape" detection source — a ZERO-INSTALL option.
 *
 * It reads BirdNET-Pi's existing, already-live endpoint:
 *   GET /todays_detections.php?ajax_detections=true
 * which returns a server-rendered HTML table of the day's detections. We parse
 * the rows out of it. This lets the worker connect to an unmodified BirdNET-Pi
 * with no server changes.
 *
 * Caveat: that endpoint is scoped to *today* (local calendar day), not a true
 * rolling 24h window. For a real 24h window (spanning midnight) install the
 * `recent-detections.php` shim and use the `birdnetpi-http` detector instead.
 *
 * @module detections/birdnetpi-scrape
 */

import {sanitizeName} from '../species/normalize.js';

/** @typedef {import('../types.js').BirdDetection} BirdDetection */

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** Decode the few HTML entities BirdNET-Pi emits in names. */
function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

/**
 * Parse the ajax HTML table into detections.
 * @param {string} html
 * @param {Object} [opts]
 * @param {string} [opts.date]  YYYY-MM-DD to stamp rows with (defaults to today, local)
 * @returns {BirdDetection[]}
 */
export function parseTodaysDetections(html, opts = {}) {
  const date = opts.date ?? new Date().toISOString().slice(0, 10);
  /** @type {BirdDetection[]} */
  const out = [];
  // Each detection is a table row.
  const rows = String(html).split(/<tr\b/i).slice(1);
  for (const row of rows) {
    // Common name: prefer the explicit species button value; fall back to a
    // filename-encoded name if present.
    let m = row.match(/name="species"\s+value="([^"]+)"/i);
    const commonRaw = m ? m[1] : null;
    if (!commonRaw) continue;
    const commonName = sanitizeName(decodeEntities(commonRaw));
    if (!commonName) continue;

    const sci = row.match(/<i>\s*([A-ZÀ-Ý][^<\n]+?)\s*(?:<br|<\/i|<)/i);
    const scientificName = sci ? sanitizeName(decodeEntities(sci[1])) : undefined;

    const conf = row.match(/Confidence:\s*<\/b>\s*(\d+(?:\.\d+)?)\s*%/i);
    const confidence = conf ? Number(conf[1]) / 100 : undefined;

    const time = row.match(/(\d{2}:\d{2}:\d{2})/);
    // A row may also carry its own date in the filename: -YYYY-MM-DD-
    const rowDate = row.match(/-(\d{4}-\d{2}-\d{2})-/);
    const detectedAt = `${rowDate ? rowDate[1] : date}T${time ? time[1] : '00:00:00'}`;

    out.push({commonName, scientificName, detectedAt, confidence, source: 'birdnetpi-scrape'});
  }
  return out;
}

/**
 * @param {{baseUrl: string, path?: string, timeoutMs?: number, logger?: import('../logger.js').Logger}} cfg
 */
export function createBirdNetPiScrapeSource(cfg) {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const path = cfg.path ?? '/todays_detections.php?ajax_detections=true';
  const timeoutMs = cfg.timeoutMs ?? 20000;
  const log = cfg.logger;

  return {
    name: 'birdnetpi-scrape',
    /** @param {{hours?: number}} [_opts] @returns {Promise<BirdDetection[]>} */
    async getDetections(_opts = {}) {
      const url = `${base}${path}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {headers: {accept: 'text/html'}, signal: controller.signal});
        if (!res.ok) throw new Error(`detector responded ${res.status}`);
        const html = await res.text();
        if (html.length > MAX_RESPONSE_BYTES) throw new Error('detector response too large');
        const detections = parseTodaysDetections(html);
        log?.info('scraped detections', {count: detections.length});
        return detections;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
