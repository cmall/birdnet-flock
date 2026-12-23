/**
 * ensureAsset — the idempotent unit of generation.
 *
 * Guarantees:
 *  - generates only when a usable asset does not already exist;
 *  - never runs two generations for the same species concurrently (lock);
 *  - never overwrites a versioned file (regeneration bumps assetVersion, old
 *    versions are retained);
 *  - respects retry limits + backoff so a broken species can't loop forever;
 *  - publishes an asset only after processing + upload fully succeed.
 * @module assets/ensure
 */

import {buildBirdPrompt} from '../provider/prompt.js';
import {processBirdImage} from './process.js';
import {assetKeys} from './storage.js';
import {nextAssetVersion} from './versions.js';
import {saveSource} from './sources.js';
import {chooseAnimationProfile, getProfileConfig} from '../profiles.js';

/** @typedef {import('../types.js').BirdAsset} BirdAsset */

/** Relative render scale by profile, so a hummingbird isn't the size of a hawk. */
export function relativeScaleFor(profile) {
  const cfg = getProfileConfig(profile);
  return +((cfg.minScale + cfg.maxScale) / 2).toFixed(2);
}

/**
 * @param {Object} deps
 * @param {import('./store.js').AssetStore} deps.store
 * @param {import('./storage.js').StorageDriver} deps.storage
 * @param {import('../types.js').BirdImageProvider} deps.provider
 * @param {import('../config.js').BirdConfig} deps.config
 * @param {import('../logger.js').Logger} deps.logger
 * @param {import('../prompts/library.js').PromptLibrary} [deps.prompts]  live prompt templates; built-ins when absent
 */
export function createEnsureAsset(deps) {
  const {store, storage, provider, config, logger, prompts} = deps;

  /**
   * The prompt for a species in a style: from the library when wired in, else
   * the built-in template.
   * @param {string} styleKey
   * @param {{commonName: string, scientificName?: string, speciesKey: string}} species
   */
  async function promptFor(styleKey, species) {
    if (prompts) return prompts.render(styleKey, species);
    return buildBirdPrompt({commonName: species.commonName, scientificName: species.scientificName, styleKey});
  }

  /**
   * @param {{commonName: string, scientificName?: string, speciesKey: string}} species
   * @param {Object} [opts]
   * @param {boolean} [opts.allowGenerate=true]  false = only record intent, don't spend
   * @param {boolean} [opts.forceRegenerate=false]
   * @param {string} [opts.styleKey]  generate in a style other than the site's
   * @param {string} [opts.requestId]
   * @returns {Promise<BirdAsset>}
   */
  async function ensureAsset(species, opts = {}) {
    const allowGenerate = opts.allowGenerate ?? true;
    const styleKey = opts.styleKey ?? config.styleKey;
    const identity = {
      speciesKey: species.speciesKey,
      styleKey,
      styleVersion: config.styleVersion,
    };
    const log = logger.child({
      speciesKey: species.speciesKey,
      styleKey,
      styleVersion: config.styleVersion,
      requestId: opts.requestId,
    });

    const profile = chooseAnimationProfile(species);
    const now = new Date().toISOString();
    let record = await store.get(identity);

    // Fresh identity → create a "missing" record so the scene can show a fallback.
    if (!record) {
      record = {
        ...identity,
        commonName: species.commonName,
        scientificName: species.scientificName,
        assetVersion: 0,
        status: 'missing',
        animationProfile: profile,
        relativeScale: relativeScaleFor(profile),
        defaultFacing: 'right',
        reviewStatus: 'unreviewed',
        retryCount: 0,
        createdAt: now,
        updatedAt: now,
      };
      await store.save(record, {allowInvalidTransition: true});
    }

    // Already usable?
    const usable =
      record.status === 'ready' &&
      (!config.adminReviewRequired || record.reviewStatus === 'approved');
    if (usable && !opts.forceRegenerate) return record;

    // Whether another run is working on this species is decided by the lock
    // below, not guessed from the status field. The old check treated `queued`
    // as in flight — but `queued` is only recorded intent: the cap or gate
    // deferral further down sets it, and so does `review --regenerate`. A species
    // deferred once was therefore skipped on every later run and never generated.
    // Likewise a run killed mid-generation left `generating` behind for good;
    // acquireLock recovers stale locks, so those now retry too.

    // Respect retry backoff for failed assets.
    if (record.status === 'failed' && !opts.forceRegenerate) {
      if ((record.retryCount ?? 0) >= config.maxRetries) {
        log.warn('asset generation exhausted retries; not retrying', {retryCount: record.retryCount});
        return record;
      }
      if (record.nextRetryAt && Date.parse(record.nextRetryAt) > Date.now()) {
        log.debug('asset in retry backoff', {nextRetryAt: record.nextRetryAt});
        return record;
      }
    }

    if (!allowGenerate) {
      // Record the intent (queued) without spending, e.g. daily cap hit / review gate.
      if (record.status === 'missing') {
        record.status = 'queued';
        await store.save(record);
      }
      return record;
    }

    // Acquire the exclusive lock; if we can't, someone else is on it.
    const release = await store.acquireLock(identity);
    if (!release) {
      log.debug('could not acquire lock; another run owns it');
      return (await store.get(identity)) ?? record;
    }

    // Dry-run: record intent without spending or marking the asset failed.
    if (config.dryRun) {
      if (record.status !== 'queued') {
        record.status = 'queued';
        await store.save(record, {allowInvalidTransition: true});
      }
      log.info('dry-run: would generate asset', {assetVersion: (record.assetVersion ?? 0) + 1});
      await release();
      return record;
    }

    const pathId = {prefix: config.storagePrefix, ...identity};
    const assetVersion = await nextAssetVersion(storage, pathId, record.assetVersion ?? 0);
    try {
      // queued -> generating
      record.status = 'queued';
      await store.save(record, {allowInvalidTransition: true});
      record.status = 'generating';
      record.assetVersion = assetVersion;
      await store.save(record);
      log.info('generation started', {assetVersion});

      const {prompt, promptVersion} = await promptFor(styleKey, species);
      const gen = await provider.generateBirdImage({
        commonName: species.commonName,
        scientificName: species.scientificName,
        styleKey,
        styleVersion: config.styleVersion,
        prompt,
        requestId: opts.requestId,
      });
      if (!gen.imageBuffer) throw new Error('provider returned no image buffer');
      log.info('provider response received', {provider: gen.provider, model: gen.model});

      // generating -> processing
      record.status = 'processing';
      record.provider = gen.provider;
      record.model = gen.model;
      record.promptVersion = promptVersion;
      await store.save(record);

      const processed = await processBirdImage(gen.imageBuffer, {
        relativeScale: record.relativeScale,
        // Only ever cut a real drawing out by its key colour. If the model ignored the key,
        // any other way of finding the background can take white plumage with it, so the
        // drawing is refused and asked for again.
        backgroundStrategy: gen.provider === 'openai' ? 'chroma-key' : 'auto',
        logger: log,
      });

      // Upload immutable versioned outputs + metadata.
      const keys = assetKeys({...pathId, assetVersion});
      await saveSource(config.dataDir, identity, assetVersion, gen.imageBuffer, log);
      const [full, left, thumb] = await Promise.all([
        storage.put(keys.full, processed.full, {contentType: 'image/webp', immutable: true}),
        storage.put(keys.left, processed.left, {contentType: 'image/webp', immutable: true}),
        storage.put(keys.thumbnail, processed.thumbnail, {contentType: 'image/webp', immutable: true}),
      ]);

      record.status = 'ready';
      record.width = processed.width;
      record.height = processed.height;
      record.baseline = processed.baseline;
      record.baselineSource = 'auto';
      record.relativeScale = processed.relativeScale;
      record.processedImageUrl = full.url;
      record.sameDrawingAs = undefined; // a new drawing: poses made from the old one no longer match
      record.thumbnailUrl = thumb.url;
      record.animationProfile = profile;
      record.reviewStatus = config.adminReviewRequired ? 'unreviewed' : (record.reviewStatus ?? 'unreviewed');
      record.errorMessage = undefined;
      record.retryCount = 0;
      record.nextRetryAt = undefined;
      await store.save(record);

      await storage.put(
        keys.metadata,
        JSON.stringify({...record, backgroundStrategy: processed.backgroundStrategy, prompt}, null, 2),
        {contentType: 'application/json', immutable: true}
      );
      // ignore the "left url" var; kept for clarity / future use
      void left;

      log.info('asset ready', {assetVersion, url: full.url, baseline: processed.baseline});
      return record;
    } catch (err) {
      const message = /** @type {any} */ (err)?.message ?? String(err);
      const retryCount = (record.retryCount ?? 0) + 1;
      const backoffMs = Math.min(6 * 3600 * 1000, 5 * 60 * 1000 * 2 ** (retryCount - 1));
      record.status = 'failed';
      record.errorMessage = message.slice(0, 500);
      record.retryCount = retryCount;
      record.nextRetryAt = new Date(Date.now() + backoffMs).toISOString();
      await store.save(record, {allowInvalidTransition: true});
      log.error('generation failed', {error: message, retryCount, nextRetryAt: record.nextRetryAt});
      return record;
    } finally {
      await release();
    }
  }

  return {ensureAsset};
}
