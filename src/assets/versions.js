/**
 * Published asset versions. Every generation is kept under its own immutable
 * `asset-v<n>/` folder, so older versions can be listed and made live again.
 * @module assets/versions
 */

import {assetKeys} from './storage.js';

/**
 * @typedef {{prefix: string, styleKey: string, styleVersion: number, speciesKey: string}} SpeciesPath
 */

/**
 * The next free version number. The record's own counter is only a hint: a
 * rollback, or a run that died after writing files, can leave higher folders
 * on disk — and storage refuses to overwrite a versioned file, so reusing a
 * number would silently publish the old image.
 * @param {import('./storage.js').StorageDriver} storage
 * @param {SpeciesPath} id
 * @param {number} [current]
 */
export async function nextAssetVersion(storage, id, current = 0) {
  const onDisk = await listVersionNumbers(storage, id);
  let n = Math.max(current, 0, ...onDisk) + 1;
  while (await storage.exists(assetKeys({...id, assetVersion: n}).full)) n++;
  return n;
}

/**
 * @param {import('./storage.js').StorageDriver} storage
 * @param {SpeciesPath} id
 */
async function listVersionNumbers(storage, id) {
  const dir = `${id.prefix}/${id.styleKey}/v${id.styleVersion}/${id.speciesKey}`;
  if (typeof storage.list !== 'function') return [];
  return (await storage.list(dir))
    .map((name) => /^asset-v(\d+)$/.exec(name)?.[1])
    .filter(Boolean)
    .map(Number);
}

/**
 * Every published version, newest first, with its metadata.
 * @param {import('./storage.js').StorageDriver} storage
 * @param {SpeciesPath} id
 */
export async function listVersions(storage, id) {
  const numbers = (await listVersionNumbers(storage, id)).sort((a, b) => b - a);
  const out = [];
  for (const assetVersion of numbers) {
    const keys = assetKeys({...id, assetVersion});
    if (!(await storage.exists(keys.full))) continue;
    /** @type {Record<string, any>} */
    let meta = {};
    try {
      meta = JSON.parse(String((await storage.get(keys.metadata)) ?? '{}'));
    } catch {
      /* older versions may lack metadata */
    }
    out.push({
      assetVersion,
      url: storage.publicUrl(keys.full),
      thumbnailUrl: storage.publicUrl(keys.thumbnail),
      createdAt: meta.updatedAt ?? meta.createdAt,
      model: meta.model,
      promptVersion: meta.promptVersion,
      baseline: meta.baseline,
      width: meta.width,
      height: meta.height,
      backgroundStrategy: meta.backgroundStrategy,
    });
  }
  return out;
}
