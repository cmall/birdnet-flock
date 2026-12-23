/**
 * Drafts: generate a bird without publishing it, look at it, then publish or
 * discard. This is what the admin site's "Generate draft" does — the websites
 * never show a regenerated bird until it has been seen and accepted.
 *
 * (Automatic generation for newly detected species, in sync, still publishes
 * straight away; otherwise a new bird would never appear without a visit to
 * the admin site.)
 *
 * A draft lives in `<dataDir>/drafts/<style>/v<n>/<species>/<draftId>/` with the
 * processed images, the raw provider image and a draft.json describing it.
 * Publishing copies it into the next immutable `asset-v<n>/` folder exactly as
 * ensureAsset would, then deletes the draft.
 * @module assets/drafts
 */

import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';

import {processBirdImage} from './process.js';
import {assetKeys} from './storage.js';
import {nextAssetVersion} from './versions.js';
import {saveSource} from './sources.js';
import {relativeScaleFor} from './ensure.js';
import {chooseAnimationProfile} from '../profiles.js';
import {buildBirdPrompt} from '../provider/prompt.js';
import {readJson, writeJson} from '../util/json-file.js';

const DRAFT_ID = /^d[0-9a-z]{6,40}$/;
const SAFE_SEGMENT = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/;
const FILES = /** @type {const} */ (['bird.webp', 'bird-left.webp', 'thumbnail.webp', 'source.png']);

export class DraftError extends Error {
  /** @param {string} message @param {number} [status] */
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * @typedef {Object} Draft
 * @property {string} id
 * @property {string} speciesKey
 * @property {string} commonName
 * @property {string} [scientificName]
 * @property {string} styleKey
 * @property {number} styleVersion
 * @property {string} createdAt
 * @property {string} prompt
 * @property {number} promptVersion
 * @property {string} provider
 * @property {string} model
 * @property {number} width
 * @property {number} height
 * @property {number} baseline
 * @property {string} backgroundStrategy
 */

/**
 * @param {Object} deps
 * @param {import('../config.js').BirdConfig} deps.config
 * @param {import('./store.js').AssetStore} deps.store
 * @param {import('./storage.js').StorageDriver} deps.storage
 * @param {import('../types.js').BirdImageProvider} deps.provider
 * @param {import('../prompts/library.js').PromptLibrary} [deps.prompts]
 * @param {import('../logger.js').Logger} deps.logger
 */
export function createDrafts(deps) {
  const {config, store, storage, provider, prompts, logger} = deps;
  const root = path.join(config.dataDir, 'drafts');

  /** @param {string} styleKey @param {string} speciesKey */
  function speciesDir(styleKey, speciesKey) {
    if (!SAFE_SEGMENT.test(String(styleKey)) || !SAFE_SEGMENT.test(String(speciesKey))) {
      throw new DraftError('Unknown bird.', 404);
    }
    return path.join(root, styleKey, `v${config.styleVersion}`, speciesKey);
  }

  /** @param {string} id */
  function assertId(id) {
    if (!DRAFT_ID.test(String(id))) throw new DraftError('Unknown draft.', 404);
  }

  /** @param {string} styleKey @param {string} speciesKey @param {string} id */
  function draftDir(styleKey, speciesKey, id) {
    assertId(id);
    return path.join(speciesDir(styleKey, speciesKey), id);
  }

  /**
   * Generate a draft. Spends one image generation.
   * @param {{commonName: string, scientificName?: string, speciesKey: string}} species
   * @param {{styleKey: string, requestId?: string, provider?: import('../types.js').BirdImageProvider}} opts
   *   provider: generate with a different model than the default (trying one out)
   * @returns {Promise<Draft>}
   */
  async function create(species, opts) {
    const styleKey = opts.styleKey;
    const log = logger.child({speciesKey: species.speciesKey, styleKey, draft: true});
    if (config.dryRun) throw new DraftError('Generation is in dry-run mode (BIRD_GENERATION_DRY_RUN=true).', 409);

    const {prompt, promptVersion} = prompts
      ? await prompts.render(styleKey, species)
      : buildBirdPrompt({commonName: species.commonName, scientificName: species.scientificName, styleKey});

    const record = await store.get({speciesKey: species.speciesKey, styleKey, styleVersion: config.styleVersion});
    const profile = record?.animationProfile ?? chooseAnimationProfile(species);
    const relativeScale = record?.relativeScale ?? relativeScaleFor(profile);

    log.info('draft generation started');
    const gen = await (opts.provider ?? provider).generateBirdImage({
      commonName: species.commonName,
      scientificName: species.scientificName,
      styleKey,
      styleVersion: config.styleVersion,
      prompt,
      requestId: opts.requestId,
    });
    if (!gen.imageBuffer) throw new Error('provider returned no image buffer');
    const processed = await processBirdImage(gen.imageBuffer, {relativeScale, logger: log});

    const id = `d${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
    const dir = draftDir(styleKey, species.speciesKey, id);
    await fs.mkdir(dir, {recursive: true});
    await Promise.all([
      fs.writeFile(path.join(dir, 'bird.webp'), processed.full),
      fs.writeFile(path.join(dir, 'bird-left.webp'), processed.left),
      fs.writeFile(path.join(dir, 'thumbnail.webp'), processed.thumbnail),
      fs.writeFile(path.join(dir, 'source.png'), gen.imageBuffer),
    ]);
    /** @type {Draft} */
    const draft = {
      id,
      speciesKey: species.speciesKey,
      commonName: species.commonName,
      scientificName: species.scientificName,
      styleKey,
      styleVersion: config.styleVersion,
      createdAt: new Date().toISOString(),
      prompt,
      promptVersion,
      provider: gen.provider,
      model: gen.model,
      width: processed.width,
      height: processed.height,
      baseline: processed.baseline,
      backgroundStrategy: processed.backgroundStrategy,
    };
    await writeJson(path.join(dir, 'draft.json'), draft);
    log.info('draft ready', {id});
    return draft;
  }

  /**
   * Drafts for one species, newest first.
   * @param {string} styleKey @param {string} speciesKey
   * @returns {Promise<Draft[]>}
   */
  async function list(styleKey, speciesKey) {
    let names = [];
    try {
      names = await fs.readdir(speciesDir(styleKey, speciesKey));
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      if (!DRAFT_ID.test(name)) continue;
      const d = await readJson(path.join(speciesDir(styleKey, speciesKey), name, 'draft.json'), null);
      if (d) out.push(/** @type {Draft} */ (d));
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** Count of drafts per species for a style. @param {string} styleKey */
  async function counts(styleKey) {
    /** @type {Record<string, number>} */
    const out = {};
    if (!SAFE_SEGMENT.test(String(styleKey))) return out;
    const base = path.join(root, styleKey, `v${config.styleVersion}`);
    let species = [];
    try {
      species = await fs.readdir(base);
    } catch {
      return out;
    }
    for (const s of species) {
      const n = (await fs.readdir(path.join(base, s)).catch(() => [])).filter((x) => DRAFT_ID.test(x)).length;
      if (n) out[s] = n;
    }
    return out;
  }

  /** @param {string} styleKey @param {string} speciesKey @param {string} id */
  async function get(styleKey, speciesKey, id) {
    const d = await readJson(path.join(draftDir(styleKey, speciesKey, id), 'draft.json'), null);
    if (!d) throw new DraftError('Unknown draft.', 404);
    return /** @type {Draft} */ (d);
  }

  /**
   * Absolute path of one draft image, for the admin server to stream.
   * @param {string} styleKey @param {string} speciesKey @param {string} id @param {string} file
   */
  function filePath(styleKey, speciesKey, id, file) {
    if (!FILES.includes(/** @type {any} */ (file))) throw new DraftError('Unknown file.', 404);
    return path.join(draftDir(styleKey, speciesKey, id), file);
  }

  /**
   * Publish a draft as the species' live image.
   * @param {string} styleKey @param {string} speciesKey @param {string} id
   */
  async function publish(styleKey, speciesKey, id) {
    const draft = await get(styleKey, speciesKey, id);
    const dir = draftDir(styleKey, speciesKey, id);
    const identity = {speciesKey, styleKey, styleVersion: config.styleVersion};
    const release = await store.acquireLock(identity);
    if (!release) throw new DraftError('This bird is being generated right now. Try again in a minute.', 409);
    try {
      const now = new Date().toISOString();
      let record = await store.get(identity);
      if (!record) {
        const profile = chooseAnimationProfile(draft);
        record = {
          ...identity,
          commonName: draft.commonName,
          scientificName: draft.scientificName,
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
      }
      const pathId = {prefix: config.storagePrefix, ...identity};
      const assetVersion = await nextAssetVersion(storage, pathId, record.assetVersion ?? 0);
      const keys = assetKeys({...pathId, assetVersion});
      const [full, left, thumbnail, source] = await Promise.all(
        ['bird.webp', 'bird-left.webp', 'thumbnail.webp', 'source.png'].map((f) => fs.readFile(path.join(dir, f)))
      );
      const [fullOut, , thumbOut] = await Promise.all([
        storage.put(keys.full, /** @type {Buffer} */ (full), {contentType: 'image/webp', immutable: true}),
        storage.put(keys.left, /** @type {Buffer} */ (left), {contentType: 'image/webp', immutable: true}),
        storage.put(keys.thumbnail, /** @type {Buffer} */ (thumbnail), {contentType: 'image/webp', immutable: true}),
      ]);
      await saveSource(config.dataDir, identity, assetVersion, /** @type {Buffer} */ (source), logger);

      Object.assign(record, {
        assetVersion,
        status: 'ready',
        width: draft.width,
        height: draft.height,
        baseline: draft.baseline,
        baselineSource: 'auto',
        processedImageUrl: fullOut.url,
        sameDrawingAs: undefined, // a new drawing: poses made from the old one no longer match
        thumbnailUrl: thumbOut.url,
        provider: draft.provider,
        model: draft.model,
        promptVersion: draft.promptVersion,
        // You looked at it before publishing — that's the review.
        reviewStatus: 'approved',
        errorMessage: undefined,
        retryCount: 0,
        nextRetryAt: undefined,
      });
      await store.save(record, {allowInvalidTransition: true});
      await storage.put(
        keys.metadata,
        JSON.stringify({...record, backgroundStrategy: draft.backgroundStrategy, prompt: draft.prompt, draftId: id}, null, 2),
        {contentType: 'application/json', immutable: true}
      );
      await fs.rm(dir, {recursive: true, force: true});
      logger.info('draft published', {speciesKey, styleKey, assetVersion});
      return record;
    } finally {
      await release();
    }
  }

  /** @param {string} styleKey @param {string} speciesKey @param {string} id */
  async function discard(styleKey, speciesKey, id) {
    await get(styleKey, speciesKey, id);
    await fs.rm(draftDir(styleKey, speciesKey, id), {recursive: true, force: true});
  }

  return {create, list, counts, get, filePath, publish, discard};
}

/** @typedef {ReturnType<typeof createDrafts>} Drafts */
