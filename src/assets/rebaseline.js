/**
 * Re-detect the feet line of already-published birds from their live images —
 * no regeneration and no cost. Birds whose ground line was set by hand on the
 * admin site are left alone unless `force` is set.
 * @module assets/rebaseline
 */

import {feetBaselineOf} from './feet.js';

/**
 * Storage key of a published image from its public URL.
 * @param {import('../config.js').BirdConfig} config
 * @param {string} url
 */
export function keyFromPublicUrl(config, url) {
  const base = config.publicBaseUrl.replace(/\/+$/, '');
  if (!url.startsWith(base + '/')) return null;
  return `${config.storagePrefix}/${url.slice(base.length + 1)}`;
}

/**
 * Detect the feet line of a record's live image.
 * @param {{config: import('../config.js').BirdConfig, storage: import('./storage.js').StorageDriver}} deps
 * @param {string} url  processedImageUrl
 */
export async function detectBaselineForUrl(deps, url) {
  const key = keyFromPublicUrl(deps.config, url);
  if (!key) return null;
  const buf = await deps.storage.get(key);
  return buf ? feetBaselineOf(buf) : null;
}

/**
 * @param {Object} deps
 * @param {import('../config.js').BirdConfig} deps.config
 * @param {import('./store.js').AssetStore} deps.store
 * @param {import('./storage.js').StorageDriver} deps.storage
 * @param {import('../logger.js').Logger} [deps.logger]
 * @param {{force?: boolean, dryRun?: boolean, styleKey?: string}} [opts]
 */
export async function redetectBaselines(deps, opts = {}) {
  const records = await deps.store.list({styleKey: opts.styleKey, styleVersion: deps.config.styleVersion});
  const results = [];
  for (const r of records) {
    if (r.status !== 'ready' || !r.processedImageUrl) continue;
    if (r.baselineSource === 'manual' && !opts.force) {
      results.push({speciesKey: r.speciesKey, styleKey: r.styleKey, from: r.baseline, to: r.baseline, skipped: 'manual'});
      continue;
    }
    const to = await detectBaselineForUrl(deps, r.processedImageUrl).catch(() => null);
    if (to === null) {
      results.push({speciesKey: r.speciesKey, styleKey: r.styleKey, from: r.baseline, to: r.baseline, skipped: 'no-image'});
      continue;
    }
    const moved = Math.abs((r.baseline ?? 0) - to) >= 0.002;
    const from = r.baseline;
    if ((moved || r.baselineSource !== 'auto') && !opts.dryRun) {
      r.baseline = to;
      r.baselineSource = 'auto';
      await deps.store.save(r, {allowInvalidTransition: true});
    }
    results.push({speciesKey: r.speciesKey, styleKey: r.styleKey, from, to, unchanged: !moved});
  }
  deps.logger?.info('baselines re-detected', {
    checked: results.length,
    moved: results.filter((x) => !x.skipped && !x.unchanged).length,
    skippedManual: results.filter((x) => x.skipped === 'manual').length,
  });
  return results;
}
