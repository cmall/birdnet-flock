import {test} from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {promises as fs} from 'node:fs';

import {cleanPoses, publishLocalPoses} from '../src/collector/poses.js';
import {mapIllustrations} from '../src/collector/illustrations.js';
import {clearKeySpecks, measure, preparePose} from '../src/assets/pose-prepare.js';

test('cleanPoses keeps well-formed poses and drops half a wingbeat', () => {
  const full = cleanPoses({
    asleep: {url: 'https://x.test/a.webp', extra: 1},
    flyUp: {url: '/bird-feeds/poses/crow/fly-up.webp', ratio: 0.9, bodyY: 0.74},
    flyDown: {url: '/bird-feeds/poses/crow/fly-down.webp', ratio: 0.7, bodyY: 0.24},
  });
  assert.deepEqual(full, {
    asleep: {url: 'https://x.test/a.webp'},
    flyUp: {url: '/bird-feeds/poses/crow/fly-up.webp', ratio: 0.9, bodyY: 0.74},
    flyDown: {url: '/bird-feeds/poses/crow/fly-down.webp', ratio: 0.7, bodyY: 0.24},
  });
  // One flight drawing alone cannot flap; a flight drawing without measurements cannot be lined up.
  assert.deepEqual(cleanPoses({asleep: {url: '/a.webp'}, flyUp: {url: '/u.webp', ratio: 0.9, bodyY: 0.7}}), {asleep: {url: '/a.webp'}});
  assert.equal(cleanPoses({flyUp: {url: '/u.webp'}, flyDown: {url: '/d.webp', ratio: 0.7, bodyY: 0.2}}), null);
  assert.equal(cleanPoses({asleep: {url: 'javascript:alert(1)'}}), null);
  assert.equal(cleanPoses({flyUp: {url: '/u.webp', ratio: 99, bodyY: 0.5}, flyDown: {url: '/d.webp', ratio: 0.7, bodyY: 7}}), null);
  // An owl's head turned each way: both or neither.
  assert.deepEqual(cleanPoses({lookLeft: {url: '/l.webp'}, lookRight: {url: '/r.webp'}}), {lookLeft: {url: '/l.webp'}, lookRight: {url: '/r.webp'}});
  assert.equal(cleanPoses({lookLeft: {url: '/l.webp'}}), null);
  assert.equal(cleanPoses(null), null);
  assert.equal(cleanPoses('nope'), null);
});

test('the illustration API can carry poses', () => {
  const map = mapIllustrations({birds: [
    {speciesKey: 'american-crow', image: {url: 'https://x.test/crow.webp', poses: {asleep: {url: 'https://x.test/crow-asleep.webp'}}}},
    {speciesKey: 'mallard', image: {url: 'https://x.test/mallard.webp', poses: {asleep: {url: 'nope'}}}},
  ]});
  assert.deepEqual(map['american-crow'].poses, {asleep: {url: 'https://x.test/crow-asleep.webp'}});
  assert.equal('poses' in map.mallard, false);
});

test('local poses are copied into the feeds, and only from inside the poses folder', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flock-poses-'));
  const posesDir = path.join(dir, 'poses');
  const feedDir = path.join(dir, 'feeds');
  await fs.mkdir(path.join(posesDir, 'american-crow'), {recursive: true});
  await fs.writeFile(path.join(dir, 'secret.webp'), 'secret');
  for (const f of ['asleep.webp', 'fly-up.webp', 'fly-down.webp']) await fs.writeFile(path.join(posesDir, 'american-crow', f), `image ${f}`);
  await fs.writeFile(path.join(posesDir, 'manifest.json'), JSON.stringify({
    'american-crow': {asleep: {file: 'asleep.webp'}, flyUp: {file: 'fly-up.webp', ratio: 0.9, bodyY: 0.7}, flyDown: {file: 'fly-down.webp', ratio: 0.7, bodyY: 0.2}},
    'barred-owl': {asleep: {file: 'missing.webp'}},
    '../escape': {asleep: {file: 'asleep.webp'}},
    mallard: {asleep: {file: '../secret.webp'}},
    gull: {asleep: {file: '../../secret.webp'}},
  }));
  /** @type {any[]} */
  const warnings = [];
  const out = await publishLocalPoses({posesDir, feedDir, publicBase: '/bird-feeds', logger: /** @type {any} */ ({warn: (...a) => warnings.push(a)})});
  assert.deepEqual(Object.keys(out), ['american-crow']);
  assert.match(out['american-crow'].poses.asleep.url, /^\/bird-feeds\/poses\/american-crow\/asleep\.webp\?s=\d+$/);
  assert.equal(out['american-crow'].poses.flyUp.ratio, 0.9);
  assert.equal(out['american-crow'].source, null);
  assert.equal(await fs.readFile(path.join(feedDir, 'poses', 'american-crow', 'fly-up.webp'), 'utf8'), 'image fly-up.webp');
  assert.deepEqual((await fs.readdir(path.join(feedDir, 'poses'))).sort(), ['american-crow']);
  assert.equal(warnings.length, 1, 'only the missing owl file is worth a warning');

  // A redrawn pose replaces the published copy and changes its address.
  await fs.writeFile(path.join(posesDir, 'american-crow', 'asleep.webp'), 'a new, longer drawing');
  const again = await publishLocalPoses({posesDir, feedDir, publicBase: '/bird-feeds'});
  assert.notEqual(again['american-crow'].poses.asleep.url, out['american-crow'].poses.asleep.url);
  assert.equal(await fs.readFile(path.join(feedDir, 'poses', 'american-crow', 'asleep.webp'), 'utf8'), 'a new, longer drawing');

  // No manifest at all is the normal case.
  assert.deepEqual(await publishLocalPoses({posesDir: path.join(dir, 'none'), feedDir, publicBase: '/bird-feeds'}), {});
});

/** A tiny RGBA canvas for drawing test birds on. */
function canvas(w, h) {
  const data = Buffer.alloc(w * h * 4);
  return {data, w, h, rect(x0, y0, x1, y1, [r, g, b] = [40, 40, 40]) {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) data.set([r, g, b, 255], (y * w + x) * 4);
  }};
}

test('key specks are cleared without touching pink plumage', () => {
  const c = canvas(4, 1);
  c.rect(0, 0, 0, 0, [255, 0, 255]);    // the key colour
  c.rect(1, 0, 1, 0, [214, 30, 205]);   // an anti-aliased key speck
  c.rect(2, 0, 2, 0, [232, 44, 120]);   // a hummingbird's gorget
  c.rect(3, 0, 3, 0, [255, 105, 180]);  // hot pink
  assert.equal(clearKeySpecks(c.data), 2);
  assert.deepEqual([c.data[3], c.data[7], c.data[11], c.data[15]], [0, 0, 255, 255]);
});

test('the body line is the same whether the wings are up or down', () => {
  // A body 100 wide and 10 tall at rows 50-59, with a wing in the middle columns only.
  const up = canvas(120, 120);
  up.rect(10, 50, 109, 59);
  up.rect(45, 10, 75, 49);            // wing above
  const down = canvas(120, 120);
  down.rect(10, 50, 109, 59);
  down.rect(45, 60, 75, 110);         // wing below
  const a = measure(up.data, 120, 120);
  const b = measure(down.data, 120, 120);
  assert.deepEqual([a.x0, a.y0, a.w, a.h], [10, 10, 100, 50]);
  assert.deepEqual([b.x0, b.y0, b.w, b.h], [10, 50, 100, 61]);
  // In page pixels (same width), the distance from the top of each drawing to the body line differs,
  // but both land on the body's middle row (54.5).
  assert.ok(Math.abs(a.y0 + a.bodyY * a.h - 54.5) < 0.01);
  assert.ok(Math.abs(b.y0 + b.bodyY * b.h - 54.5) < 0.01);
  assert.equal(measure(canvas(8, 8).data, 8, 8), null);
});

test('preparePose: asleep keeps the frame, flight poses are trimmed and measured', async (t) => {
  let sharp;
  try {
    sharp = (await import('sharp')).default;
    await sharp({create: {width: 2, height: 2, channels: 4, background: '#000'}}).png().toBuffer();
  } catch {
    t.skip('sharp is not installed for this platform');
    return;
  }
  const c = canvas(200, 200);
  c.rect(20, 90, 179, 109);
  c.rect(80, 30, 120, 89);
  const png = await sharp(c.data, {raw: {width: 200, height: 200, channels: 4}}).png().toBuffer();
  const asleep = await preparePose(png, 'asleep');
  const meta = await sharp(asleep.buffer).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height, asleep.ratio], ['webp', 512, 512, undefined]);
  const fly = await preparePose(png, 'flyUp');
  const flyMeta = await sharp(fly.buffer).metadata();
  assert.equal(flyMeta.width, 512);
  assert.equal(fly.ratio, 0.5);                       // 160 wide, 80 tall
  assert.ok(Math.abs(fly.bodyY - 0.87) < 0.02);        // the body is the bottom quarter
  await assert.rejects(preparePose(await sharp({create: {width: 8, height: 8, channels: 4, background: {r: 0, g: 0, b: 0, alpha: 0}}}).png().toBuffer(), 'flyDown'), /empty/);
});

test('which poses a bird gets, and the checks a redraw must pass', async () => {
  const {posesFor, checkPose, posePrompt} = await import('../src/poses/generate.js');
  assert.deepEqual(posesFor('American Crow'), ['asleep', 'flyUp', 'flyDown']);
  assert.deepEqual(posesFor('Northern Saw-whet Owl'), ['asleep', 'flyUp', 'flyDown', 'lookLeft', 'lookRight']);
  assert.deepEqual(posesFor('Common Nighthawk'), ['asleep', 'flyUp', 'flyDown'], 'only owls, not everything with a long name');
  const ref = {x0: 300, y0: 150, w: 420, h: 750};
  const ok = {x0: 280, y0: 180, w: 460, h: 722};
  assert.equal(checkPose('asleep', ok, ref, 1024, 'chroma-key'), null);
  assert.equal(checkPose('lookLeft', ok, ref, 1024, 'chroma-key'), null);
  assert.match(checkPose('asleep', ok, ref, 1024, 'passthrough'), /cut-out/);
  assert.match(checkPose('asleep', {...ok, y0: 100}, ref, 1024, 'chroma-key'), /does not stand/);
  assert.match(checkPose('asleep', {x0: 300, y0: 500, w: 300, h: 400}, ref, 1024, 'chroma-key'), /same size/);
  assert.match(checkPose('flyUp', {x0: 0, y0: 100, w: 900, h: 700}, ref, 1024, 'chroma-key'), /off the edge/);
  assert.match(checkPose('flyUp', {x0: 60, y0: 400, w: 900, h: 240}, ref, 1024, 'chroma-key'), /unlikely shape/);
  assert.equal(checkPose('flyDown', {x0: 60, y0: 200, w: 880, h: 700}, ref, 1024, 'chroma-key'), null);
  assert.match(checkPose('flyUp', null, ref, 1024, 'chroma-key'), /empty/);
  assert.match(posePrompt("Anna's Hummingbird", 'asleep'), /The bird is a Anna's Hummingbird\.[\s\S]*asleep/);
});
