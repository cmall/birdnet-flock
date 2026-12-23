/**
 * Fills see-through patches in a bird's body.
 *
 * An image model that cuts out its own background reads white plumage as background and
 * erases it: a chickadee's cheek, a woodpecker's spots, a loon's back. The page then shows
 * through the bird. What it erases is white, so the patches are painted white again.
 *
 * Only transparency the bird fully encloses is touched. The space between the legs is
 * enclosed too, but it reaches down to the feet, and that is how it is told apart. A patch
 * that opens onto the outside cannot be found this way: that bird has to be redrawn.
 *
 * A few real gaps look the same (between a raised crest and a wing, or under a heron's
 * plumes), so this is run on named birds, by someone who has looked at them.
 * @module assets/mend
 */

import path from 'node:path';
import {promises as fs} from 'node:fs';
import {readJson} from '../util/json-file.js';

const CLEAR = 128;

/**
 * @param {{data: Buffer | Uint8Array, info: {width: number, height: number}}} raw  RGBA, changed in place
 * @param {{perched?: boolean, minArea?: number}} [opts]  perched: the bird is standing, so has a gap between its legs
 * @returns {{filled: number, patches: {area: number, x: number, y: number}[]}}
 */
export function mendHoles(raw, {perched = true, minArea = 12} = {}) {
  const {data, info: {width: w, height: h}} = raw;
  const n = w * h;
  const alpha = (/** @type {number} */ i) => data[i * 4 + 3];
  const label = new Int32Array(n); // 0 unseen, 1 outside, 2+ an enclosed region
  /** @type {number[]} */
  const stack = [];
  const flood = (/** @type {number} */ start, /** @type {number} */ id) => {
    label[start] = id;
    stack.push(start);
    let area = 0, sx = 0, sy = 0, bottom = 0;
    while (stack.length) {
      const i = /** @type {number} */ (stack.pop());
      const x = i % w, y = (i - x) / w;
      area++; sx += x; sy += y; bottom = Math.max(bottom, y);
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w < n ? i + w : -1]) {
        if (j >= 0 && !label[j] && alpha(j) < CLEAR) { label[j] = id; stack.push(j); }
      }
    }
    return {area, x: Math.round(sx / area), y: Math.round(sy / area), bottom};
  };
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i - x) / w;
    if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && !label[i] && alpha(i) < CLEAR) flood(i, 1);
  }
  let top = h, feet = 0;
  for (let i = 0; i < n; i++) if (alpha(i) >= CLEAR) { const y = (i - (i % w)) / w; top = Math.min(top, y); feet = Math.max(feet, y); }
  if (feet <= top) return {filled: 0, patches: []};

  const legLine = feet - (feet - top) * 0.13;
  const fill = new Uint8Array(n);
  /** @type {{area: number, x: number, y: number}[]} */
  const patches = [];
  /** @type {Set<number>} */
  const body = new Set();
  let id = 2;
  for (let i = 0; i < n; i++) {
    if (label[i] || alpha(i) >= CLEAR) continue;
    const {bottom, ...patch} = flood(i, id);
    if (patch.area >= minArea && !(perched && bottom >= legLine)) { body.add(id); patches.push(patch); }
    id++;
  }
  // The patch and its soft rim, plus anything thinned deep inside the bird, but never
  // the soft edge of the outline or of a real gap.
  const REACH = 3;
  for (let i = 0; i < n; i++) {
    if (body.has(label[i])) { fill[i] = 1; continue; }
    if (label[i] || alpha(i) >= 250) continue;
    const x = i % w, y = (i - x) / w;
    let gap = false;
    for (let dy = -REACH; dy <= REACH && !gap; dy++) for (let dx = -REACH; dx <= REACH; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) { gap = true; break; }
      const l = label[ny * w + nx];
      if (l && !body.has(l)) { gap = true; break; }
    }
    if (!gap) fill[i] = 1;
  }
  let filled = 0;
  for (let i = 0; i < n; i++) {
    if (!fill[i]) continue;
    const p = i * 4, a = data[p + 3] / 255;
    for (let c = 0; c < 3; c++) data[p + c] = Math.round(data[p + c] * a + 252 * (1 - a));
    data[p + 3] = 255;
    filled++;
  }
  return {filled, patches: patches.sort((a, b) => b.area - a.area)};
}

/**
 * @param {Buffer} image
 * @param {{perched?: boolean}} [opts]
 * @returns {Promise<{buffer: Buffer, found: {filled: number} | null}>}  a PNG; found is null when there was nothing to fill
 */
export async function mendImage(image, opts) {
  const {default: sharp} = await import('sharp');
  const {data, info} = await sharp(image).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const {filled, patches} = mendHoles({data, info}, opts);
  if (!patches.length) return {buffer: image, found: null};
  return {buffer: await sharp(data, {raw: {width: info.width, height: info.height, channels: 4}}).png().toBuffer(), found: {filled}};
}

/**
 * Mend the poses kept in a local folder, in place. Poses are drawn from the perched bird,
 * so they have its see-through patches too.
 * @param {string} posesDir
 * @param {string[]} species
 * @param {{dryRun?: boolean}} [opts]
 * @returns {Promise<string[]>} the files changed
 */
export async function mendPoses(posesDir, species, {dryRun = false} = {}) {
  const {default: sharp} = await import('sharp');
  const manifest = (await readJson(path.join(posesDir, 'manifest.json'), {})) ?? {};
  const changed = [];
  for (const key of species) {
    for (const [pose, entry] of Object.entries(manifest[key] ?? {})) {
      if (typeof entry?.file !== 'string' || path.basename(entry.file) !== entry.file) continue;
      const file = path.join(posesDir, key, entry.file);
      const {buffer, found} = await mendImage(await fs.readFile(file), {perched: !pose.startsWith('fly')});
      if (!found) continue;
      if (!dryRun) await fs.writeFile(file, await sharp(buffer).webp({quality: 90, alphaQuality: 100}).toBuffer());
      changed.push(`${key}/${entry.file}`);
    }
  }
  return changed;
}
