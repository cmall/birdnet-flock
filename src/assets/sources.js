/**
 * Raw provider images, kept so a bird can be reprocessed (e.g. after a
 * background-removal fix) without paying to generate it again. Worker-private:
 * stored under the data directory, never in the webroot.
 * @module assets/sources
 */

import {promises as fs} from 'node:fs';
import path from 'node:path';

/**
 * @param {string} dataDir
 * @param {{styleKey: string, styleVersion: number, speciesKey: string}} id
 * @param {number} assetVersion
 */
export function sourcePath(dataDir, id, assetVersion) {
  return path.join(dataDir, 'sources', id.styleKey, `v${id.styleVersion}`, id.speciesKey, `asset-v${assetVersion}.png`);
}

/**
 * @param {string | undefined} dataDir
 * @param {{styleKey: string, styleVersion: number, speciesKey: string}} id
 * @param {number} assetVersion
 * @param {Buffer} buffer
 * @param {import('../logger.js').Logger} [logger]
 */
export async function saveSource(dataDir, id, assetVersion, buffer, logger) {
  if (!dataDir || !buffer) return;
  try {
    const file = sourcePath(dataDir, id, assetVersion);
    await fs.mkdir(path.dirname(file), {recursive: true});
    await fs.writeFile(file, buffer);
  } catch (err) {
    // Never fail a publish over the archive copy.
    logger?.warn('could not keep source image', {error: /** @type {any} */ (err)?.message});
  }
}
