/**
 * The open, read-only JSON API — static files written next to the images, so
 * a picture frame (or anything else) can read them with no server process and
 * no key. Rewritten at the end of every sync and whenever the admin site
 * changes a bird.
 *
 *   <publicBaseUrl>/api/v1/index.json            what's here
 *   <publicBaseUrl>/api/v1/recent.json           birds heard in the last window
 *   <publicBaseUrl>/api/v1/birds.json            every species the worker knows
 *   <publicBaseUrl>/api/v1/birds/<species>.json  one species, every style
 *
 * Image URLs are absolute (BIRD_PUBLIC_SITE_URL) so off-site clients can use
 * them directly. The site's nginx must send `Access-Control-Allow-Origin: *`
 * for /bird-assets/ for browser clients.
 * @module api/public
 */

import path from 'node:path';
import {publishLocalPoses} from '../collector/poses.js';
import {posesDirFor} from '../poses/auto.js';

export const API_VERSION = 1;

/**
 * @param {import('../config.js').BirdConfig} config
 * @param {string | undefined} url
 */
function absolute(config, url) {
  if (!url) return undefined;
  return /^https?:\/\//.test(url) ? url : `${config.publicSiteUrl}${url}`;
}

/**
 * The public shape of one style's image for a bird.
 * @param {import('../config.js').BirdConfig} config
 * @param {import('../types.js').BirdAsset} record
 */
export function publicImage(config, record) {
  if (record.status !== 'ready' || !record.processedImageUrl) return null;
  return {
    style: record.styleKey,
    version: record.assetVersion,
    url: absolute(config, record.processedImageUrl),
    leftUrl: absolute(config, record.processedImageUrl.replace(/\/bird\.webp$/, '/bird-left.webp')),
    thumbnailUrl: absolute(config, record.thumbnailUrl),
    // Earlier files of this same drawing (it was touched up, not redrawn): anything
    // made to match one of them, such as extra poses, still matches this one.
    ...(record.sameDrawingAs?.length ? {sameDrawingAs: record.sameDrawingAs.map((u) => absolute(config, u))} : {}),
    width: record.width,
    height: record.height,
    facing: record.defaultFacing ?? 'right',
    // Where the feet sit, as a fraction of the image height from the top —
    // line this up with your ground line.
    baseline: record.baseline,
    // Size relative to an average songbird (1 = typical; owls ~1.3, wrens ~0.6).
    relativeScale: record.relativeScale,
    updatedAt: record.updatedAt,
  };
}

/**
 * Write every API file.
 * @param {Object} deps
 * @param {import('../config.js').BirdConfig} deps.config  effective config (site style applied)
 * @param {import('../assets/store.js').AssetStore} deps.store
 * @param {import('../assets/storage.js').StorageDriver} deps.storage
 * @param {import('../types.js').SceneManifest | null} deps.manifest
 * @param {Record<string, import('../sightings.js').Sighting>} deps.sightings
 * @param {import('../logger.js').Logger} [deps.logger]
 */
export async function writePublicApi(deps) {
  const {config, store, storage, manifest, sightings} = deps;
  const base = `${config.storagePrefix}/api/v${API_VERSION}`;
  const generatedAt = new Date().toISOString();
  const site = config.styleKey;

  const records = await store.list({styleVersion: config.styleVersion});
  /** @type {Map<string, import('../types.js').BirdAsset[]>} */
  const bySpecies = new Map();
  for (const r of records) {
    if (!bySpecies.has(r.speciesKey)) bySpecies.set(r.speciesKey, []);
    bySpecies.get(r.speciesKey)?.push(r);
  }
  const keys = new Set([...bySpecies.keys(), ...Object.keys(sightings)]);

  // Extra poses this generator has drawn, copied next to the drawings.
  const poses = await publishLocalPoses({
    posesDir: posesDirFor(config),
    feedDir: path.join(path.resolve(config.storageDir), config.storagePrefix),
    publicBase: absolute(config, config.publicBaseUrl.replace(/\/+$/, '')) ?? '',
    logger: deps.logger,
  });

  const birds = [...keys].map((speciesKey) => {
    const recs = bySpecies.get(speciesKey) ?? [];
    const seen = sightings[speciesKey];
    const any = recs.find((r) => r.styleKey === site) ?? recs[0];
    /** @type {Record<string, ReturnType<typeof publicImage> & {poses?: import('../collector/poses.js').Poses}>} */
    const styles = {};
    for (const r of recs) {
      const img = publicImage(config, r);
      if (!img) continue;
      // Only on the drawing they were made from.
      const extra = poses[speciesKey];
      const fits = extra && (extra.source === img.url || img.sameDrawingAs?.includes(extra.source));
      styles[r.styleKey] = fits ? {...img, poses: extra.poses} : img;
    }
    return {
      speciesKey,
      commonName: seen?.commonName ?? any?.commonName ?? speciesKey,
      scientificName: seen?.scientificName ?? any?.scientificName,
      firstSeenAt: seen?.firstSeenAt,
      lastSeenAt: seen?.lastSeenAt,
      image: styles[site] ?? null,
      styles,
      detailUrl: absolute(config, `${config.publicBaseUrl.replace(/\/+$/, '')}/api/v${API_VERSION}/birds/${speciesKey}.json`),
    };
  });
  birds.sort((a, b) =>
    (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? '') || a.commonName.localeCompare(b.commonName)
  );
  const byKey = new Map(birds.map((b) => [b.speciesKey, b]));

  const recent = (manifest?.birds ?? []).map((b) => ({
    speciesKey: b.speciesKey,
    commonName: b.commonName,
    scientificName: b.scientificName,
    detectionCount: b.detectionCount,
    firstDetectedAt: b.firstDetectedAt,
    lastDetectedAt: b.lastDetectedAt,
    highestConfidence: b.highestConfidence,
    image: byKey.get(b.speciesKey)?.image ?? null,
    detailUrl: byKey.get(b.speciesKey)?.detailUrl,
  }));

  const put = (key, value) =>
    storage.put(key, JSON.stringify(value, null, 2), {contentType: 'application/json', immutable: false, overwrite: true});

  const root = absolute(config, `${config.publicBaseUrl.replace(/\/+$/, '')}/api/v${API_VERSION}`);
  await put(`${base}/recent.json`, {
    apiVersion: API_VERSION,
    generatedAt,
    detectionsUpdatedAt: manifest?.detectionsAt ?? manifest?.generatedAt,
    windowHours: manifest?.windowHours ?? config.lookbackHours,
    style: site,
    count: recent.length,
    birds: recent,
  });
  await put(`${base}/birds.json`, {
    apiVersion: API_VERSION,
    generatedAt,
    style: site,
    count: birds.length,
    withImage: birds.filter((b) => b.image).length,
    birds,
  });
  for (const b of birds) {
    await put(`${base}/birds/${b.speciesKey}.json`, {apiVersion: API_VERSION, generatedAt, style: site, ...b});
  }
  await put(`${base}/index.json`, {
    name: config.siteName ?? 'birdnet-flock',
    apiVersion: API_VERSION,
    generatedAt,
    description:
      'Birds heard by a BirdNET-Pi station, with an illustration of each. Static JSON, no key. ' +
      '`image` is the illustration in the style the website uses; `styles` has every style generated for that bird.',
    style: site,
    endpoints: {
      recent: `${root}/recent.json`,
      birds: `${root}/birds.json`,
      bird: `${root}/birds/{speciesKey}.json`,
    },
  });
  deps.logger?.info('public api written', {birds: birds.length, recent: recent.length});
  return {birds: birds.length, recent: recent.length, list: {birds}};
}
