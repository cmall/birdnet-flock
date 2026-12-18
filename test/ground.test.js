import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {findGround, removeGround} from '../src/assets/ground.js';
import {degroundLibrary} from '../src/assets/deground.js';
import {createAssetStore} from '../src/assets/store.js';
import {createLocalStorage, assetKeys} from '../src/assets/storage.js';
import {feetBaselineOf} from '../src/assets/feet.js';
import {mapIllustrations} from '../src/collector/illustrations.js';

/** A right-facing perched bird, 512² transparent, toes ending on row 391, plus `extra` drawn first (underneath). */
async function bird(extra = '', over = '') {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
    ${extra}
    <ellipse cx="270" cy="250" rx="120" ry="85" fill="#6b8e23"/>
    <circle cx="360" cy="170" r="55" fill="#6b8e23"/>
    <polygon points="160,270 190,290 60,330 50,318" fill="#556b2f"/>
    <rect x="250" y="320" width="8" height="70" fill="#222"/>
    <rect x="285" y="320" width="8" height="70" fill="#222"/>
    <rect x="232" y="386" width="40" height="6" fill="#222"/>
    <rect x="270" y="386" width="40" height="6" fill="#222"/>
    ${over}
  </svg>`;
  return sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({resolveWithObject: true});
}
const OVAL = '<ellipse cx="270" cy="392" rx="150" ry="13" fill="#efe4d0"/>';
const SHADOW = '<ellipse cx="275" cy="394" rx="140" ry="14" fill="#333" fill-opacity="0.16"/>';
const alphaAt = (raw, x, y) => raw.data[(y * raw.info.width + x) * 4 + 3];
const toePixels = (raw) => {
  let n = 0;
  for (let y = 386; y <= 391; y++) for (let x = 232; x < 310; x++) if (alphaAt(raw, x, y) > 200) n++;
  return n;
};

test('ground: a solid cream oval under the feet is taken away, the toes stay', async () => {
  const raw = await bird(OVAL);
  const toes = toePixels(raw);
  const top = Buffer.from(raw.data.subarray(0, 512 * 4 * 370));
  const found = removeGround(raw.data, 512, 512);
  assert.ok(found, 'found the oval');
  assert.equal(found.soft, false);
  assert.equal(alphaAt(raw, 140, 392), 0, 'left end of the oval is gone');
  assert.equal(alphaAt(raw, 400, 396), 0, 'right end of the oval is gone');
  assert.equal(alphaAt(raw, 270, 402), 0, 'the oval below the toes is gone');
  assert.ok(toePixels(raw) >= toes - 4, 'every toe is still there');
  assert.ok(top.equals(Buffer.from(raw.data.subarray(0, 512 * 4 * 370))), 'nothing above the ground changed');
});

test('ground: a soft shadow is taken away, even when its colour is close to the toes', async () => {
  const raw = await bird(SHADOW);
  const toes = toePixels(raw);
  const found = removeGround(raw.data, 512, 512);
  assert.ok(found, 'found the shadow');
  assert.equal(found.soft, true);
  for (const [x, y] of [[150, 394], [400, 394], [275, 405], [200, 384]]) assert.equal(alphaAt(raw, x, y), 0, `shadow left at ${x},${y}`);
  assert.equal(toePixels(raw), toes, 'every toe is still there');
});

test('ground: taking the ground away moves the feet line up to the toes', async () => {
  const raw = await bird(OVAL);
  const png = (r) => sharp(r.data, {raw: {width: 512, height: 512, channels: 4}}).png().toBuffer();
  const before = await feetBaselineOf(await png(raw));
  removeGround(raw.data, 512, 512);
  const after = await feetBaselineOf(await png(raw));
  assert.ok(before > 400 / 512, `before ${before}`);
  assert.ok(Math.abs(after - 392 / 512) < 0.004, `after ${after}`);
});

test('ground: a bird with no ground is left exactly as it was', async () => {
  const raw = await bird();
  const copy = Buffer.from(raw.data);
  assert.equal(findGround(raw.data, 512, 512), null);
  assert.equal(removeGround(raw.data, 512, 512), null);
  assert.ok(copy.equals(raw.data));
});

test('ground: big flat feet are feet, not ground', async () => {
  // webbed orange feet spread wide along the bottom, like a goose's
  const raw = await bird('', '<path d="M150 392 Q150 372 250 374 L300 374 Q400 372 400 392 Z" fill="#f07a3a"/>');
  const copy = Buffer.from(raw.data);
  assert.equal(removeGround(raw.data, 512, 512), null);
  assert.ok(copy.equals(raw.data));
});

test('ground: a see-through belly is part of the bird', async () => {
  const raw = await bird('', '<ellipse cx="270" cy="336" rx="118" ry="22" fill="#ffffff" fill-opacity="0.45"/>');
  const copy = Buffer.from(raw.data);
  removeGround(raw.data, 512, 512);
  for (let y = 316; y < 356; y++) for (let x = 170; x < 370; x++) {
    const i = (y * 512 + x) * 4 + 3;
    assert.equal(raw.data[i], copy[i], `belly changed at ${x},${y}`);
  }
});

test('deground: publishes a new version without the ground, keeps the old address for its poses', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'birds-ground-'));
  const config = /** @type {any} */ ({storagePrefix: 'bird-assets', publicBaseUrl: '/bird-assets', styleVersion: 1});
  const store = createAssetStore({rootDir: dir});
  const storage = createLocalStorage({rootDir: dir, publicBaseUrl: '/bird-assets'});
  const raw = await bird(OVAL);
  const webp = await sharp(raw.data, {raw: {width: 512, height: 512, channels: 4}}).webp({quality: 90, alphaQuality: 100}).toBuffer();
  const id = {prefix: 'bird-assets', styleKey: 'flat', styleVersion: 1, speciesKey: 'song-sparrow', assetVersion: 1};
  const put = await storage.put(assetKeys(id).full, webp);
  const now = new Date().toISOString();
  await store.save({speciesKey: 'song-sparrow', commonName: 'Song Sparrow', styleKey: 'flat', styleVersion: 1, assetVersion: 1, status: 'ready',
    processedImageUrl: put.url, thumbnailUrl: put.url, baseline: 0.8, baselineSource: 'auto', createdAt: now, updatedAt: now}, {allowInvalidTransition: true});

  const dry = await degroundLibrary({config, store, storage}, {dryRun: true});
  assert.equal(dry.filter((r) => !r.skipped).length, 1);
  assert.equal((await store.get({speciesKey: 'song-sparrow', styleKey: 'flat', styleVersion: 1})).assetVersion, 1, 'a dry run changes nothing');

  const done = await degroundLibrary({config, store, storage});
  assert.equal(done.length, 1);
  const rec = await store.get({speciesKey: 'song-sparrow', styleKey: 'flat', styleVersion: 1});
  assert.equal(rec.assetVersion, 2);
  assert.equal(rec.processedImageUrl, '/bird-assets/flat/v1/song-sparrow/asset-v2/bird.webp');
  assert.deepEqual(rec.sameDrawingAs, [put.url]);
  assert.ok(Math.abs(rec.baseline - 392 / 512) < 0.004, `baseline ${rec.baseline}`);
  assert.ok(await storage.exists(assetKeys({...id, assetVersion: 2}).left));
  assert.ok(await storage.exists(assetKeys({...id, assetVersion: 2}).thumbnail));
  assert.ok(await storage.exists(assetKeys(id).full), 'the old file is kept');

  const again = await degroundLibrary({config, store, storage});
  assert.deepEqual(again.map((r) => r.skipped), ['clean'], 'running it twice does nothing the second time');
});

test('collector: an illustration carries the earlier files of the same drawing', () => {
  const map = mapIllustrations({birds: [{speciesKey: 'song-sparrow', image: {
    url: 'https://x.test/a/asset-v2/bird.webp', sameDrawingAs: ['https://x.test/a/asset-v1/bird.webp', 'not-a-url', 3]}}]});
  assert.deepEqual(map['song-sparrow'].sameDrawingAs, ['https://x.test/a/asset-v1/bird.webp']);
  assert.equal(mapIllustrations({birds: [{speciesKey: 'b', image: {url: 'https://x.test/b.webp'}}]}).b.sameDrawingAs, undefined);
});

test('collector: image addresses written relative to the generator site are read against the list address', () => {
  const json = {birds: [{speciesKey: 'house-finch', image: {url: '/bird-assets/f/v1/house-finch/asset-v2/bird.webp',
    thumbnailUrl: '/bird-assets/f/v1/house-finch/asset-v2/thumbnail.webp', sameDrawingAs: ['/bird-assets/f/v1/house-finch/asset-v1/bird.webp']}}]};
  const got = mapIllustrations(json, 'https://rosser.one/bird-assets/api/v1/birds.json')['house-finch'];
  assert.equal(got.url, 'https://rosser.one/bird-assets/f/v1/house-finch/asset-v2/bird.webp');
  assert.equal(got.thumbnailUrl, 'https://rosser.one/bird-assets/f/v1/house-finch/asset-v2/thumbnail.webp');
  assert.deepEqual(got.sameDrawingAs, ['https://rosser.one/bird-assets/f/v1/house-finch/asset-v1/bird.webp']);
  assert.deepEqual(mapIllustrations(json), {}, 'without knowing where the list came from, relative addresses are skipped');
});

test('poses: a touched-up copy of the same drawing keeps its poses (nothing to redraw)', async () => {
  const {runPoses} = await import('../src/poses/generate.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'birds-poses-'));
  const old = 'https://x.test/song-sparrow/asset-v1/bird.webp';
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({'song-sparrow': {source: old,
    asleep: {file: 'asleep.webp'}, flyUp: {file: 'fly-up.webp', ratio: 0.8, bodyY: 0.5}, flyDown: {file: 'fly-down.webp', ratio: 0.7, bodyY: 0.3}}}));
  const list = (image) => ({birds: [{speciesKey: 'song-sparrow', commonName: 'Song Sparrow', image}]});
  const run = (image) => runPoses({
    config: /** @type {any} */ ({dryRun: true}),
    cc: /** @type {any} */ ({illustrationsUrl: 'https://x.test/birds.json', posesDir: dir, userAgent: 't', timeoutMs: 1000}),
    fetchImpl: /** @type {any} */ (async () => new Response(JSON.stringify(list(image)), {status: 200, headers: {'content-type': 'application/json'}})),
  });
  assert.equal((await run({url: 'https://x.test/song-sparrow/asset-v2/bird.webp', sameDrawingAs: [old]})).birds, 0);
  assert.equal((await run({url: 'https://x.test/song-sparrow/asset-v2/bird.webp'})).birds, 1, 'a real redraw still needs new poses');
});
