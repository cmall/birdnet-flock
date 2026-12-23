/**
 * A clean reference recording of each species from xeno-canto (https://xeno-canto.org),
 * so a bird's page can play what it is supposed to sound like as well as what the
 * garden's microphone caught.
 *
 * Optional: it only runs when BIRD_XENO_CANTO_KEY is set (a free key from a
 * xeno-canto account). Each species is looked up once and remembered. Recordings
 * are played from xeno-canto, not copied, and each carries its recordist and
 * licence, which the site shows.
 * @module collector/xeno-canto
 */

import {fetchJson} from './http.js';
import {readJson, writeJson} from '../util/json-file.js';

const RECHECK_MS = 90 * 86400 * 1000;

/**
 * Pick the recording to use from a search result: a top-quality song or call of
 * a sensible length, shortest first so it starts with the bird and not a long wait.
 * @param {any} json
 * @returns {{audioUrl: string, pageUrl: string, recordist: string, licenceUrl: string, kind: string} | null}
 */
export function pickRecording(json) {
  const seconds = (/** @type {unknown} */ len) => {
    const parts = String(len ?? '').split(':').map(Number);
    return parts.some(Number.isNaN) ? 0 : parts.reduce((t, n) => t * 60 + n, 0);
  };
  // Some are uncompressed and ten times the size, which is a long wait on a phone.
  const heavy = (/** @type {any} */ r) => Number(/\.(wav|flac)$/i.test(r['file-name'] ?? ''));
  const usable = (Array.isArray(json?.recordings) ? json.recordings : [])
    .filter((/** @type {any} */ r) => r && typeof r.file === 'string' && /^https:\/\//.test(r.file) && /^\d+$/.test(String(r.id)))
    .filter((/** @type {any} */ r) => { const s = seconds(r.length); return s >= 5 && s <= 60; })
    .sort((/** @type {any} */ a, /** @type {any} */ b) =>
      Number(/song/i.test(b.type ?? '')) - Number(/song/i.test(a.type ?? '')) || heavy(a) - heavy(b) || seconds(a.length) - seconds(b.length));
  const r = usable[0];
  if (!r) return null;
  const licence = String(r.lic ?? '');
  return {
    audioUrl: r.file,
    pageUrl: `https://xeno-canto.org/${r.id}`,
    recordist: String(r.rec ?? 'an unnamed recordist'),
    licenceUrl: /^(https?:)?\/\//.test(licence) ? licence.replace(/^\/\//, 'https://') : 'https://xeno-canto.org/about/terms',
    kind: /song/i.test(r.type ?? '') ? 'song' : 'call',
  };
}

/**
 * @param {Object} cfg
 * @param {string | undefined} cfg.apiKey
 * @param {string} cfg.cacheFile
 * @param {{sciName: string}[]} cfg.species
 * @param {typeof fetch} cfg.fetchImpl
 * @param {string} cfg.userAgent
 * @param {number} [cfg.maxPerRun]
 * @param {Date} cfg.now
 * @param {import('../logger.js').Logger} [cfg.logger]
 * @returns {Promise<Record<string, ReturnType<typeof pickRecording>>>} by scientific name; only species with a recording
 */
export async function loadReferenceSongs(cfg) {
  if (!cfg.apiKey) return {};
  /** @type {Record<string, {checkedAt: string, recording: ReturnType<typeof pickRecording>}>} */
  const cache = (await readJson(cfg.cacheFile, {})) ?? {};
  const due = cfg.species.filter((s) => {
    const c = cache[s.sciName];
    // A species with nothing found is asked about again now and then; a found one is kept.
    return !c || (!c.recording && cfg.now.getTime() - Date.parse(c.checkedAt) > RECHECK_MS);
  });
  for (const s of due.slice(0, cfg.maxPerRun ?? 10)) {
    const [genus, ...rest] = s.sciName.trim().split(/\s+/);
    if (!genus || !rest.length) continue;
    const q = new URLSearchParams({query: `gen:${genus} sp:${rest.join(' ')} q:A`, per_page: '50', key: cfg.apiKey});
    try {
      const res = await fetchJson(cfg.fetchImpl, `https://xeno-canto.org/api/3/recordings?${q}`, {headers: {'user-agent': cfg.userAgent}, timeoutMs: 20000});
      if (res.status === 401 || res.status === 403) {
        cfg.logger?.warn('xeno-canto did not accept the key (BIRD_XENO_CANTO_KEY); no reference recordings this run');
        break;
      }
      if (res.status === 429) break;
      if (res.status !== 200) throw new Error(`responded ${res.status}`);
      cache[s.sciName] = {checkedAt: cfg.now.toISOString(), recording: pickRecording(res.json)};
    } catch (err) {
      cfg.logger?.debug('reference recording lookup failed', {scientificName: s.sciName, error: /** @type {any} */ (err)?.message});
    }
  }
  await writeJson(cfg.cacheFile, cache);
  return Object.fromEntries(Object.entries(cache).filter(([, c]) => c.recording).map(([name, c]) => [name, c.recording]));
}
