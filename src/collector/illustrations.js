/**
 * Illustrations for the family site. For now every species uses the generated
 * art the bird-background worker already publishes (bird-assets/api/v1/birds.json);
 * the collector republishes it as one small map the site joins on speciesKey, so
 * new or redrawn art shows up without rewriting any day file.
 *
 * The last good copy is cached in the data dir, so a failed fetch never strips
 * the pictures from the site.
 * @module collector/illustrations
 */

import {fetchJson} from './http.js';
import {readJson, writeJson} from '../util/json-file.js';
import {cleanPoses} from './poses.js';

/**
 * @typedef {Object} Illustration
 * @property {string} url           512×512 transparent WebP, bird facing right
 * @property {string} thumbnailUrl
 * @property {number} [baseline]    where the feet sit, as a fraction of the height from the top
 * @property {number} [relativeScale] size compared with an average songbird
 * @property {'generated' | 'photo'} kind  a cut-out drawing, or a photograph (no branch, no relative size)
 * @property {string} [credit]      for photographs
 * @property {string} [pageUrl]     where a photograph came from
 * @property {number} [lengthCm]    typical body length, added by the collector (see body-lengths.js)
 * @property {import('./poses.js').Poses} [poses]  extra drawings of the same bird: asleep, and two for flying
 * @property {string[]} [sameDrawingAs] earlier files of this same drawing (touched up, not redrawn)
 */

/**
 * @param {any} json birds.json from the public bird API
 * @param {string} [from] where it was fetched: image addresses written relative to the
 *   generator's own site (no BIRD_PUBLIC_SITE_URL there) are read against it
 * @returns {Record<string, Illustration>}
 */
export function mapIllustrations(json, from) {
  const abs = (/** @type {unknown} */ u) => {
    if (typeof u !== 'string' || !u) return null;
    try {
      const href = new URL(u, from || undefined).href;
      return /^https?:\/\//.test(href) ? href : null;
    } catch {
      return null;
    }
  };
  /** @type {Record<string, Illustration>} */
  const out = {};
  for (const b of Array.isArray(json?.birds) ? json.birds : []) {
    const img = b?.image;
    const url = abs(img?.url);
    if (typeof b?.speciesKey !== 'string' || !url) continue;
    out[b.speciesKey] = {
      url,
      thumbnailUrl: abs(img.thumbnailUrl) ?? url,
      baseline: Number.isFinite(img.baseline) ? img.baseline : 0.9,
      relativeScale: Number.isFinite(img.relativeScale) ? img.relativeScale : 1,
      kind: 'generated',
    };
    const poses = cleanPoses(img.poses);
    if (poses) out[b.speciesKey].poses = poses;
    const earlier = Array.isArray(img.sameDrawingAs) ? img.sameDrawingAs.map(abs).filter((u) => u !== null) : [];
    if (earlier.length) out[b.speciesKey].sameDrawingAs = earlier;
  }
  return out;
}

/**
 * @param {Object} cfg
 * @param {string} cfg.url        '' or 'off' disables
 * @param {string} cfg.cacheFile
 * @param {typeof fetch} cfg.fetchImpl
 * @param {string} cfg.userAgent
 * @param {number} [cfg.timeoutMs]
 * @param {import('../logger.js').Logger} [cfg.logger]
 * @returns {Promise<Record<string, Illustration>>}
 */
export async function loadIllustrations(cfg) {
  if (!cfg.url || cfg.url === 'off') return {};
  try {
    const res = await fetchJson(cfg.fetchImpl, cfg.url, {headers: {'user-agent': cfg.userAgent}, timeoutMs: cfg.timeoutMs});
    if (res.status !== 200 || !res.json) throw new Error(`responded ${res.status}`);
    const map = mapIllustrations(res.json, cfg.url);
    if (Object.keys(map).length === 0) throw new Error('no illustrations in the response');
    await writeJson(cfg.cacheFile, map);
    return map;
  } catch (err) {
    cfg.logger?.warn('could not refresh illustrations; using the cached copy', {error: /** @type {any} */ (err)?.message});
    return readJson(cfg.cacheFile, {});
  }
}
