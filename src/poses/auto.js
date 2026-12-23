/**
 * Draws the extra poses (asleep, flying, an owl's turned head) as part of `birds sync`,
 * so a new bird gets them minutes after its first drawing. On with BIRD_GENERATION_POSES.
 *
 * This runs unattended every few minutes and every picture costs money, so:
 *   - birds that already have poses, here or on the family site, are left alone;
 *   - a bird is tried at most MAX_TRIES times per drawing, RETRY_MS apart, and a try is
 *     written down before it starts, so a crash cannot repeat it for ever;
 *   - at most BIRD_GENERATION_MAX_NEW_PER_DAY birds are tried in a day;
 *   - one run at a time.
 * @module poses/auto
 */

import path from 'node:path';
import {readJson, writeJson} from '../util/json-file.js';
import {posesFor, runPoses} from './generate.js';

const MAX_TRIES = 3;
const RETRY_MS = 60 * 60 * 1000;

/** @param {import('../config.js').BirdConfig} config */
export const posesDirFor = (config) => path.resolve(config.dataDir, process.env.BIRD_POSES_DIR || 'poses');

/**
 * @param {Object} o
 * @param {import('../config.js').BirdConfig} o.config
 * @param {import('../assets/store.js').AssetStore} o.store
 * @param {any} o.list  the public birds.json, with absolute image addresses
 * @param {import('../logger.js').Logger} o.logger
 * @param {typeof fetch} [o.fetchImpl]
 * @param {typeof import('./generate.js').redraw} [o.redrawImpl]  for tests
 * @param {Date} [o.now]
 * @returns {Promise<number>} how many pictures were made
 */
export async function drawMissingPoses({config, store, list, logger, fetchImpl = fetch, redrawImpl, now = new Date()}) {
  if (!config.drawPoses || config.dryRun || !config.apiKey) return 0;
  const posesDir = posesDirFor(config);
  const manifest = (await readJson(path.join(posesDir, 'manifest.json'), {})) ?? {};

  // Poses drawn before this was automatic live with the family site, not here.
  /** @type {Record<string, any>} */
  let onSite = {};
  if (config.familyFeedsUrl) {
    try {
      const res = await fetchImpl(`${config.familyFeedsUrl.replace(/\/+$/, '')}/illustrations.json`, {signal: AbortSignal.timeout(15000)});
      if (!res.ok) throw new Error(`responded ${res.status}`);
      onSite = (await res.json()).illustrations ?? {};
    } catch (err) {
      logger.warn('could not see which poses the family site has; drawing none this time', {error: /** @type {any} */ (err)?.message});
      return 0;
    }
  }

  const birds = (list.birds ?? []).filter((/** @type {any} */ b) => {
    const url = b.image?.url;
    if (!/^https?:\/\//.test(url ?? '')) return false;
    const need = posesFor(b.commonName);
    const mine = manifest[b.speciesKey];
    const current = mine && (mine.source === url || b.image.sameDrawingAs?.includes(mine.source));
    if (current && need.every((p) => mine[p])) return false;
    if (!config.familyFeedsUrl) return true;
    // The site has not caught up with this drawing yet: it may have poses that match it. Next run.
    const site = onSite[b.speciesKey];
    if (site?.kind === 'generated' && (site.url !== url || String(site.sameDrawingAs ?? '') !== String(b.image.sameDrawingAs ?? ''))) return false;
    return !need.every((p) => site?.poses?.[p]);
  });
  if (!birds.length) return 0;

  const release = await store.acquireLock({speciesKey: 'all-birds', styleKey: 'poses', styleVersion: config.styleVersion});
  if (!release) return 0;
  try {
    const file = path.join(config.dataDir, 'pose-tries.json');
    /** @type {Record<string, {source: string, at: string[]}>} */
    const tries = (await readJson(file, {})) ?? {};
    const day = now.toISOString().slice(0, 10);
    let left = config.maxNewPerDay - Object.values(tries).reduce((n, t) => n + t.at.filter((a) => a.startsWith(day)).length, 0);
    let made = 0;
    for (const b of birds) {
      if (left <= 0) {
        logger.info('poses deferred (daily cap)', {speciesKey: b.speciesKey});
        continue;
      }
      const url = b.image.url;
      const before = tries[b.speciesKey]?.source === url ? tries[b.speciesKey] : {source: url, at: []};
      if (before.at.length >= MAX_TRIES) continue;
      if (before.at.length && now.getTime() - Date.parse(before.at[before.at.length - 1]) < RETRY_MS) continue;
      tries[b.speciesKey] = {source: url, at: [...before.at, now.toISOString()]};
      await writeJson(file, tries);
      left -= 1;
      const out = await runPoses(
        {config, cc: {illustrationsUrl: url, posesDir}, list, logger, fetchImpl, ...(redrawImpl ? {redrawImpl} : {})},
        {species: [b.speciesKey], parallel: 1}
      );
      made += out.made;
      logger.info('drew poses', {speciesKey: b.speciesKey, made: out.made, wanted: out.images, leftOut: out.skipped});
      // The lock counts as abandoned after ten minutes; leave the rest for the next run.
      if (Date.now() - now.getTime() > 5 * 60 * 1000) break;
    }
    return made;
  } finally {
    await release();
  }
}
