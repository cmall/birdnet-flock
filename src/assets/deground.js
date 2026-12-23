/**
 * Take the painted ground out of drawings that are already published: the soft
 * shadow or cream oval some of them stand on. No image model is involved and
 * nothing is redrawn; it costs nothing.
 *
 * The bird itself is not touched, and it stays exactly where it was on its canvas,
 * so poses drawn from the old file (asleep, looking round) still line up. Each
 * changed drawing is published as a new version — published files are never
 * overwritten — and the record notes the old address in `sameDrawingAs`, which
 * tells the family site and `birds poses` that the poses still belong to it.
 * @module assets/deground
 */

import {assetKeys} from './storage.js';
import {nextAssetVersion} from './versions.js';
import {keyFromPublicUrl} from './rebaseline.js';
import {removeGroundFrom} from './ground.js';
import {encodeWebsiteImages} from './process.js';
import {feetBaselineOf} from './feet.js';

/**
 * @param {Object} deps
 * @param {import('../config.js').BirdConfig} deps.config
 * @param {import('./store.js').AssetStore} deps.store
 * @param {import('./storage.js').StorageDriver} deps.storage
 * @param {import('../logger.js').Logger} [deps.logger]
 * @param {{dryRun?: boolean, species?: string[], edit?: (image: Buffer) => Promise<{buffer: Buffer, found: any}>, note?: string}} [opts]
 *   edit: another touch-up to publish the same way (see mend.js); note: what to call it
 * @returns {Promise<{speciesKey: string, styleKey: string, from?: string, to?: string, baseline?: {from?: number, to?: number}, skipped?: string}[]>}
 */
export async function degroundLibrary(deps, opts = {}) {
  const {config, store, storage, logger} = deps;
  const wanted = opts.species?.length ? new Set(opts.species) : null;
  const records = await store.list({styleVersion: config.styleVersion});
  const results = [];
  for (const record of records) {
    if (record.status !== 'ready' || !record.processedImageUrl) continue;
    if (wanted && !wanted.has(record.speciesKey)) continue;
    const id = {speciesKey: record.speciesKey, styleKey: record.styleKey};
    const key = keyFromPublicUrl(config, record.processedImageUrl);
    const buf = key ? await storage.get(key) : null;
    if (!buf) { results.push({...id, skipped: 'no-image'}); continue; }
    const {buffer: png, found} = await (opts.edit ?? removeGroundFrom)(buf);
    if (!found) { results.push({...id, skipped: 'clean'}); continue; }

    const manual = record.baselineSource === 'manual';
    const baseline = manual ? record.baseline : (await feetBaselineOf(png)) ?? record.baseline;
    if (opts.dryRun) {
      results.push({...id, from: record.processedImageUrl, baseline: {from: record.baseline, to: baseline}});
      continue;
    }

    const pathId = {prefix: config.storagePrefix, styleKey: record.styleKey, styleVersion: record.styleVersion, speciesKey: record.speciesKey};
    const assetVersion = await nextAssetVersion(storage, pathId, record.assetVersion ?? 0);
    const keys = assetKeys({...pathId, assetVersion});
    const files = await encodeWebsiteImages(png);
    const [full, , thumb] = await Promise.all([
      storage.put(keys.full, files.full, {contentType: 'image/webp', immutable: true}),
      storage.put(keys.left, files.left, {contentType: 'image/webp', immutable: true}),
      storage.put(keys.thumbnail, files.thumbnail, {contentType: 'image/webp', immutable: true}),
    ]);
    const from = record.processedImageUrl;
    const oldBaseline = record.baseline;
    record.sameDrawingAs = [...new Set([...(record.sameDrawingAs ?? []), from])];
    record.assetVersion = assetVersion;
    record.processedImageUrl = full.url;
    record.thumbnailUrl = thumb.url;
    record.baseline = baseline;
    await store.save(record, {allowInvalidTransition: true});
    await storage.put(keys.metadata, JSON.stringify({...record, touchedUpFrom: from}, null, 2),
      {contentType: 'application/json', immutable: true});
    logger?.info(opts.note ?? 'ground removed', {speciesKey: record.speciesKey, styleKey: record.styleKey, assetVersion, baseline});
    results.push({...id, from, to: full.url, baseline: {from: oldBaseline, to: baseline}});
  }
  return results;
}
