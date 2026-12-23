/**
 * Typed, validated configuration loaded from environment variables.
 * The site has no existing env-validation library, so this module IS the
 * validation boundary: read once, validate, freeze, and never log secrets.
 * @module config
 */

import path from 'node:path';
import {fileURLToPath} from 'node:url';

/**
 * Style keys are free-form now that styles are managed in the prompt library
 * (src/prompts/library.js), but they become path segments and URL parts, so
 * they are held to a strict slug shape (see security spec §21).
 */
export const STYLE_KEY_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** The worker package root (…/birds), so data paths don't depend on the cwd cron uses. */
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} name @param {string} [fallback] */
function str(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

/** @param {string} name @param {number} fallback */
function int(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number.parseInt(v, 10);
  if (Number.isNaN(n)) throw new Error(`Env ${name} must be an integer, got "${v}"`);
  return n;
}

/** @param {string} name @param {number} fallback */
function float(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number.parseFloat(v);
  if (Number.isNaN(n)) throw new Error(`Env ${name} must be a number, got "${v}"`);
  return n;
}

/** @param {string} name @param {boolean} fallback */
function bool(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return v === '1' || v.toLowerCase() === 'true' || v.toLowerCase() === 'yes';
}

/**
 * Build the config object from the current environment.
 * Kept as a function (not a top-level const) so tests can set env then reload.
 */
export function loadConfig() {
  const styleKey = str('BIRD_STYLE_KEY', 'flat-geometric') ?? 'flat-geometric';
  if (!STYLE_KEY_PATTERN.test(styleKey)) {
    throw new Error(`BIRD_STYLE_KEY "${styleKey}" must be a lowercase slug (a-z, 0-9, -)`);
  }

  const cfg = {
    enabled: bool('BIRD_BACKGROUND_ENABLED', true),
    lookbackHours: int('BIRD_LOOKBACK_HOURS', 24),
    // Default to showing every species heard in the window. Lower these if the
    // scene gets too busy.
    maxSceneSpecies: int('BIRD_MAX_SCENE_SPECIES', 40),
    maxVisibleCount: int('BIRD_MAX_VISIBLE_COUNT', 24),

    // Seeds the prompt library's active style on first run; after that the admin
    // site decides which style the websites show (see effectiveConfig()).
    styleKey,
    styleVersion: int('BIRD_STYLE_VERSION', 1),
    promptVersion: int('BIRD_PROMPT_VERSION', 1),

    provider: str('BIRD_IMAGE_PROVIDER', 'mock') ?? 'mock', // 'openai' | 'mock'
    model: str('BIRD_IMAGE_MODEL', 'gpt-image-2.5-flare') ?? 'gpt-image-2.5-flare',
    imageQuality: str('BIRD_IMAGE_QUALITY', 'medium') ?? 'medium', // low | medium | high | auto
    // Read once here; never logged. Absent => mock provider is forced.
    apiKey: str('BIRD_IMAGE_API_KEY'),

    // Detector
    detector: str('BIRD_DETECTOR', 'mock') ?? 'mock', // 'birdnetpi-http' | 'mock'
    detectorBaseUrl: str('BIRD_DETECTOR_URL', 'http://localhost'),
    detectorAuthHeader: str('BIRD_DETECTOR_AUTH'), // optional "Header: value"
    // A family site's feeds: also draw the birds its other houses hear.
    familyFeedsUrl: str('BIRD_FAMILY_FEEDS_URL'),
    detectorMinConfidence: float('BIRD_DETECTOR_MIN_CONFIDENCE', 0.7),

    // Storage — a directory on the server that the web server also serves as
    // `<publicBaseUrl>` (e.g. /var/www/example.org/bird-assets served at /bird-assets).
    storageDir: str('BIRD_ASSET_STORAGE_DIR', './.bird-assets') ?? './.bird-assets',
    storageBucket: str('BIRD_ASSET_STORAGE_BUCKET'), // reserved for future S3/R2 driver
    storagePrefix: str('BIRD_ASSET_STORAGE_PREFIX', 'bird-assets') ?? 'bird-assets',
    publicBaseUrl: str('BIRD_ASSET_PUBLIC_BASE_URL', '/bird-assets') ?? '/bird-assets',
    // Origin prefixed to image URLs in the public JSON API, so a picture frame
    // or any other off-site client gets absolute links.
    // Empty leaves the links site-relative.
    publicSiteUrl: (str('BIRD_PUBLIC_SITE_URL', '') ?? '').replace(/\/+$/, ''),
    // What the public API calls itself.
    siteName: str('BIRD_SITE_NAME', 'birdnet-flock') ?? 'birdnet-flock',

    // Worker-private state: prompt library, drafts, raw source images, sightings,
    // admin session secret. NOT web-served — keep it outside the webroot.
    dataDir: path.resolve(PACKAGE_ROOT, str('BIRD_DATA_DIR', 'data') ?? 'data'),

    // Admin site (bin/birds.js admin). Listens on localhost only; put the
    // CloudPanel reverse proxy in front of it.
    adminHost: str('BIRD_ADMIN_HOST', '127.0.0.1') ?? '127.0.0.1',
    adminPort: int('BIRD_ADMIN_PORT', 3077),
    adminPassword: str('BIRD_ADMIN_PASSWORD'), // SECRET
    adminSessionSecret: str('BIRD_ADMIN_SESSION_SECRET'), // SECRET; generated + stored in dataDir if unset
    adminSessionDays: int('BIRD_ADMIN_SESSION_DAYS', 14),

    // Generation controls / cost safety (spec §22)
    maxRetries: int('BIRD_GENERATION_MAX_RETRIES', 3),
    timeoutMs: int('BIRD_GENERATION_TIMEOUT_MS', 120000),
    dryRun: bool('BIRD_GENERATION_DRY_RUN', false),
    maxNewPerDay: int('BIRD_GENERATION_MAX_NEW_PER_DAY', 3),
    minDetectionsToGenerate: int('BIRD_GENERATION_MIN_DETECTIONS', 1),
    generateMinConfidence: float('BIRD_GENERATION_MIN_CONFIDENCE', 0.7),

    // Review workflow
    // Also draw each new bird asleep and in flight (about four times the cost per bird).
    drawPoses: bool('BIRD_GENERATION_POSES', false),
    adminReviewRequired: bool('BIRD_ADMIN_REVIEW_REQUIRED', false),

    logLevel: str('BIRD_LOG_LEVEL', 'info') ?? 'info',
  };

  // If a real provider is requested but no key is present, fall back to mock
  // rather than crashing a scheduled run.
  if (cfg.provider === 'openai' && !cfg.apiKey) {
    cfg._providerFallbackReason = 'BIRD_IMAGE_API_KEY missing; using mock provider';
    cfg.provider = 'mock';
  }

  return Object.freeze(cfg);
}

/**
 * The config with the admin site's choices applied: which style the websites
 * show (prompt library) and which image model/quality to use (settings).
 * Everything that renders or generates for the site should use this rather
 * than the raw env config.
 * @param {BirdConfig} config
 * @param {{activeStyle?: string}} [library]
 * @param {{imageModel?: string, imageQuality?: string}} [settings]
 * @returns {BirdConfig}
 */
export function effectiveConfig(config, library, settings) {
  const styleKey = library?.activeStyle && STYLE_KEY_PATTERN.test(library.activeStyle)
    ? library.activeStyle
    : config.styleKey;
  const model = settings?.imageModel || config.model;
  const imageQuality = settings?.imageQuality || config.imageQuality;
  if (styleKey === config.styleKey && model === config.model && imageQuality === config.imageQuality) return config;
  return Object.freeze({...config, styleKey, model, imageQuality});
}

/** @typedef {ReturnType<typeof loadConfig>} BirdConfig */
