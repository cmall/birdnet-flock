import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildSeed, layoutScene} from '../src/scene/layout.js';
import {getProfileConfig} from '../src/profiles.js';

const birds = [
  {speciesKey: 'black-capped-chickadee', commonName: 'Black-capped Chickadee', animationProfile: 'small-perching-bird'},
  {speciesKey: 'stellers-jay', commonName: "Steller's Jay", animationProfile: 'crow-or-jay'},
  {speciesKey: 'annas-hummingbird', commonName: "Anna's Hummingbird", animationProfile: 'hummingbird'},
  {speciesKey: 'northern-flicker', commonName: 'Northern Flicker', animationProfile: 'woodpecker'},
];

test('buildSeed is order-independent', () => {
  const a = buildSeed({styleVersion: 1, speciesKeys: ['b', 'a', 'c'], date: '2026-07-11'});
  const b = buildSeed({styleVersion: 1, speciesKeys: ['c', 'b', 'a'], date: '2026-07-11'});
  assert.equal(a, b);
});

test('layout is deterministic for a given seed', () => {
  const seed = buildSeed({styleVersion: 1, speciesKeys: birds.map((b) => b.speciesKey), date: '2026-07-11'});
  const one = layoutScene(birds, {seed, maxVisible: 4});
  const two = layoutScene(birds, {seed, maxVisible: 4});
  assert.deepEqual(one, two);
});

test('respects maxVisible', () => {
  const seed = 'x';
  assert.equal(layoutScene(birds, {seed, maxVisible: 2}).length, 2);
});

test('each bird is placed in a zone valid for its profile', () => {
  const seed = 'zones';
  const items = layoutScene(birds, {seed, maxVisible: 4});
  for (const item of items) {
    const habitats = getProfileConfig(item.fallbackProfile).habitats;
    assert.ok(
      habitats.includes(item.zone),
      `${item.speciesKey} placed in ${item.zone}, not in ${habitats.join(',')}`
    );
  }
});

test('produces sane percentage coordinates and scales', () => {
  const items = layoutScene(birds, {seed: 'coords', maxVisible: 4});
  for (const item of items) {
    assert.ok(item.xPercent >= 0 && item.xPercent <= 100);
    assert.ok(item.yPercent >= 0 && item.yPercent <= 100);
    assert.ok(item.scale > 0 && item.scale < 3);
    assert.ok(item.opacity > 0 && item.opacity <= 1);
  }
});
