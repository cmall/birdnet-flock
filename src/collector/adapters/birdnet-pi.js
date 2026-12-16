/**
 * BirdNET-Pi station adapter. Reads the cursor shim
 * (integration/birdnetpi/detections-since.php). Until that shim is installed on a
 * Pi it falls back to the older rolling-window shim (recent-detections.php), which
 * has no rowid and no clip file names; the collector de-duplicates on
 * date + time + species, so switching to the cursor later backfills cleanly.
 *
 * Only ever calls the configured base URL — never a URL from a response.
 * @module collector/adapters/birdnet-pi
 */

import {fetchJson} from '../http.js';
import {sanitizeName} from '../../species/normalize.js';

/**
 * @typedef {Object} RawDetection
 * @property {number | null} rowid
 * @property {string} date       YYYY-MM-DD, station local
 * @property {string} time       HH:MM:SS, station local
 * @property {string} commonName
 * @property {string} sciName
 * @property {number | null} confidence
 * @property {string | null} fileName
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{1,2}:\d{2}(:\d{2})?$/;
/** A clip file name is a single path segment — reject anything that could traverse. */
const FILE_NAME = /^[^/\\]{1,200}$/;

/** @param {any} row @returns {RawDetection | null} */
export function mapCursorRow(row) {
  if (!row || typeof row !== 'object') return null;
  const commonName = sanitizeName(row.Com_Name ?? '');
  const date = String(row.Date ?? '');
  let time = String(row.Time ?? '');
  if (!commonName || !DATE.test(date) || !TIME.test(time)) return null;
  if (time.length <= 5) time += ':00';
  const rowid = Number.isInteger(row.rowid) && row.rowid > 0 ? row.rowid : null;
  const conf = row.Confidence === null || row.Confidence === undefined ? null : Number(row.Confidence);
  const fileName = typeof row.File_Name === 'string' && FILE_NAME.test(row.File_Name) && !row.File_Name.startsWith('.')
    ? row.File_Name
    : null;
  return {
    rowid,
    date,
    time: time.padStart(8, '0'),
    commonName,
    sciName: sanitizeName(row.Sci_Name ?? '') || commonName,
    confidence: conf === null || Number.isNaN(conf) ? null : conf,
    fileName,
  };
}

/** Window-shim rows: {commonName, scientificName, confidence, detectedAt:"YYYY-MM-DDTHH:MM:SS"}. @param {any} row */
export function mapWindowRow(row) {
  if (!row || typeof row !== 'object') return null;
  const [date, time] = String(row.detectedAt ?? '').split('T');
  return mapCursorRow({
    Com_Name: row.commonName,
    Sci_Name: row.scientificName,
    Confidence: row.confidence,
    Date: date,
    Time: time,
  });
}

/**
 * @param {Object} cfg
 * @param {import('../config.js').Station} cfg.station
 * @param {Record<string, string>} [cfg.headers]  e.g. the Access service token
 * @param {typeof fetch} [cfg.fetchImpl]
 * @param {number} [cfg.timeoutMs]
 * @param {number} [cfg.fallbackWindowHours]
 */
export function createBirdNetPiAdapter(cfg) {
  const base = cfg.station.baseUrl;
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const opts = {headers: cfg.headers ?? {}, timeoutMs: cfg.timeoutMs};

  return {
    name: 'birdnet-pi',

    /**
     * One page of rows after `cursor`, oldest first.
     * @param {number} cursor
     * @param {number} limit
     * @returns {Promise<{mode: 'cursor' | 'window', rows: RawDetection[], nextCursor: number, hasMore: boolean}>}
     */
    async fetchSince(cursor, limit) {
      const url = `${base}/detections-since.php?since=${cursor}&limit=${limit}`;
      const res = await fetchJson(fetchImpl, url, opts);
      // Caddy answers an unknown .php with the BirdNET-Pi homepage (200, HTML),
      // so "not JSON" or 404 means the cursor shim isn't installed yet.
      const hasShim = res.status === 200 && res.json && Array.isArray(res.json.rows);
      if (hasShim) {
        const rows = /** @type {RawDetection[]} */ (res.json.rows.map(mapCursorRow).filter(Boolean));
        let nextCursor = cursor;
        for (const r of res.json.rows) {
          if (Number.isInteger(r?.rowid) && r.rowid > nextCursor) nextCursor = r.rowid;
        }
        return {mode: 'cursor', rows, nextCursor, hasMore: Boolean(res.json.hasMore) && nextCursor > cursor};
      }
      if (res.status !== 200 && res.status !== 404) {
        throw new Error(`station responded ${res.status}`);
      }
      const hours = Math.min(168, Math.max(1, cfg.fallbackWindowHours ?? 168));
      const win = await fetchJson(fetchImpl, `${base}/recent-detections.php?hours=${hours}`, opts);
      if (win.status !== 200 || !win.json || !Array.isArray(win.json.detections)) {
        throw new Error(`no detections shim answered (status ${win.status})`);
      }
      const rows = /** @type {RawDetection[]} */ (win.json.detections.map(mapWindowRow).filter(Boolean));
      return {mode: 'window', rows, nextCursor: cursor, hasMore: false};
    },

    /**
     * Where a detection's clip lives on the Pi. BirdNET-Pi files clips under
     * By_Date/<date>/<Species_Dir>/, and the file name starts with that folder
     * name: "Stellers_Jay-91-2026-12-13-birdnet-07:42:10.mp3".
     * @param {{date: string, fileName: string}} d
     * @returns {{audioUrl: string, spectrogramUrl: string} | null}
     */
    clipUrls(d) {
      const m = /^(.+?)-\d{1,3}-\d{4}-\d{2}-\d{2}-birdnet-/.exec(d.fileName);
      if (!m || !m[1] || !DATE.test(d.date)) return null;
      const audioUrl = `${base}/By_Date/${d.date}/${encodeURIComponent(m[1])}/${encodeURIComponent(d.fileName)}`;
      return {audioUrl, spectrogramUrl: `${audioUrl}.png`};
    },
  };
}
