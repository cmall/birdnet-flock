/**
 * The 24-hour sync workflow — the single entry point a cron job runs.
 *
 *   fetch detections → aggregate → (cost-gated) ensure assets → write manifest
 *
 * All generation cost controls (min confidence, min detections, per-day cap,
 * review gate, dry-run) are enforced here before ensureAsset ever spends money.
 * @module sync
 */

import {promises as fs} from 'node:fs';
import path from 'node:path';

import {normalizeSpeciesKey} from './species/normalize.js';
import {createDetectionSource, getRecentBirds} from './detections/index.js';
import {familySpecies} from './detections/family-feeds.js';
import {createProvider} from './provider/index.js';
import {createStorage} from './assets/storage.js';
import {createAssetStore} from './assets/store.js';
import {createEnsureAsset} from './assets/ensure.js';
import {chooseAnimationProfile} from './profiles.js';
import {buildSeed, layoutScene} from './scene/layout.js';
import {loadRuntime} from './runtime.js';
import {createSightings} from './sightings.js';
import {writePublicApi} from './api/public.js';
import {drawMissingPoses} from './poses/auto.js';

/** Read/increment a small per-day generation counter (cost cap). */
async function dailyCounter(storageDir, logger) {
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(path.resolve(storageDir), 'state', `generated-${day}.json`);
  let count = 0;
  try {
    count = JSON.parse(await fs.readFile(file, 'utf8')).count ?? 0;
  } catch {
    /* none yet */
  }
  return {
    day,
    count,
    async increment() {
      count += 1;
      await fs.mkdir(path.dirname(file), {recursive: true});
      await fs.writeFile(file, JSON.stringify({day, count}));
    },
  };
}

/**
 * @param {Object} deps
 * @param {import('./config.js').BirdConfig} deps.config
 * @param {import('./logger.js').Logger} deps.logger
 * @param {Object} [opts]
 * @param {string} [opts.requestId]
 * @returns {Promise<import('./types.js').SceneManifest>}
 */
export async function runSync(deps, opts = {}) {
  const {logger} = deps;
  // The admin site chooses the site style and the image model.
  const {config, prompts} = await loadRuntime(deps.config, logger);
  const requestId = opts.requestId ?? `sync-${Date.now()}`;
  const log = logger.child({requestId});
  log.info('sync started', {
    styleKey: config.styleKey,
    styleVersion: config.styleVersion,
    provider: config.provider,
    detector: config.detector,
    dryRun: config.dryRun,
  });
  if (config._providerFallbackReason) log.warn('provider fallback', {reason: config._providerFallbackReason});

  const source = createDetectionSource(config, log);
  const storage = createStorage(config);
  const store = createAssetStore({rootDir: config.storageDir, logger: log});
  const provider = createProvider(config, log);
  const {ensureAsset} = createEnsureAsset({store, storage, provider, config, logger: log, prompts});
  const sightings = createSightings(config.dataDir);

  // 1. detections → recent birds
  const recent = await getRecentBirds(source, config);
  log.info('aggregated recent birds', {species: recent.length});
  // Mock seeding (birds seed) must not leak sample birds into the real log.
  const seen = opts.requestId === 'seed' ? {} : await sightings.record(
    recent.map((b) => ({...b, speciesKey: normalizeSpeciesKey(b.commonName)}))
  ).catch((err) => {
    log.warn('could not update sightings log', {error: err?.message});
    return {};
  });

  // 2. ensure assets under cost controls
  const counter = await dailyCounter(config.storageDir, log);
  let budget = Math.max(0, config.maxNewPerDay - counter.count);

  /** @type {import('./types.js').SceneManifest['birds']} */
  const manifestBirds = [];

  for (const bird of recent) {
    const speciesKey = normalizeSpeciesKey(bird.commonName);
    const species = {commonName: bird.commonName, scientificName: bird.scientificName, speciesKey};
    const profile = chooseAnimationProfile(species);

    const existing = await store.get({
      speciesKey,
      styleKey: config.styleKey,
      styleVersion: config.styleVersion,
    });
    const alreadyReady = existing?.status === 'ready';

    // Cost gate: only spend on a genuinely new/eligible species when budget remains.
    const meetsConfidence =
      (bird.highestConfidence ?? 1) >= config.generateMinConfidence;
    const meetsDetections = bird.detectionCount >= config.minDetectionsToGenerate;
    const wantNew = !alreadyReady && meetsConfidence && meetsDetections;
    const allowGenerate = wantNew && budget > 0 && !config.adminReviewRequired;

    if (wantNew && !allowGenerate) {
      log.info('generation deferred (cap/gate)', {
        speciesKey,
        budget,
        meetsConfidence,
        meetsDetections,
        reviewRequired: config.adminReviewRequired,
      });
    }

    const record = await ensureAsset(species, {allowGenerate, requestId});
    if (allowGenerate && record.status === 'ready' && !alreadyReady) {
      await counter.increment();
      budget -= 1;
    }

    manifestBirds.push(manifestBird({...bird, speciesKey}, record, profile));
  }

  // 3. birds only the family's other houses have heard: drawn, but not in this scene.
  // This station's own birds went first, so they have first call on the day's cap.
  if (config.familyFeedsUrl && opts.requestId !== 'seed') {
    const done = new Set(manifestBirds.map((b) => b.speciesKey));
    const others = await familySpecies(config.familyFeedsUrl, {logger: log}).catch((err) => {
      log.warn('could not read the family feeds', {error: err?.message});
      return [];
    });
    for (const species of others) {
      if (done.has(species.speciesKey)) continue;
      const existing = await store.get({
        speciesKey: species.speciesKey,
        styleKey: config.styleKey,
        styleVersion: config.styleVersion,
      });
      if (existing?.status === 'ready' || existing?.status === 'disabled') continue;
      const allowGenerate = budget > 0 && !config.adminReviewRequired;
      const record = await ensureAsset(species, {allowGenerate, requestId});
      if (allowGenerate && record.status === 'ready') {
        await counter.increment();
        budget -= 1;
        log.info('drew a bird heard at another house', {speciesKey: species.speciesKey});
      }
    }
  }

  const manifest = composeManifest(config, manifestBirds);

  // 4. publish manifest (mutable, short-cache) at <publicBaseUrl>/recent.json
  await storage.put(`${config.storagePrefix}/recent.json`, JSON.stringify(manifest, null, 2), {
    contentType: 'application/json',
    immutable: false,
    overwrite: true,
  });
  const publish = () => writePublicApi({config, store, storage, manifest, sightings: seen, logger: log}).catch((err) => {
    log.warn('could not write public api', {error: err?.message});
    return null;
  });
  const published = await publish();
  // 5. the same birds asleep and in flight. Last, so a new bird is up while these are drawn.
  if (published && opts.requestId !== 'seed') {
    const made = await drawMissingPoses({config, store, list: published.list, logger: log}).catch((err) => {
      log.warn('could not draw poses', {error: err?.message});
      return 0;
    });
    if (made) await publish();
  }
  log.info('sync complete', {
    species: manifest.birds.length,
    scened: manifest.scene.length,
    generatedToday: counter.count,
  });

  return manifest;
}

/**
 * One manifest entry from a recent bird + its asset record.
 * @param {import('./types.js').RecentBird} bird
 * @param {import('./types.js').BirdAsset | null} record
 * @param {import('./types.js').BirdAnimationProfile} profile
 */
function manifestBird(bird, record, profile) {
  const ready = record?.status === 'ready';
  return {
    ...bird,
    assetStatus: record?.status ?? 'missing',
    assetUrl: ready ? record?.processedImageUrl : undefined,
    thumbnailUrl: ready ? record?.thumbnailUrl : undefined,
    baseline: record?.baseline,
    relativeScale: record?.relativeScale,
    animationProfile: record?.animationProfile ?? profile,
  };
}

/**
 * Lay out the scene and wrap it as a manifest.
 * @param {import('./config.js').BirdConfig} config
 * @param {import('./types.js').SceneManifest['birds']} manifestBirds
 * @param {{detectionsAt?: string}} [extra]
 * @returns {import('./types.js').SceneManifest}
 */
function composeManifest(config, manifestBirds, extra = {}) {
  const seed = buildSeed({
    styleVersion: config.styleVersion,
    speciesKeys: manifestBirds.map((b) => b.speciesKey),
  });
  const scene = layoutScene(
    manifestBirds.map((b) => ({
      speciesKey: b.speciesKey,
      commonName: b.commonName,
      animationProfile: b.animationProfile,
      assetUrl: b.assetUrl,
      relativeScale: b.relativeScale,
    })),
    {seed, maxVisible: config.maxVisibleCount}
  );

  const now = new Date().toISOString();
  return {
    generatedAt: now,
    // When the detections themselves were last fetched. A refresh (below)
    // rebuilds the manifest from the same detections with new images.
    detectionsAt: extra.detectionsAt ?? now,
    windowHours: config.lookbackHours,
    styleKey: config.styleKey,
    styleVersion: config.styleVersion,
    seed,
    birds: manifestBirds,
    scene,
  };
}

/**
 * Re-publish the website manifest and the public API from the detections the
 * last sync fetched, picking up image changes made since — a published draft,
 * a rollback, a size tweak, a new site style. Spends nothing and doesn't
 * contact the detector, so the admin site runs it after every change.
 * @param {Object} deps
 * @param {import('./config.js').BirdConfig} deps.config  raw config
 * @param {import('./logger.js').Logger} deps.logger
 */
export async function refreshOutputs(deps) {
  const {config} = await loadRuntime(deps.config, deps.logger);
  const storage = createStorage(config);
  const store = createAssetStore({rootDir: config.storageDir, logger: deps.logger});
  const sightings = await createSightings(config.dataDir).load();

  /** @type {import('./types.js').SceneManifest | null} */
  let previous = null;
  try {
    previous = JSON.parse(String((await storage.get(`${config.storagePrefix}/recent.json`)) ?? 'null'));
  } catch {
    previous = null;
  }

  let manifest = null;
  if (previous?.birds) {
    const birds = [];
    for (const b of previous.birds) {
      const record = await store.get({speciesKey: b.speciesKey, styleKey: config.styleKey, styleVersion: config.styleVersion});
      const {assetStatus, assetUrl, thumbnailUrl, baseline, relativeScale, animationProfile, ...detection} = b;
      void assetStatus; void assetUrl; void thumbnailUrl; void baseline; void relativeScale;
      birds.push(manifestBird(detection, record, animationProfile ?? chooseAnimationProfile(b)));
    }
    manifest = composeManifest(config, birds, {detectionsAt: previous.detectionsAt ?? previous.generatedAt});
    await storage.put(`${config.storagePrefix}/recent.json`, JSON.stringify(manifest, null, 2), {
      contentType: 'application/json',
      immutable: false,
      overwrite: true,
    });
  }
  await writePublicApi({config, store, storage, manifest, sightings, logger: deps.logger});
  return manifest;
}
