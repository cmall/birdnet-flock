/**
 * Server-side image processing pipeline. Turns a raw generated image into
 * validated, normalized, transparent website assets (full + facing variants +
 * thumbnail) plus the geometry the renderer needs (baseline, relative size).
 *
 * Nothing is published unless every step succeeds; callers only persist the
 * returned buffers on success.
 * @module assets/process
 */

import {removeBackground} from './background-removal.js';
import {feetBaseline} from './feet.js';
import {removeGroundFrom} from './ground.js';

/** Lazy sharp loader — keeps the module importable without the native dep. */
async function getSharp() {
  return (await import('sharp')).default;
}

/** Accepted input formats from a provider. */
const ALLOWED_FORMATS = new Set(['png', 'jpeg', 'jpg', 'webp']);
const MAX_INPUT_BYTES = 12 * 1024 * 1024; // 12 MB
const MIN_DIM = 128;
const MAX_DIM = 4096;

/** Standard output canvas — square, bird centered with transparent padding. */
const CANVAS = 512;
const PAD_FRACTION = 0.08; // transparent margin around the bird on the canvas
const THUMB = 128;

/**
 * Compute the tight bounding box of non-transparent pixels.
 * @param {{data: Buffer, info: import('sharp').OutputInfo}} raw
 */
function alphaBoundingBox(raw) {
  const {data, info} = raw;
  const {width, height, channels} = info;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  const alphaOffset = channels - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = data[(y * width + x) * channels + alphaOffset];
      if (a > 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null; // fully transparent
  return {left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1};
}

/**
 * Validate an incoming image buffer. Throws on anything unsafe/unusable.
 * @param {Buffer} inputBuffer
 * @returns {Promise<sharp.Metadata>}
 */
export async function validateImage(inputBuffer) {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error('image validation: empty buffer');
  }
  if (inputBuffer.length > MAX_INPUT_BYTES) {
    throw new Error(`image validation: too large (${inputBuffer.length} > ${MAX_INPUT_BYTES})`);
  }
  const sharp = await getSharp();
  const meta = await sharp(inputBuffer).metadata();
  if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) {
    throw new Error(`image validation: unsupported format "${meta.format}"`);
  }
  if (!meta.width || !meta.height) {
    throw new Error('image validation: missing dimensions');
  }
  if (meta.width < MIN_DIM || meta.height < MIN_DIM) {
    throw new Error(`image validation: too small (${meta.width}x${meta.height})`);
  }
  if (meta.width > MAX_DIM || meta.height > MAX_DIM) {
    throw new Error(`image validation: too large dims (${meta.width}x${meta.height})`);
  }
  return meta;
}

/**
 * @typedef {Object} ProcessedAsset
 * @property {Buffer} full        centered, right-facing webp on standard canvas
 * @property {Buffer} left        horizontally-flipped variant
 * @property {Buffer} right       alias of full (kept explicit for storage)
 * @property {Buffer} thumbnail   small webp preview
 * @property {number} width
 * @property {number} height
 * @property {number} baseline    0..1 fraction of height where the feet sit
 * @property {number} relativeScale
 * @property {{left:number,top:number,width:number,height:number}} boundingBox
 * @property {string} backgroundStrategy
 */

/**
 * Run the full pipeline.
 * @param {Buffer} inputBuffer
 * @param {Object} [opts]
 * @param {number} [opts.relativeScale=1]
 * @param {"auto"|"chroma-key"|"passthrough"|"flood-fill"} [opts.backgroundStrategy="auto"]
 * @param {import('../logger.js').Logger} [opts.logger]
 * @returns {Promise<ProcessedAsset>}
 */
export async function processBirdImage(inputBuffer, opts = {}) {
  const log = opts.logger;
  const sharp = await getSharp();
  await validateImage(inputBuffer);

  // 1. Background removal → transparent PNG
  const {buffer: transparentPng, strategy} = await removeBackground(inputBuffer, {
    strategy: opts.backgroundStrategy ?? 'auto',
    logger: log,
  });

  // Background removal refuses to publish rather than hand back a hollowed-out
  // bird (see background-removal.js). Fail here so ensure.js records the species
  // as failed and the frontend keeps using its bundled silhouette, instead of
  // shipping an opaque rectangle with the background still attached.
  if (strategy === 'flood-fill-failed') {
    throw new Error(
      'processing: background removal could not separate the bird from its ' +
      'background (subject and background are too similar). Regenerate this ' +
      'species, or set BIRD_IMAGE_PROVIDER to one that returns real transparency.'
    );
  }

  // 1b. Painted ground under the feet (a soft shadow, a cream oval) goes: the bird is
  // shown perched on a branch or anywhere else, never standing on a patch of ground.
  const {buffer: cutPng, found: ground} = await removeGroundFrom(transparentPng);

  // 2. Tight bounding box from alpha, then trim (extract)
  const raw = await sharp(cutPng).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const bbox = alphaBoundingBox(raw);
  if (!bbox) throw new Error('processing: image is fully transparent after background removal');

  const trimmed = await sharp(cutPng).extract(bbox).png().toBuffer();

  // 3. Normalize onto a standard square canvas with consistent padding.
  const inner = Math.round(CANVAS * (1 - 2 * PAD_FRACTION));
  const resized = await sharp(trimmed)
    .resize(inner, inner, {fit: 'inside', withoutEnlargement: false})
    .toBuffer({resolveWithObject: true});
  const rw = resized.info.width;
  const rh = resized.info.height;
  const padX = Math.round((CANVAS - rw) / 2);
  const padTop = Math.round((CANVAS - rh) / 2);

  const centered = sharp({
    create: {width: CANVAS, height: CANVAS, channels: 4, background: {r: 0, g: 0, b: 0, alpha: 0}},
  }).composite([{input: resized.data, left: padX, top: padTop}]);

  const fullPng = await centered.png().toBuffer();

  // 4. Baseline: where the feet touch the ground, as a fraction of canvas
  // height — not simply the lowest pixel, which is often a tail (see feet.js).
  const canvasRaw = await sharp(fullPng).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const baseline = feetBaseline(canvasRaw) ?? +((padTop + rh) / CANVAS).toFixed(3);

  // 5. Encode website formats (WebP with alpha) + facing variants + thumbnail.
  const {full, left, thumbnail} = await encodeWebsiteImages(fullPng);

  log?.info('image processed', {
    strategy,
    groundRemoved: Boolean(ground),
    bbox,
    baseline,
    bytesFull: full.length,
    bytesThumb: thumbnail.length,
  });

  return {
    full,
    right: full,
    left,
    thumbnail,
    width: CANVAS,
    height: CANVAS,
    baseline,
    relativeScale: opts.relativeScale ?? 1,
    boundingBox: bbox,
    backgroundStrategy: strategy,
    groundRemoved: Boolean(ground),
  };
}

/**
 * The files the websites use, from a finished 512² transparent PNG: the bird facing
 * right, the same bird facing left, and a thumbnail.
 * @param {Buffer} fullPng
 */
export async function encodeWebsiteImages(fullPng) {
  const sharp = await getSharp();
  const full = await sharp(fullPng).webp({quality: 90, alphaQuality: 100}).toBuffer();
  const left = await sharp(fullPng).flop().webp({quality: 90, alphaQuality: 100}).toBuffer();
  const thumbnail = await sharp(fullPng)
    .resize(THUMB, THUMB, {fit: 'inside'})
    .webp({quality: 82})
    .toBuffer();
  return {full, left, thumbnail};
}
