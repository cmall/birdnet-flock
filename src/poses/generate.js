/**
 * `birds poses`: draws the extra poses (asleep, wings up, wings down) for birds
 * that already have a perched drawing, by asking an image model to redraw the
 * same bird. One pose is one image; each is drawn once and kept.
 *
 * The birds come from the illustration list the family site already reads
 * (BIRD_ILLUSTRATIONS_URL). The results go to the local poses folder
 * (data/poses/: the image files and manifest.json), which the collector
 * publishes with the feeds.
 *
 * Every drawing is checked before it is kept: the cut-out must have worked, a
 * sleeping bird must stand where the perched one stood, a flying bird must be
 * a plausible shape. A drawing that fails is tried once more and otherwise left
 * out, so a bad redraw never reaches the site; report.json lists what was skipped.
 * @module poses/generate
 */

import path from 'node:path';
import {promises as fs} from 'node:fs';
import {readJson, writeJson} from '../util/json-file.js';
import {fetchJson} from '../collector/http.js';
import {mapIllustrations} from '../collector/illustrations.js';
import {measure} from '../assets/pose-prepare.js';

export const POSE_FILES = /** @type {const} */ ({asleep: 'asleep.webp', flyUp: 'fly-up.webp', flyDown: 'fly-down.webp'});
/** Owls also get their head turned each way, so they can watch whoever is looking at them. */
export const OWL_POSE_FILES = /** @type {const} */ ({lookLeft: 'look-left.webp', lookRight: 'look-right.webp'});
const ALL_FILES = {...POSE_FILES, ...OWL_POSE_FILES};
/** @param {string} commonName */
export const posesFor = (commonName) => /** @type {(keyof typeof ALL_FILES)[]} */ ([...Object.keys(POSE_FILES), ...(/\bowl\b/i.test(commonName) ? Object.keys(OWL_POSE_FILES) : [])]);

const KEEP =
  'This is the same individual bird as in the reference image, redrawn in a new pose. Keep exactly the same drawing style, ' +
  'the same colours, the same markings, the same proportions, bill shape and eye style, and the same size on the canvas. ' +
  'Side view, facing the same way as the reference. One bird only, whole bird in frame with a margin, no branch, no ground, no shadow, no text. ' +
  'Solid, flat, pure magenta (#FF00FF) background filling the entire canvas edge to edge, with no shadow or gradient, ' +
  'and the same magenta showing through any gaps. Never use magenta on the bird.';

const POSE_TEXT = {
  asleep:
    'New pose: asleep while perched. Eyes closed (a simple curved closed-eye line), head turned back and tucked down against its shoulder and back feathers, ' +
    'body feathers slightly fluffed and rounder, legs and feet in exactly the same standing position and place as the reference.',
  flyUp:
    'New pose: in flight, seen from the side, wings fully raised above the body at the top of a wingbeat, tail spread a little, ' +
    'legs tucked back against the body, body level.',
  flyDown:
    'New pose: in flight, seen from the side, wings fully lowered below the body at the bottom of a wingbeat, tail spread a little, ' +
    'legs tucked back against the body, body level.',
  lookLeft:
    'New pose: the body, wings, tail, legs and feet stay exactly as in the reference, in the same place. Only the head changes: ' +
    'it is turned to look towards the LEFT edge of the picture, eyes open and looking that way.',
  lookRight:
    'New pose: the body, wings, tail, legs and feet stay exactly as in the reference, in the same place. Only the head changes: ' +
    'it is turned to look towards the RIGHT edge of the picture, eyes open and looking that way.',
};

/** @param {string} commonName @param {keyof typeof POSE_TEXT} pose */
export function posePrompt(commonName, pose) {
  return `${KEEP}\n\nThe bird is a ${commonName}.\n\n${POSE_TEXT[pose]}`;
}

/**
 * Is this redraw good enough to show? Compares the cut-out pose with the perched drawing.
 * Both boxes are from measure(), on canvases of the same size.
 * @param {keyof typeof POSE_TEXT} pose
 * @param {{x0: number, y0: number, w: number, h: number} | null} box    the pose
 * @param {{x0: number, y0: number, w: number, h: number} | null} ref    the perched drawing
 * @param {number} size  canvas width (= height)
 * @param {string} strategy  how the background was removed
 * @returns {string | null} what is wrong, or null when it passes
 */
export function checkPose(pose, box, ref, size, strategy) {
  if (strategy !== 'chroma-key') return 'the background was not the flat key colour, so the cut-out cannot be trusted';
  if (!box || !ref) return 'the drawing is empty';
  if (box.w < size * 0.25 || box.h < size * 0.2) return 'the bird is far too small';
  if (box.x0 <= 1 || box.y0 <= 1 || box.x0 + box.w >= size - 1 || box.y0 + box.h >= size - 1) return 'the bird runs off the edge of the picture';
  if (pose === 'asleep' || pose === 'lookLeft' || pose === 'lookRight') {
    const feet = box.y0 + box.h, refFeet = ref.y0 + ref.h;
    if (Math.abs(feet - refFeet) > size * 0.035) return 'the sleeping bird does not stand where the perched one stands';
    if (box.h < ref.h * 0.6 || box.h > ref.h * 1.15) return 'the sleeping bird is not the same size as the perched one';
    return null;
  }
  const ratio = box.h / box.w;
  if (ratio < 0.35 || ratio > 1.5) return 'the flying bird is an unlikely shape';
  return null;
}

/**
 * Ask the image model to redraw the reference in a new pose.
 * @param {{apiKey: string, model: string, quality: string, prompt: string, reference: Buffer, fetchImpl?: typeof fetch, timeoutMs?: number}} o
 * @returns {Promise<{image: Buffer, outputTokens: number, inputTokens: number}>}
 */
export async function redraw({apiKey, model, quality, prompt, reference, fetchImpl = fetch, timeoutMs = 300000}) {
  const form = new FormData();
  form.set('model', model);
  form.set('prompt', prompt);
  form.set('size', '1024x1024');
  form.set('quality', quality);
  form.set('background', 'opaque');
  form.append('image[]', new Blob([reference], {type: 'image/png'}), 'reference.png');
  const res = await fetchImpl('https://api.openai.com/v1/images/edits', {method: 'POST', headers: {authorization: `Bearer ${apiKey}`}, body: form, signal: AbortSignal.timeout(timeoutMs)});
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body?.error?.message || `the image service answered ${res.status}`), {status: res.status});
  const b64 = body?.data?.[0]?.b64_json;
  if (!b64) throw new Error('the image service returned no image');
  return {image: Buffer.from(b64, 'base64'), outputTokens: body?.usage?.output_tokens ?? 0, inputTokens: body?.usage?.input_tokens ?? 0};
}

/**
 * @param {Object} o
 * @param {import('../config.js').BirdConfig} o.config
 * @param {Pick<import('../collector/config.js').CollectorConfig, 'illustrationsUrl' | 'posesDir'> & {userAgent?: string, timeoutMs?: number}} o.cc
 * @param {any} [o.list]  the illustration list itself, when the caller already has it
 * @param {import('../logger.js').Logger} [o.logger]
 * @param {typeof fetch} [o.fetchImpl]
 * @param {(line: string) => void} [o.say]
 * @param {typeof redraw} [o.redrawImpl]            for tests
 * @param {{species?: string[], limit?: number, force?: boolean, model?: string, quality?: string, parallel?: number, maxImages?: number, dryRun?: boolean}} [options]
 */
export async function runPoses({config, cc, list, logger, fetchImpl = fetch, say = () => {}, redrawImpl = redraw}, options = {}) {
  const model = options.model || process.env.BIRD_POSE_MODEL || 'gpt-image-2.6-sunburst';
  const quality = options.quality || process.env.BIRD_POSE_QUALITY || 'medium';
  const dryRun = options.dryRun ?? config.dryRun;
  const maxImages = options.maxImages ?? 400;
  if (!cc.illustrationsUrl || cc.illustrationsUrl === 'off') throw new Error('poses need drawings to start from: set BIRD_ILLUSTRATIONS_URL to the illustration list');

  let json = list;
  if (!json) {
    const res = await fetchJson(fetchImpl, cc.illustrationsUrl, {headers: {'user-agent': cc.userAgent ?? 'birdnet-flock'}, timeoutMs: cc.timeoutMs});
    if (res.status !== 200 || !res.json) throw new Error(`the illustration list answered ${res.status}`);
    json = res.json;
  }
  const drawings = mapIllustrations(json, cc.illustrationsUrl);
  const names = new Map((json.birds ?? []).map((/** @type {any} */ b) => [b.speciesKey, b.commonName]));

  const manifestFile = path.join(cc.posesDir, 'manifest.json');
  /** @type {Record<string, any>} */
  const manifest = (await readJson(manifestFile, {})) ?? {};
  const wanted = options.species?.length ? new Set(options.species) : null;
  /** @type {{speciesKey: string, commonName: string, url: string, sameDrawingAs: string[], poses: (keyof typeof ALL_FILES)[]}[]} */
  const jobs = [];
  for (const [speciesKey, pic] of Object.entries(drawings)) {
    if (wanted && !wanted.has(speciesKey)) continue;
    const have = manifest[speciesKey];
    // A bird that has been redrawn since its poses were made needs them made again.
    // Poses of a touched-up copy of the same drawing (its ground taken away, say) still match it.
    const current = have && (have.source === pic.url || Boolean(pic.sameDrawingAs?.includes(have.source))) && !options.force;
    const commonName = names.get(speciesKey) || speciesKey.replace(/-/g, ' ');
    const missing = posesFor(commonName).filter((p) => !current || !have[p]);
    if (missing.length) jobs.push({speciesKey, commonName, url: pic.url, sameDrawingAs: pic.sameDrawingAs ?? [], poses: missing});
  }
  if (options.limit) jobs.length = Math.min(jobs.length, options.limit);
  const images = jobs.reduce((n, j) => n + j.poses.length, 0);
  say(`${Object.keys(drawings).length} birds have drawings; ${jobs.length} need poses (${images} pictures, ${model}, ${quality} quality).`);
  if (dryRun) {
    say('Dry run: nothing was drawn. Run with BIRD_GENERATION_DRY_RUN=false to draw them.');
    return {birds: jobs.length, images, made: 0, skipped: [], dryRun: true, outputTokens: 0, inputTokens: 0};
  }
  if (!jobs.length) return {birds: 0, images: 0, made: 0, skipped: [], dryRun: false, outputTokens: 0, inputTokens: 0};
  if (!config.apiKey) throw new Error('no API key: set BIRD_IMAGE_API_KEY in .env');
  if (images > maxImages) throw new Error(`${images} pictures is over the limit of ${maxImages} for one run; use --limit, or raise it with --max-images`);

  const {default: sharp} = await import('sharp');
  const {removeBackground} = await import('../assets/background-removal.js');
  const {preparePose} = await import('../assets/pose-prepare.js');
  const SIZE = 1024;
  const boxOf = async (/** @type {Buffer} */ png) => {
    const {data, info} = await sharp(png).ensureAlpha().resize(SIZE, SIZE, {fit: 'contain', background: {r: 0, g: 0, b: 0, alpha: 0}}).raw().toBuffer({resolveWithObject: true});
    return measure(data, info.width, info.height);
  };

  let made = 0, outputTokens = 0, inputTokens = 0, stop = /** @type {Error | null} */ (null);
  /** @type {{speciesKey: string, pose: string, reason: string}[]} */
  const skipped = [];
  let writing = Promise.resolve();
  const save = () => (writing = writing.then(() => writeJson(manifestFile, manifest)));
  let next = 0;

  const drawOne = async (/** @type {typeof jobs[number]} */ job, /** @type {keyof typeof ALL_FILES} */ pose, /** @type {Buffer} */ reference, /** @type {any} */ refBox) => {
    let reason = '';
    for (let attempt = 1; attempt <= 2; attempt++) {
      let out;
      for (let wait = 0; ; wait++) {
        try {
          out = await redrawImpl({apiKey: /** @type {string} */ (config.apiKey), model, quality, prompt: posePrompt(job.commonName, pose), reference, fetchImpl});
          break;
        } catch (err) {
          const status = /** @type {any} */ (err).status;
          // A wrong key or model fails every picture: stop the whole run rather than repeat it 300 times.
          if (status === 401 || status === 403 || status === 404) throw Object.assign(/** @type {Error} */ (err), {fatal: true});
          if ((status === 429 || status >= 500 || status === undefined) && wait < 4) { await new Promise((r) => setTimeout(r, 4000 * 2 ** wait)); continue; }
          throw err;
        }
      }
      outputTokens += out.outputTokens;
      inputTokens += out.inputTokens;
      const cut = await removeBackground(out.image, {});
      const fail = checkPose(pose, await boxOf(cut.buffer), refBox, SIZE, cut.strategy);
      if (!fail) {
        const ready = await preparePose(cut.buffer, pose);
        await fs.mkdir(path.join(cc.posesDir, job.speciesKey), {recursive: true});
        await fs.writeFile(path.join(cc.posesDir, job.speciesKey, ALL_FILES[pose]), ready.buffer);
        return {file: ALL_FILES[pose], ...(ready.ratio ? {ratio: ready.ratio, bodyY: ready.bodyY} : {})};
      }
      reason = fail;
      logger?.info('pose rejected', {speciesKey: job.speciesKey, pose, attempt, reason});
    }
    skipped.push({speciesKey: job.speciesKey, pose, reason});
    return null;
  };

  const worker = async () => {
    for (;;) {
      const job = jobs[next++];
      if (!job || stop) return;
      try {
        const src = await fetchImpl(job.url, {signal: AbortSignal.timeout(30000)});
        if (!src.ok) throw new Error(`could not fetch the drawing (${src.status})`);
        const original = Buffer.from(await src.arrayBuffer());
        const reference = await sharp(original).resize(SIZE, SIZE, {fit: 'contain', background: '#FF00FF'}).flatten({background: '#FF00FF'}).png().toBuffer();
        const refBox = await boxOf(await sharp(original).png().toBuffer());
        // Start afresh for a bird whose drawing has changed; a touched-up copy of the
        // same drawing keeps the poses it has and just takes the new address.
        const had = manifest[job.speciesKey];
        if (!had || (had.source !== job.url && !job.sameDrawingAs.includes(had.source))) manifest[job.speciesKey] = {source: job.url};
        else had.source = job.url;
        const got = [];
        for (const pose of job.poses) {
          const entry = await drawOne(job, pose, reference, refBox);
          if (entry) { manifest[job.speciesKey][pose] = entry; made++; got.push(pose); }
        }
        manifest[job.speciesKey].model = model;
        await save();
        say(`  ${job.commonName}: ${got.length ? got.join(', ') : 'nothing kept'}${got.length < job.poses.length ? ` (${job.poses.length - got.length} rejected)` : ''}`);
      } catch (err) {
        if (/** @type {any} */ (err).fatal) { stop = /** @type {Error} */ (err); return; }
        skipped.push({speciesKey: job.speciesKey, pose: '*', reason: String(/** @type {any} */ (err)?.message ?? err).slice(0, 200)});
        say(`  ${job.commonName}: failed (${String(/** @type {any} */ (err)?.message ?? err).slice(0, 120)})`);
      }
    }
  };
  await fs.mkdir(cc.posesDir, {recursive: true});
  await Promise.all(Array.from({length: Math.max(1, Math.min(8, options.parallel ?? 4))}, worker));
  await writing;
  await writeJson(path.join(cc.posesDir, 'report.json'), {finishedAt: new Date().toISOString(), model, quality, made, skipped, outputTokens, inputTokens});
  if (stop) throw new Error(`stopped: ${stop.message}`);
  return {birds: jobs.length, images, made, skipped, dryRun: false, outputTokens, inputTokens};
}
