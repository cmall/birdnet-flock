/**
 * The bird atlas: where each bird is through the year, and a few facts about it.
 *
 * It is made once by tools/atlas/build.py and kept in ./atlas/: birds.json, and one small
 * image per bird holding 48 little maps, one for each quarter of a month. A bird's map is
 * copied into the feeds the first time a house hears it.
 * @module collector/atlas
 */

import path from 'node:path';
import {promises as fs} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {readJson} from '../util/json-file.js';

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'atlas');

/**
 * Which square of the map a place is in. The squares are 75 km across, and the square is
 * all that is ever published about where a house is.
 * @param {any} map @param {number | null} lat @param {number | null} lon
 * @returns {[number, number] | null} column and row
 */
export function mapSquare(map, lat, lon) {
  if (lat === null || lon === null) return null;
  const rad = Math.PI / 180;
  const l = (lon - map.lon0) * rad, p = lat * rad, p0 = map.lat0 * rad;
  const cos = 1 + Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l);
  if (cos < 0.2) return null; // the far side of the world
  const k = Math.sqrt(2 / cos) * map.radius;
  const col = Math.floor((k * Math.cos(p) * Math.sin(l) - map.x0) / map.cell);
  const row = Math.floor((map.y0 - k * (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(l))) / map.cell);
  return col >= 0 && row >= 0 && col < map.width && row < map.height ? [col, row] : null;
}

/** @param {{feedDir: string, publicBase: string, dir?: string, logger?: import('../logger.js').Logger}} cfg */
export async function openAtlas({feedDir, publicBase, dir = HERE, logger}) {
  /** @type {any} */
  const atlas = await readJson(path.join(dir, 'birds.json'), null);
  return {
    /** @param {number | null} lat @param {number | null} lon */
    square: (lat, lon) => (atlas ? mapSquare(atlas.map, lat, lon) : null),
    /** @param {string} slug @returns {Promise<Record<string, unknown> | null>} */
    async bird(slug) {
      const entry = atlas?.birds?.[slug];
      if (!entry) return null;
      const {where, track, ...facts} = entry;
      const from = path.join(dir, `${slug}.webp`);
      const to = path.join(feedDir, 'maps', `${slug}.webp`);
      let map = null;
      try {
        const src = await fs.stat(from);
        const dst = await fs.stat(to).catch(() => null);
        if (!dst || dst.size !== src.size) {
          await fs.mkdir(path.dirname(to), {recursive: true});
          await fs.copyFile(from, to);
        }
        const {cell, x0, y0, width, height, weeks, columns, levels} = atlas.map;
        if (track.some(Boolean)) map = {url: `${publicBase}/maps/${slug}.webp?s=${src.size}`, cell, x0, y0, width, height, weeks, columns, levels, regions: atlas.regions, where, track};
      } catch (err) {
        logger?.warn('no map for a bird in the atlas', {slug, error: /** @type {any} */ (err)?.message});
      }
      return {...facts, map};
    },
  };
}
