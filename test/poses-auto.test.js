import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {loadConfig} from '../src/config.js';
import {createLogger} from '../src/logger.js';
import {createAssetStore} from '../src/assets/store.js';
import {createStorage} from '../src/assets/storage.js';
import {writePublicApi} from '../src/api/public.js';
import {mapIllustrations} from '../src/collector/illustrations.js';
import {drawMissingPoses} from '../src/poses/auto.js';

const SITE = 'https://example.org';
const drawing = (key, v = 1) => `${SITE}/bird-assets/flat-geometric/v1/${key}/asset-v${v}/bird.webp`;
const bird = (key, name, image = {}) => ({speciesKey: key, commonName: name, image: {url: drawing(key), ...image}});
const pheasant = bird('ring-necked-pheasant', 'Ring-necked Pheasant');
const logger = createLogger({level: 'error'});

async function setup(t, {site = {}, siteStatus = 200, flat = false, ...overrides} = {}) {
  let sharp;
  try {
    sharp = (await import('sharp')).default;
    await sharp({create: {width: 2, height: 2, channels: 4, background: '#000'}}).png().toBuffer();
  } catch {
    t.skip('sharp is not installed for this platform');
    return null;
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'birds-autopose-'));
  const config = {
    ...loadConfig(), storageDir: path.join(dir, 'web'), storagePrefix: 'bird-assets', publicBaseUrl: '/bird-assets', publicSiteUrl: SITE,
    dataDir: path.join(dir, 'data'), styleKey: 'flat-geometric', styleVersion: 1,
    apiKey: 'test', dryRun: false, drawPoses: true, maxNewPerDay: 20, familyFeedsUrl: 'https://flock.example.org/bird-feeds', ...overrides,
  };
  const svg = (bg) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">${bg}<ellipse cx="512" cy="560" rx="300" ry="240" fill="#2b5d8a"/></svg>`);
  const perched = await sharp(svg('')).webp().toBuffer();
  // A flat drawing with no key colour behind it always fails the checks.
  const redrawn = await sharp(svg(flat ? '<rect width="1024" height="1024" fill="#fff"/>' : '<rect width="1024" height="1024" fill="#ff00ff"/>')).png().toBuffer();
  let asked = 0;
  const o = {
    config, logger, store: createAssetStore({rootDir: config.storageDir, logger}),
    redrawImpl: async () => { asked++; return {image: redrawn, outputTokens: 1, inputTokens: 1}; },
    fetchImpl: async (url) => (String(url).endsWith('illustrations.json')
      ? new Response(JSON.stringify({illustrations: site}), {status: siteStatus})
      : new Response(perched)),
  };
  return {config, store: o.store, asked: () => asked, run: (birds, now) => drawMissingPoses({...o, list: {birds}, now})};
}

test('a new bird gets its poses once, and the illustration API carries them', async (t) => {
  const s = await setup(t); if (!s) return;
  assert.equal(await s.run([pheasant]), 3);
  assert.equal(await s.run([pheasant], new Date(Date.now() + 864e5)), 0);
  assert.equal(s.asked(), 3);

  await s.store.save({
    speciesKey: pheasant.speciesKey, commonName: pheasant.commonName, styleKey: 'flat-geometric', styleVersion: 1, assetVersion: 1, status: 'ready',
    processedImageUrl: new URL(pheasant.image.url).pathname, thumbnailUrl: '/t.webp', createdAt: 'x', updatedAt: 'x',
  }, {allowInvalidTransition: true});
  await writePublicApi({config: s.config, store: s.store, storage: createStorage(s.config), manifest: null, sightings: {}});
  const api = JSON.parse(await fs.readFile(path.join(s.config.storageDir, 'bird-assets/api/v1/birds.json'), 'utf8'));
  const {poses} = mapIllustrations(api)[pheasant.speciesKey];
  assert.deepEqual(Object.keys(poses).sort(), ['asleep', 'flyDown', 'flyUp']);
  assert.match(poses.asleep.url, /^https:\/\/example\.org\/bird-assets\/poses\/ring-necked-pheasant\/asleep\.webp\?s=\d+$/);
  await fs.access(path.join(s.config.storageDir, 'bird-assets/poses/ring-necked-pheasant/asleep.webp'));
});

test('an owl also gets its head turned each way', async (t) => {
  const s = await setup(t); if (!s) return;
  assert.equal(await s.run([bird('barred-owl', 'Barred Owl')]), 5);
});

test('poses the family site already has are not paid for again', async (t) => {
  const all = {asleep: {}, flyUp: {}, flyDown: {}};
  const robin = bird('american-robin', 'American Robin', {url: drawing('american-robin', 2), sameDrawingAs: [drawing('american-robin')]});
  const has = await setup(t, {site: {'american-robin': {kind: 'generated', url: robin.image.url, sameDrawingAs: robin.image.sameDrawingAs, poses: all}}}); if (!has) return;
  await has.run([robin]);
  // The site is a step behind: it has not matched its poses to this drawing yet.
  const behind = await setup(t, {site: {'american-robin': {kind: 'generated', url: robin.image.url}}});
  await behind.run([robin]);
  const down = await setup(t, {siteStatus: 500});
  await down.run([robin]);
  assert.deepEqual([has.asked(), behind.asked(), down.asked()], [0, 0, 0]);
});

test('a bird that keeps failing is given up on, and the daily cap holds', async (t) => {
  const s = await setup(t, {flat: true}); if (!s) return;
  const start = Date.parse('2026-12-23T00:00:00Z');
  for (let m = 0; m < 24 * 60; m += 10) await s.run([pheasant], new Date(start + m * 60000));
  assert.equal(s.asked(), 3 * 3 * 2, 'three tries of three poses, each drawn at most twice');

  const capped = await setup(t, {maxNewPerDay: 1});
  await capped.run([pheasant, bird('merlin', 'Merlin')]);
  assert.equal(capped.asked(), 3);
});

test('off unless asked for', async (t) => {
  const s = await setup(t, {drawPoses: false}); if (!s) return;
  assert.equal(await s.run([pheasant]), 0);
});
