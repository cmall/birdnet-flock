import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {mendHoles} from '../src/assets/mend.js';
import {createAssetStore} from '../src/assets/store.js';
import {createLocalStorage} from '../src/assets/storage.js';
import {createEnsureAsset} from '../src/assets/ensure.js';
import {createLogger} from '../src/logger.js';

/** A dark body with a cheek patch, two legs joined at the feet, and a bite out of its edge. */
function bird() {
  const w = 120, h = 120, data = Buffer.alloc(w * h * 4);
  const rect = (x0, y0, x1, y1, a) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([40, 40, 40, a], (y * w + x) * 4); };
  rect(20, 10, 100, 80, 255);
  rect(45, 80, 50, 108, 255); rect(70, 80, 75, 108, 255); rect(40, 108, 80, 112, 255);
  rect(60, 25, 75, 35, 0);      // cheek
  rect(90, 40, 100, 55, 0);     // open to the outside
  return {data, info: {width: w, height: h}, alpha: (x, y) => data[(y * w + x) * 4 + 3], at: (x, y) => [...data.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)]};
}

test('an enclosed patch is painted white; the leg gap and the outside are left', () => {
  const b = bird();
  const {patches} = mendHoles(b);
  assert.equal(patches.length, 1);
  assert.deepEqual(b.at(67, 30), [252, 252, 252, 255]);
  assert.equal(b.alpha(60, 95), 0, 'between the legs');
  assert.equal(b.alpha(95, 48), 0, 'open to the outside');
  assert.equal(b.alpha(5, 5), 0);
  assert.deepEqual(mendHoles(b).patches, [], 'nothing left to do');
});

test('a drawing that ignored the key colour is refused, not guessed at', async (t) => {
  let sharp;
  try { sharp = (await import('sharp')).default; await sharp({create: {width: 2, height: 2, channels: 4, background: '#000'}}).png().toBuffer(); } catch { t.skip('no sharp'); return; }
  const draw = (bg) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">${bg}<ellipse cx="512" cy="512" rx="300" ry="220" fill="#333"/><circle cx="600" cy="450" r="60" fill="#fff"/></svg>`)).png().toBuffer();
  const run = async (image) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'birds-mend-'));
    const logger = createLogger({level: 'silent'});
    const config = {styleKey: 'flat-geometric', styleVersion: 1, storagePrefix: 'bird-assets', dataDir: path.join(dir, 'data'), adminReviewRequired: false, dryRun: false, maxRetries: 3};
    const {ensureAsset} = createEnsureAsset({
      config, logger, store: createAssetStore({rootDir: dir, logger}), storage: createLocalStorage({rootDir: dir, publicBaseUrl: '/bird-assets'}),
      provider: {name: 'openai', generateBirdImage: async () => ({imageBuffer: image, provider: 'openai', model: 'x'}), generate: async () => ({imageBuffer: image, provider: 'openai', model: 'x'})},
    });
    return (await ensureAsset({commonName: 'Merlin', scientificName: 'Falco columbarius', speciesKey: 'merlin'})).status;
  };
  assert.equal(await run(await draw('')), 'failed');
  assert.equal(await run(await draw('<rect width="1024" height="1024" fill="#fff"/>')), 'failed');
  assert.equal(await run(await draw('<rect width="1024" height="1024" fill="#ff00ff"/>')), 'ready');
});
