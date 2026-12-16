import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSpeciesKey, sanitizeName, normalizeSpecies} from '../src/species/normalize.js';

test('canonical examples', () => {
  assert.equal(normalizeSpeciesKey('Black-capped Chickadee'), 'black-capped-chickadee');
  assert.equal(normalizeSpeciesKey("Steller's Jay"), 'stellers-jay');
  assert.equal(normalizeSpeciesKey("Anna's Hummingbird"), 'annas-hummingbird');
});

test('case / punctuation / accents collapse to one key', () => {
  assert.equal(
    normalizeSpeciesKey('  black-CAPPED   chickadee '),
    normalizeSpeciesKey('Black-capped Chickadee')
  );
  assert.equal(normalizeSpeciesKey('Río Grande Turkey'), 'rio-grande-turkey');
  assert.equal(normalizeSpeciesKey('Ruby–throated Hummingbird'), 'ruby-throated-hummingbird');
});

test('curly and straight apostrophes both drop out', () => {
  assert.equal(normalizeSpeciesKey('Steller’s Jay'), 'stellers-jay');
});

test('empty / junk falls back to a stable key', () => {
  assert.equal(normalizeSpeciesKey(''), 'unknown-species');
  assert.equal(normalizeSpeciesKey('---'), 'unknown-species');
});

test('sanitizeName strips control chars and length-limits', () => {
  assert.equal(sanitizeName('  Robin  '), 'Robin');
  assert.equal(sanitizeName('x'.repeat(500)).length, 120);
});

test('normalizeSpecies preserves names and provides a fallback common name', () => {
  const s = normalizeSpecies({commonName: "Steller's Jay", scientificName: 'Cyanocitta stelleri'});
  assert.equal(s.speciesKey, 'stellers-jay');
  assert.equal(s.commonName, "Steller's Jay");
  assert.equal(s.scientificName, 'Cyanocitta stelleri');
  assert.equal(normalizeSpecies({commonName: ''}).commonName, 'Unknown Bird');
});
