/**
 * The bird admin website: check every bird, generate drafts and publish or
 * discard them, roll back to older versions, tune size and ground line, edit
 * per-species notes, and manage the prompt templates for each illustration
 * style.
 *
 * Plain node:http, no framework and no new dependencies. It listens on
 * localhost only (BIRD_ADMIN_HOST / BIRD_ADMIN_PORT); CloudPanel's reverse
 * proxy puts it on the web with HTTPS. See ADMIN.md.
 *
 * Everything except the login call needs a valid session cookie. State-changing
 * requests must also send `X-Birds-Admin: 1`, which a cross-site form or
 * image tag cannot do — together with SameSite=Strict that is the CSRF guard.
 * @module admin/server
 */

import http from 'node:http';
import {promises as fs, createReadStream} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';

import {effectiveConfig, STYLE_KEY_PATTERN} from '../src/config.js';
import {createSettings, assertModel, assertQuality, IMAGE_QUALITIES, SettingsError} from '../src/settings.js';
import {listOpenAIImageModels} from '../src/provider/openai.js';
import {createPromptLibrary, LibraryError} from '../src/prompts/library.js';
import {createAssetStore} from '../src/assets/store.js';
import {createStorage} from '../src/assets/storage.js';
import {createProvider} from '../src/provider/index.js';
import {createDrafts, DraftError} from '../src/assets/drafts.js';
import {listVersions} from '../src/assets/versions.js';
import {detectBaselineForUrl, redetectBaselines} from '../src/assets/rebaseline.js';
import {createSightings} from '../src/sightings.js';
import {runSync, refreshOutputs} from '../src/sync.js';
import {normalizeSpecies, normalizeSpeciesKey} from '../src/species/normalize.js';
import {ANIMATION_PROFILES} from '../src/profiles.js';
import {TEMPLATE_PLACEHOLDERS, FIXED_BACKGROUND_BLOCK} from '../src/provider/prompt.js';
import {COOKIE_NAME, createAuth, createLoginThrottle, parseCookies} from './auth.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const SPECIES_KEY = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/;
const MAX_BODY = 64 * 1024;
const MAX_CONCURRENT_GENERATIONS = 2;

const MIME = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
});

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

export class HttpError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Build the request handler (exported separately so tests can drive it).
 * @param {{config: import('../src/config.js').BirdConfig, logger: import('../src/logger.js').Logger, provider?: import('../src/types.js').BirdImageProvider}} deps
 */
export async function createAdminApp(deps) {
  const {config, logger} = deps;
  const log = logger.child({component: 'admin'});
  const auth = await createAuth({
    password: config.adminPassword ?? '',
    secret: config.adminSessionSecret,
    dataDir: config.dataDir,
    sessionDays: config.adminSessionDays,
  });
  const throttle = createLoginThrottle();
  const prompts = createPromptLibrary({dataDir: config.dataDir, defaultStyle: config.styleKey, logger: log});
  const store = createAssetStore({rootDir: config.storageDir, logger: log});
  const storage = createStorage(config);
  const settings = createSettings(config.dataDir);
  // Built per generation, so a model chosen on the Settings page (or for one
  // draft) is used without restarting the admin server.
  /** @param {import('../src/config.js').BirdConfig} cfg */
  const providerFor = (cfg) => deps.provider ?? createProvider(cfg, log);
  const drafts = createDrafts({config, store, storage, provider: providerFor(config), prompts, logger: log});
  const sightings = createSightings(config.dataDir);

  /** @type {{at: number, models: Array<{id: string, created?: number}>, error?: string} | null} */
  let modelCache = null;

  /* ---------------------------------------------------------------- jobs -- */

  /**
   * @typedef {{id: string, type: 'draft'|'sync', status: 'running'|'done'|'failed', speciesKey?: string, styleKey?: string, label: string, startedAt: string, finishedAt?: string, error?: string, result?: any}} Job
   */
  /** @type {Map<string, Job>} */
  const jobs = new Map();
  let running = 0;

  /**
   * @param {Omit<Job, 'id'|'status'|'startedAt'>} meta
   * @param {() => Promise<any>} work
   */
  function startJob(meta, work) {
    const id = `j${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
    /** @type {Job} */
    const job = {...meta, id, status: 'running', startedAt: new Date().toISOString()};
    jobs.set(id, job);
    running++;
    work()
      .then((result) => {
        job.status = 'done';
        job.result = result;
      })
      .catch((err) => {
        job.status = 'failed';
        job.error = String(err?.message ?? err).slice(0, 500);
        log.warn('admin job failed', {job: job.label, error: job.error});
      })
      .finally(() => {
        running--;
        job.finishedAt = new Date().toISOString();
        // keep the last 50 jobs
        const old = [...jobs.keys()].slice(0, Math.max(0, jobs.size - 50));
        for (const k of old) jobs.delete(k);
      });
    return job;
  }
  const activeJob = (/** @type {(j: Job) => boolean} */ match) =>
    [...jobs.values()].find((j) => j.status === 'running' && match(j));

  /* ------------------------------------------------------------- helpers -- */

  const site = async () => effectiveConfig(config, await prompts.load(), await settings.load());
  const refresh = () =>
    refreshOutputs({config, logger: log}).catch((err) => log.warn('refresh failed', {error: err?.message}));

  /** @param {string | null | undefined} key */
  function speciesKeyParam(key) {
    if (!key || !SPECIES_KEY.test(key)) throw new HttpError(404, 'Unknown bird.');
    return key;
  }
  /** @param {string | null | undefined} key */
  async function styleParam(key) {
    const data = await prompts.load();
    const k = key || data.activeStyle;
    if (!STYLE_KEY_PATTERN.test(k) || !data.styles[k]) throw new HttpError(404, `No style called "${k}".`);
    return k;
  }
  /** @param {string} speciesKey @param {string} styleKey */
  const recordId = (speciesKey, styleKey) => ({speciesKey, styleKey, styleVersion: config.styleVersion});

  async function readManifest() {
    try {
      return JSON.parse(String((await storage.get(`${config.storagePrefix}/recent.json`)) ?? 'null'));
    } catch {
      return null;
    }
  }

  /**
   * Who a species is (names), from any record, the sightings log, a draft, or the request.
   * @param {string} speciesKey
   * @param {{commonName?: string, scientificName?: string}} [hint]
   * @param {string} [styleKey]  also look at this style's drafts (a bird added by name)
   */
  async function resolveSpecies(speciesKey, hint = {}, styleKey) {
    const all = await store.list({styleVersion: config.styleVersion});
    const rec = all.find((r) => r.speciesKey === speciesKey);
    const seen = (await sightings.load())[speciesKey];
    const draft = !rec && !seen && styleKey ? (await drafts.list(styleKey, speciesKey))[0] : undefined;
    hint = {commonName: draft?.commonName ?? hint.commonName, scientificName: draft?.scientificName ?? hint.scientificName};
    const commonName = rec?.commonName ?? seen?.commonName ?? hint.commonName;
    if (!commonName) throw new HttpError(404, 'Unknown bird. Add it with its common name first.');
    const s = normalizeSpecies({commonName, scientificName: rec?.scientificName ?? seen?.scientificName ?? hint.scientificName});
    return {...s, speciesKey};
  }

  /** Public-safe shape of a record for the UI. @param {any} r */
  const view = (r) =>
    r && {
      speciesKey: r.speciesKey,
      commonName: r.commonName,
      scientificName: r.scientificName,
      styleKey: r.styleKey,
      status: r.status,
      assetVersion: r.assetVersion,
      imageUrl: r.status === 'ready' ? r.processedImageUrl : undefined,
      thumbnailUrl: r.status === 'ready' ? r.thumbnailUrl : undefined,
      baseline: r.baseline,
      baselineSource: r.baselineSource,
      relativeScale: r.relativeScale,
      animationProfile: r.animationProfile,
      defaultFacing: r.defaultFacing,
      reviewStatus: r.reviewStatus,
      errorMessage: r.errorMessage,
      model: r.model,
      promptVersion: r.promptVersion,
      updatedAt: r.updatedAt,
      createdAt: r.createdAt,
    };

  /* -------------------------------------------------------------- routes -- */

  /**
   * @typedef {{req: http.IncomingMessage, res: http.ServerResponse, url: URL, params: string[], body: any}} Ctx
   * @type {Array<[string, RegExp, (c: Ctx) => Promise<any>]>}
   */
  const routes = [
    ['GET', /^\/api\/overview$/, async () => {
      const cfg = await site();
      const manifest = await readManifest();
      return {
        siteStyle: cfg.styleKey,
        styles: await prompts.listStyles(),
        provider: cfg.provider,
        model: cfg.model,
        quality: cfg.imageQuality,
        dryRun: cfg.dryRun,
        maxNewPerDay: cfg.maxNewPerDay,
        lastSync: manifest?.detectionsAt ?? manifest?.generatedAt ?? null,
        lastRefresh: manifest?.generatedAt ?? null,
        recentCount: manifest?.birds?.length ?? 0,
        publicApi: `${cfg.publicSiteUrl}${cfg.publicBaseUrl.replace(/\/+$/, '')}/api/v1/index.json`,
        profiles: Object.keys(ANIMATION_PROFILES),
        placeholders: TEMPLATE_PLACEHOLDERS,
        fixedBackground: FIXED_BACKGROUND_BLOCK,
        jobs: [...jobs.values()].reverse(),
      };
    }],

    ['GET', /^\/api\/jobs$/, async () => ({jobs: [...jobs.values()].reverse()})],

    ['GET', /^\/api\/birds$/, async ({url}) => {
      const styleKey = await styleParam(url.searchParams.get('style'));
      const all = await store.list({styleVersion: config.styleVersion});
      const seen = await sightings.load();
      const manifest = await readManifest();
      const recent = new Set((manifest?.birds ?? []).map((/** @type {any} */ b) => b.speciesKey));
      const draftCounts = await drafts.counts(styleKey);
      /** @type {Map<string, any>} */
      const birds = new Map();
      for (const r of all) {
        const existing = birds.get(r.speciesKey);
        if (r.styleKey === styleKey) birds.set(r.speciesKey, {...view(r)});
        else if (!existing) birds.set(r.speciesKey, {speciesKey: r.speciesKey, commonName: r.commonName, scientificName: r.scientificName, status: 'missing'});
      }
      for (const s of Object.values(seen)) {
        if (!birds.has(s.speciesKey)) birds.set(s.speciesKey, {speciesKey: s.speciesKey, commonName: s.commonName, scientificName: s.scientificName, status: 'missing'});
      }
      for (const key of Object.keys(draftCounts)) {
        if (!birds.has(key)) {
          const d = (await drafts.list(styleKey, key))[0];
          if (d) birds.set(key, {speciesKey: key, commonName: d.commonName, scientificName: d.scientificName, status: 'missing'});
        }
      }
      const list = [...birds.values()].map((b) => ({
        ...b,
        styleKey,
        lastSeenAt: seen[b.speciesKey]?.lastSeenAt,
        firstSeenAt: seen[b.speciesKey]?.firstSeenAt,
        inRecent: recent.has(b.speciesKey),
        draftCount: draftCounts[b.speciesKey] ?? 0,
        generating: Boolean(activeJob((j) => j.type === 'draft' && j.speciesKey === b.speciesKey && j.styleKey === styleKey)),
      }));
      list.sort((a, b) => a.commonName.localeCompare(b.commonName));
      return {styleKey, birds: list};
    }],

    ['GET', /^\/api\/birds\/([^/]+)$/, async ({url, params}) => {
      const speciesKey = speciesKeyParam(params[0]);
      const styleKey = await styleParam(url.searchParams.get('style'));
      const species = await resolveSpecies(speciesKey, {}, styleKey);
      const record = await store.get(recordId(speciesKey, styleKey));
      const all = (await store.list({styleVersion: config.styleVersion})).filter((r) => r.speciesKey === speciesKey);
      const seen = (await sightings.load())[speciesKey];
      const manifest = await readManifest();
      const inRecent = (manifest?.birds ?? []).find((/** @type {any} */ b) => b.speciesKey === speciesKey);
      return {
        species,
        styleKey,
        record: view(record),
        versions: await listVersions(storage, {prefix: config.storagePrefix, ...recordId(speciesKey, styleKey)}),
        drafts: (await drafts.list(styleKey, speciesKey)).map((d) => ({
          ...d,
          imageUrl: `/drafts/${styleKey}/${speciesKey}/${d.id}/bird.webp`,
          sourceUrl: `/drafts/${styleKey}/${speciesKey}/${d.id}/source.png`,
        })),
        otherStyles: all.filter((r) => r.styleKey !== styleKey && r.status === 'ready').map(view),
        notes: await prompts.getNotes(speciesKey),
        prompt: (await prompts.render(styleKey, species)).prompt,
        sighting: seen ?? null,
        recent: inRecent
          ? {detectionCount: inRecent.detectionCount, lastDetectedAt: inRecent.lastDetectedAt, highestConfidence: inRecent.highestConfidence}
          : null,
        generating: activeJob((j) => j.type === 'draft' && j.speciesKey === speciesKey && j.styleKey === styleKey) ?? null,
      };
    }],

    // Size, ground line, motion profile, facing.
    ['PATCH', /^\/api\/birds\/([^/]+)$/, async ({url, params, body}) => {
      const speciesKey = speciesKeyParam(params[0]);
      const styleKey = await styleParam(url.searchParams.get('style'));
      const record = await store.get(recordId(speciesKey, styleKey));
      if (!record) throw new HttpError(404, 'This bird has no image in this style yet — generate and publish one first.');
      if (body.relativeScale !== undefined) {
        const v = Number(body.relativeScale);
        if (!(v >= 0.2 && v <= 3)) throw new HttpError(400, 'Size must be between 0.2 and 3.');
        record.relativeScale = +v.toFixed(3);
      }
      if (body.baseline === 'auto') {
        const v = record.processedImageUrl ? await detectBaselineForUrl({config, storage}, record.processedImageUrl) : null;
        if (v === null) throw new HttpError(409, 'Couldn’t read this bird’s image to find its feet.');
        record.baseline = v;
        record.baselineSource = 'auto';
      } else if (body.baseline !== undefined) {
        const v = Number(body.baseline);
        if (!(v >= 0.3 && v <= 1)) throw new HttpError(400, 'Ground line must be between 0.3 and 1.');
        record.baseline = +v.toFixed(3);
        record.baselineSource = 'manual';
      }
      if (body.animationProfile !== undefined) {
        if (!Object.hasOwn(ANIMATION_PROFILES, body.animationProfile)) throw new HttpError(400, 'Unknown motion profile.');
        record.animationProfile = body.animationProfile;
      }
      if (body.defaultFacing !== undefined) {
        if (!['left', 'right'].includes(body.defaultFacing)) throw new HttpError(400, 'Facing must be left or right.');
        record.defaultFacing = body.defaultFacing;
      }
      if (body.reviewStatus !== undefined) {
        if (!['unreviewed', 'approved'].includes(body.reviewStatus)) throw new HttpError(400, 'Unknown review status.');
        record.reviewStatus = body.reviewStatus;
      }
      await store.save(record, {allowInvalidTransition: true});
      await refresh();
      return {record: view(record)};
    }],

    // Where the feet are in the live image, detected fresh (doesn't save).
    ['GET', /^\/api\/birds\/([^/]+)\/feet$/, async ({url, params}) => {
      const speciesKey = speciesKeyParam(params[0]);
      const styleKey = await styleParam(url.searchParams.get('style'));
      const record = await store.get(recordId(speciesKey, styleKey));
      if (!record?.processedImageUrl) throw new HttpError(404, 'This bird has no live image in this style.');
      const baseline = await detectBaselineForUrl({config, storage}, record.processedImageUrl);
      if (baseline === null) throw new HttpError(409, 'Couldn’t read this bird’s image to find its feet.');
      return {baseline};
    }],

    // Re-detect the ground line of every live bird (all styles). Free.
    ['POST', /^\/api\/rebaseline$/, async ({body}) => {
      const results = await redetectBaselines({config, store, storage, logger: log}, {force: Boolean(body.force)});
      await refresh();
      return {
        checked: results.length,
        changed: results.filter((r) => !r.skipped && !r.unchanged).length,
        keptManual: results.filter((r) => r.skipped === 'manual').length,
        results,
      };
    }],

    ['PUT', /^\/api\/birds\/([^/]+)\/notes$/, async ({params, body}) => {
      const speciesKey = speciesKeyParam(params[0]);
      return {notes: await prompts.setNotes(speciesKey, String(body.notes ?? ''))};
    }],

    // Generate a draft (also how a bird that's never been heard is added).
    ['POST', /^\/api\/birds\/([^/]+)\/drafts$/, async ({params, body}) => {
      let speciesKey = speciesKeyParam(params[0]);
      const styleKey = await styleParam(body.style);
      if (speciesKey === 'new') {
        if (!body.commonName) throw new HttpError(400, 'Give the bird’s common name.');
        speciesKey = normalizeSpeciesKey(String(body.commonName));
      }
      const species = await resolveSpecies(speciesKey, {commonName: body.commonName, scientificName: body.scientificName});
      if (activeJob((j) => j.type === 'draft' && j.speciesKey === speciesKey && j.styleKey === styleKey)) {
        throw new HttpError(409, 'A draft for this bird is already being generated.');
      }
      if (running >= MAX_CONCURRENT_GENERATIONS) throw new HttpError(429, 'Two generations are already running — wait for one to finish.');
      if (config.dryRun) throw new HttpError(409, 'Generation is off (BIRD_GENERATION_DRY_RUN=true in the worker .env).');
      // Default model from Settings, or a one-off override to try another.
      const base = await site();
      const cfg = Object.freeze({
        ...base,
        model: body.model ? assertModel(String(body.model)) : base.model,
        imageQuality: body.quality ? assertQuality(String(body.quality)) : base.imageQuality,
      });
      const job = startJob(
        {type: 'draft', speciesKey, styleKey, label: `Draft: ${species.commonName} (${styleKey}, ${cfg.model})`},
        async () => {
          const d = await drafts.create(species, {styleKey, requestId: `admin-${Date.now()}`, provider: providerFor(cfg)});
          return {draftId: d.id};
        }
      );
      return {job, speciesKey};
    }],

    ['POST', /^\/api\/birds\/([^/]+)\/drafts\/([^/]+)\/publish$/, async ({url, params}) => {
      const speciesKey = speciesKeyParam(params[0]);
      const styleKey = await styleParam(url.searchParams.get('style'));
      const record = await drafts.publish(styleKey, speciesKey, String(params[1]));
      await refresh();
      return {record: view(record)};
    }],

    ['DELETE', /^\/api\/birds\/([^/]+)\/drafts\/([^/]+)$/, async ({url, params}) => {
      const speciesKey = speciesKeyParam(params[0]);
      const styleKey = await styleParam(url.searchParams.get('style'));
      await drafts.discard(styleKey, speciesKey, String(params[1]));
      return {ok: true};
    }],

    // Make an older published version live again.
    ['POST', /^\/api\/birds\/([^/]+)\/versions\/(\d+)\/live$/, async ({url, params}) => {
      const speciesKey = speciesKeyParam(params[0]);
      const styleKey = await styleParam(url.searchParams.get('style'));
      const version = Number(params[1]);
      const id = recordId(speciesKey, styleKey);
      const versions = await listVersions(storage, {prefix: config.storagePrefix, ...id});
      const v = versions.find((x) => x.assetVersion === version);
      if (!v) throw new HttpError(404, `No version ${version}.`);
      const release = await store.acquireLock(id);
      if (!release) throw new HttpError(409, 'This bird is being generated right now. Try again in a minute.');
      try {
        const record = await store.get(id);
        if (!record) throw new HttpError(404, 'Unknown bird.');
        const detected = await detectBaselineForUrl({config, storage}, v.url).catch(() => null);
        Object.assign(record, {
          status: 'ready',
          assetVersion: version,
          processedImageUrl: v.url,
          thumbnailUrl: v.thumbnailUrl,
          baseline: detected ?? v.baseline ?? record.baseline,
          baselineSource: 'auto',
          width: v.width ?? record.width,
          height: v.height ?? record.height,
          model: v.model ?? record.model,
          promptVersion: v.promptVersion ?? record.promptVersion,
          errorMessage: undefined,
        });
        await store.save(record, {allowInvalidTransition: true});
        await refresh();
        return {record: view(record)};
      } finally {
        await release();
      }
    }],

    /* styles & prompts */

    ['GET', /^\/api\/styles$/, async () => ({styles: await prompts.listStyles()})],

    ['POST', /^\/api\/styles$/, async ({body}) => {
      const style = await prompts.createStyle({
        key: String(body.key ?? ''),
        name: body.name,
        description: body.description,
        copyFrom: body.copyFrom || undefined,
      });
      return {style};
    }],

    ['GET', /^\/api\/styles\/([^/]+)$/, async ({params}) => ({style: await prompts.getStyle(await styleParam(params[0]))})],

    ['PUT', /^\/api\/styles\/([^/]+)$/, async ({params, body}) => {
      const key = await styleParam(params[0]);
      const style = await prompts.updateStyle(key, {body: body.body, note: body.note, name: body.name, description: body.description});
      return {style};
    }],

    ['DELETE', /^\/api\/styles\/([^/]+)$/, async ({params}) => {
      await prompts.deleteStyle(await styleParam(params[0]));
      return {ok: true};
    }],

    ['POST', /^\/api\/styles\/([^/]+)\/versions\/(\d+)\/activate$/, async ({params}) => {
      const style = await prompts.activateVersion(await styleParam(params[0]), Number(params[1]));
      return {style};
    }],

    ['POST', /^\/api\/styles\/([^/]+)\/site$/, async ({params}) => {
      const key = await prompts.setSiteStyle(await styleParam(params[0]));
      await refresh();
      return {siteStyle: key};
    }],

    ['POST', /^\/api\/prompt-preview$/, async ({body}) => {
      const styleKey = await styleParam(body.style);
      let species;
      if (body.speciesKey && SPECIES_KEY.test(body.speciesKey)) {
        species = await resolveSpecies(body.speciesKey).catch(() => null);
      }
      species ??= {...normalizeSpecies({commonName: 'American Robin', scientificName: 'Turdus migratorius'})};
      const out = await prompts.render(styleKey, species, {body: typeof body.body === 'string' ? body.body : undefined});
      return {prompt: out.prompt, species};
    }],

    /* image model settings */

    ['GET', /^\/api\/settings$/, async () => {
      const cfg = await site();
      const saved = await settings.load();
      return {
        imageModel: cfg.model,
        imageQuality: cfg.imageQuality,
        envModel: config.model,
        envQuality: config.imageQuality,
        modelFromAdmin: Boolean(saved.imageModel),
        qualityFromAdmin: Boolean(saved.imageQuality),
        updatedAt: saved.updatedAt ?? null,
        qualities: IMAGE_QUALITIES,
        provider: cfg.provider,
        apiKeySet: Boolean(config.apiKey),
        dryRun: cfg.dryRun,
        maxNewPerDay: cfg.maxNewPerDay,
      };
    }],

    ['PUT', /^\/api\/settings$/, async ({body}) => {
      const next = await settings.update({
        imageModel: body.imageModel === undefined ? undefined : body.imageModel,
        imageQuality: body.imageQuality === undefined ? undefined : body.imageQuality,
      });
      log.info('image settings changed', {imageModel: next.imageModel ?? '(env)', imageQuality: next.imageQuality ?? '(env)'});
      return {ok: true};
    }],

    // Image models this API key can use, straight from OpenAI (cached 10 min).
    ['GET', /^\/api\/models$/, async ({url}) => {
      const fresh = url.searchParams.get('refresh') === '1';
      if (!fresh && modelCache && Date.now() - modelCache.at < 10 * 60 * 1000) return modelCache;
      if (config.provider !== 'openai' || !config.apiKey) {
        return {at: Date.now(), models: [], error: 'No OpenAI key configured (BIRD_IMAGE_API_KEY), so models can’t be listed.'};
      }
      try {
        modelCache = {at: Date.now(), models: await listOpenAIImageModels({apiKey: config.apiKey})};
      } catch (err) {
        modelCache = {at: Date.now(), models: [], error: `OpenAI didn’t return a model list: ${String(/** @type {any} */ (err)?.message ?? err).slice(0, 200)}`};
      }
      return modelCache;
    }],

    /* operations */

    ['POST', /^\/api\/sync$/, async () => {
      if (activeJob((j) => j.type === 'sync')) throw new HttpError(409, 'A sync is already running.');
      const job = startJob({type: 'sync', label: 'Sync with BirdNET-Pi'}, async () => {
        const m = await runSync({config, logger: log}, {requestId: `admin-sync-${Date.now()}`});
        return {species: m.birds.length};
      });
      return {job};
    }],

    ['POST', /^\/api\/refresh$/, async () => {
      const m = await refreshOutputs({config, logger: log});
      return {recent: m?.birds.length ?? 0};
    }],
  ];

  /* ------------------------------------------------------------- serving -- */

  /** @param {http.ServerResponse} res @param {number} status @param {any} payload @param {Record<string,string>} [headers] */
  function sendJson(res, status, payload, headers = {}) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(body);
  }

  /**
   * @param {http.ServerResponse} res @param {string} file @param {{cache?: string}} [opts]
   */
  async function sendFile(res, file, opts = {}) {
    let st;
    try {
      st = await fs.stat(file);
    } catch {
      return sendJson(res, 404, {error: 'Not found.'});
    }
    if (!st.isFile()) return sendJson(res, 404, {error: 'Not found.'});
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': opts.cache ?? 'no-cache',
    });
    createReadStream(file).pipe(res);
  }

  /** @param {http.IncomingMessage} req */
  function clientId(req) {
    const remote = req.socket.remoteAddress ?? '';
    const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim();
    return loopback && fwd ? fwd : remote;
  }

  /** @param {http.IncomingMessage} req */
  const isHttps = (req) =>
    String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim() === 'https' ||
    Boolean(/** @type {any} */ (req.socket).encrypted);

  /** @param {http.IncomingMessage} req @param {string} token @param {number} maxAge */
  const cookie = (req, token, maxAge) =>
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;

  /** @param {http.IncomingMessage} req */
  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new HttpError(413, 'Request too large.');
      chunks.push(chunk);
    }
    if (!size) return {};
    const type = String(req.headers['content-type'] ?? '');
    if (!type.startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      throw new HttpError(400, 'Invalid JSON.');
    }
  }

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://admin.local');
    const method = req.method ?? 'GET';
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, {error: 'Bad path.'});
    }
    if (pathname.includes('\0')) return sendJson(res, 400, {error: 'Bad path.'});

    // --- public: login page assets + login itself
    if (method === 'POST' && pathname === '/api/login') {
      if (req.headers['x-birds-admin'] !== '1') return sendJson(res, 403, {error: 'Missing admin header.'});
      const who = clientId(req);
      if (throttle.blocked(who)) return sendJson(res, 429, {error: 'Too many attempts. Try again in 15 minutes.'});
      const body = await readBody(req);
      if (!auth.checkPassword(body.password)) {
        throttle.fail(who);
        log.warn('admin login failed', {client: who});
        return sendJson(res, 401, {error: 'Wrong password.'});
      }
      throttle.clear(who);
      log.info('admin login', {client: who});
      return sendJson(res, 200, {ok: true}, {'Set-Cookie': cookie(req, auth.issue(), auth.maxAgeSeconds)});
    }
    if (method === 'POST' && pathname === '/api/logout') {
      return sendJson(res, 200, {ok: true}, {'Set-Cookie': cookie(req, '', 0)});
    }

    const authed = auth.verify(parseCookies(req.headers.cookie)[COOKIE_NAME]);

    if (method === 'GET' && pathname === '/api/session') return sendJson(res, 200, {authenticated: authed});

    // Static UI (the login form is part of it).
    if (method === 'GET' && !pathname.startsWith('/api/') && !pathname.startsWith('/drafts/') && !pathname.startsWith(config.publicBaseUrl + '/')) {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      if (!/^[a-z0-9._-]+$/i.test(rel)) return sendJson(res, 404, {error: 'Not found.'});
      return sendFile(res, path.join(PUBLIC_DIR, rel));
    }

    if (!authed) return sendJson(res, 401, {error: 'Please sign in.'});

    // Published images, straight from the webroot.
    if (method === 'GET' && pathname.startsWith(config.publicBaseUrl + '/')) {
      const rest = pathname.slice(config.publicBaseUrl.length + 1);
      if (!/^[a-z0-9._/-]+$/i.test(rest) || rest.includes('..')) return sendJson(res, 404, {error: 'Not found.'});
      const file = path.join(path.resolve(config.storageDir), config.storagePrefix, rest);
      return sendFile(res, file, {cache: /\/asset-v\d+\//.test(rest) ? 'private, max-age=31536000, immutable' : 'no-cache'});
    }

    // Draft images.
    const draftFile = /^\/drafts\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && draftFile) {
      const [, styleKey, speciesKey, id, file] = /** @type {string[]} */ (draftFile);
      return sendFile(res, drafts.filePath(String(styleKey), String(speciesKey), String(id), String(file)), {
        cache: 'private, max-age=86400',
      });
    }

    if (method !== 'GET' && req.headers['x-birds-admin'] !== '1') {
      return sendJson(res, 403, {error: 'Missing admin header.'});
    }

    for (const [m, re, fn] of routes) {
      if (m !== method) continue;
      const match = re.exec(pathname);
      if (!match) continue;
      const body = method === 'GET' ? {} : await readBody(req);
      const out = await fn({req, res, url, params: match.slice(1), body});
      return sendJson(res, 200, out);
    }
    return sendJson(res, 404, {error: 'Not found.'});
  }

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  async function handler(req, res) {
    try {
      await handle(req, res);
    } catch (err) {
      const e = /** @type {any} */ (err);
      const status = e instanceof HttpError || e instanceof LibraryError || e instanceof DraftError || e instanceof SettingsError ? e.status : 500;
      if (status >= 500) log.error('admin request failed', {path: req.url, error: e?.message});
      if (!res.headersSent) sendJson(res, status, {error: status >= 500 ? 'Something went wrong — see the worker log.' : e.message});
      else res.end();
    }
  }

  return {handler, jobs, prompts, drafts, store};
}

/**
 * Start listening. Used by `node bin/birds.js admin`.
 * @param {{config: import('../src/config.js').BirdConfig, logger: import('../src/logger.js').Logger}} deps
 */
export async function startAdminServer(deps) {
  const app = await createAdminApp(deps);
  const server = http.createServer(app.handler);
  server.requestTimeout = 60_000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(deps.config.adminPort, deps.config.adminHost, () => resolve(undefined));
  });
  deps.logger.info('bird admin listening', {host: deps.config.adminHost, port: deps.config.adminPort});
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  return server;
}
