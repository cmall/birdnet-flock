import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {assetKeys, createLocalStorage} from '../src/assets/storage.js';
import {loadConfig} from '../src/config.js';

test('assetKeys follows the versioned path scheme', () => {
  const k = assetKeys({
    prefix: 'bird-assets',
    styleKey: 'paper-cut',
    styleVersion: 1,
    speciesKey: 'stellers-jay',
    assetVersion: 2,
  });
  assert.equal(k.full, 'bird-assets/paper-cut/v1/stellers-jay/asset-v2/bird.webp');
  assert.equal(k.left, 'bird-assets/paper-cut/v1/stellers-jay/asset-v2/bird-left.webp');
  assert.equal(k.thumbnail, 'bird-assets/paper-cut/v1/stellers-jay/asset-v2/thumbnail.webp');
  assert.equal(k.metadata, 'bird-assets/paper-cut/v1/stellers-jay/asset-v2/metadata.json');
});

test('local storage rejects unsafe keys (path traversal / absolute)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'birds-st-'));
  const s = createLocalStorage({rootDir: dir, publicBaseUrl: '/bird-assets'});
  await assert.rejects(() => s.put('../escape.webp', Buffer.from('x')));
  await assert.rejects(() => s.put('/etc/passwd', Buffer.from('x')));
});

test('immutable put does not overwrite an existing versioned file', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'birds-st-'));
  const s = createLocalStorage({rootDir: dir, publicBaseUrl: '/bird-assets'});
  const key = 'bird-assets/paper-cut/v1/robin/asset-v1/bird.webp';
  await s.put(key, Buffer.from('first'), {immutable: true});
  await s.put(key, Buffer.from('second'), {immutable: true});
  assert.equal((await s.get(key)).toString(), 'first');
});

test('publicUrl maps a storage key to the public mount', () => {
  const s = createLocalStorage({rootDir: '/tmp/x', publicBaseUrl: '/bird-assets'});
  assert.equal(
    s.publicUrl('bird-assets/paper-cut/v1/robin/asset-v1/bird.webp'),
    '/bird-assets/paper-cut/v1/robin/asset-v1/bird.webp'
  );
});

test('config rejects a style key that is not a safe slug', () => {
  const prev = process.env.BIRD_STYLE_KEY;
  for (const bad of ['../etc', 'Paper Cut', 'a/b', '-lead', '']) {
    process.env.BIRD_STYLE_KEY = bad;
    if (bad === '') assert.equal(loadConfig().styleKey, 'flat-geometric'); // unset → default
    else assert.throws(() => loadConfig(), /slug/);
  }
  process.env.BIRD_STYLE_KEY = 'watercolour-v2';
  assert.equal(loadConfig().styleKey, 'watercolour-v2');
  if (prev === undefined) delete process.env.BIRD_STYLE_KEY;
  else process.env.BIRD_STYLE_KEY = prev;
});

test('config falls back to mock provider when openai key is missing', () => {
  const saved = {p: process.env.BIRD_IMAGE_PROVIDER, k: process.env.BIRD_IMAGE_API_KEY};
  process.env.BIRD_IMAGE_PROVIDER = 'openai';
  delete process.env.BIRD_IMAGE_API_KEY;
  const cfg = loadConfig();
  assert.equal(cfg.provider, 'mock');
  assert.match(cfg._providerFallbackReason, /API_KEY/);
  process.env.BIRD_IMAGE_PROVIDER = saved.p ?? '';
  if (saved.k) process.env.BIRD_IMAGE_API_KEY = saved.k;
});

test('effectiveConfig applies the admin site style and model over .env', async () => {
  const {effectiveConfig} = await import('../src/config.js');
  const base = loadConfig();
  assert.equal(effectiveConfig(base, {}, {}), base, 'no overrides → same object');
  const eff = effectiveConfig(base, {activeStyle: 'paper-cut'}, {imageModel: 'gpt-image-2.5-sunburst', imageQuality: 'high'});
  assert.equal(eff.styleKey, 'paper-cut');
  assert.equal(eff.model, 'gpt-image-2.5-sunburst');
  assert.equal(eff.imageQuality, 'high');
  assert.equal(effectiveConfig(base, {activeStyle: '../x'}).styleKey, base.styleKey, 'unsafe style ignored');
});
