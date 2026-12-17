/**
 * Extra poses for the family site's birds: asleep, the two ends of a wingbeat, and
 * for owls the head turned to either side.
 *
 * They come from two places, merged per bird:
 *   - the illustration API, when its entries carry `image.poses`
 *   - a local folder, `<data>/poses/`, with a `manifest.json` and the image files.
 *     The collector copies those into the feeds so the web server can serve them.
 *
 * A bird with no poses simply stays in its perched drawing; nothing else changes.
 * @module collector/poses
 */

import path from 'node:path';
import {promises as fs} from 'node:fs';
import {readJson} from '../util/json-file.js';

const NAMES = ['asleep', 'lookLeft', 'lookRight', 'flyUp', 'flyDown'];
// Drawn in the perched drawing's own frame, so they swap in place.
const IN_FRAME = new Set(['asleep', 'lookLeft', 'lookRight']);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FILE = /^[a-z0-9][a-z0-9.-]*\.(webp|png)$/;

/**
 * @typedef {Object} Pose
 * @property {string} url
 * @property {number} [ratio]  flight poses: height / width of the trimmed drawing
 * @property {number} [bodyY]  flight poses: the body line, as a fraction of the height
 */
/** @typedef {{asleep?: Pose, lookLeft?: Pose, lookRight?: Pose, flyUp?: Pose, flyDown?: Pose}} Poses */

const fraction = (/** @type {any} */ v, /** @type {number} */ lo, /** @type {number} */ hi) => (Number.isFinite(v) && v >= lo && v <= hi ? Number(v) : undefined);

/**
 * Keep only well-formed poses from an API entry. Flight poses are only useful as
 * a pair, with their measurements; half a wingbeat is dropped.
 * @param {any} raw
 * @returns {Poses | null}
 */
export function cleanPoses(raw) {
  if (!raw || typeof raw !== 'object') return null;
  /** @type {Poses} */
  const out = {};
  for (const name of NAMES) {
    const p = raw[name];
    if (!p || typeof p.url !== 'string' || !/^(https?:\/\/|\/)/.test(p.url)) continue;
    if (IN_FRAME.has(name)) {
      /** @type {any} */ (out)[name] = {url: p.url};
      continue;
    }
    const ratio = fraction(p.ratio, 0.2, 3);
    const bodyY = fraction(p.bodyY, 0, 1);
    if (ratio === undefined || bodyY === undefined) continue;
    out[/** @type {'flyUp' | 'flyDown'} */ (name)] = {url: p.url, ratio, bodyY};
  }
  if (!out.flyUp || !out.flyDown) {
    delete out.flyUp;
    delete out.flyDown;
  }
  // Looking one way without the other would only ever follow half the room.
  if (!out.lookLeft || !out.lookRight) {
    delete out.lookLeft;
    delete out.lookRight;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Publish the poses kept in a local folder: copy each file into the feeds (when
 * it is new or has changed) and return speciesKey → poses with public URLs.
 * @param {{posesDir: string, feedDir: string, publicBase: string, logger?: import('../logger.js').Logger}} cfg
 * @returns {Promise<Record<string, {poses: Poses, source: string | null}>>}
 *   source: the perched drawing these poses were drawn from, when the manifest records it
 */
export async function publishLocalPoses({posesDir, feedDir, publicBase, logger}) {
  const manifest = await readJson(path.join(posesDir, 'manifest.json'), null);
  if (!manifest || typeof manifest !== 'object') return {};
  /** @type {Record<string, {poses: Poses, source: string | null}>} */
  const out = {};
  for (const [speciesKey, entry] of Object.entries(manifest)) {
    if (!SLUG.test(speciesKey) || !entry || typeof entry !== 'object') continue;
    /** @type {Record<string, any>} */
    const withUrls = {};
    for (const name of NAMES) {
      const p = /** @type {any} */ (entry)[name];
      // A bare file name only: nothing in the manifest can point outside the bird's own folder.
      if (!p || typeof p.file !== 'string' || !FILE.test(p.file)) continue;
      const from = path.join(posesDir, speciesKey, p.file);
      const to = path.join(feedDir, 'poses', speciesKey, p.file);
      try {
        const src = await fs.stat(from);
        const dst = await fs.stat(to).catch(() => null);
        if (!dst || dst.size !== src.size || dst.mtimeMs < src.mtimeMs) {
          await fs.mkdir(path.dirname(to), {recursive: true});
          await fs.copyFile(from, to);
        }
        // The size in the address makes browsers fetch a redrawn pose instead of a cached one.
        withUrls[name] = {...p, url: `${publicBase}/poses/${speciesKey}/${p.file}?s=${src.size}`};
      } catch (err) {
        logger?.warn('pose file missing', {speciesKey, pose: name, error: /** @type {any} */ (err)?.message});
      }
    }
    const poses = cleanPoses(withUrls);
    if (poses) out[speciesKey] = {poses, source: typeof (/** @type {any} */ (entry).source) === 'string' ? /** @type {any} */ (entry).source : null};
  }
  return out;
}
