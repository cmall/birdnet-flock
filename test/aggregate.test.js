import {test} from 'node:test';
import assert from 'node:assert/strict';
import {aggregateRecentBirds} from '../src/detections/aggregate.js';

const now = new Date('2026-07-11T18:00:00Z');
const iso = (minsAgo) => new Date(now.getTime() - minsAgo * 60000).toISOString();

test('groups by normalized species and counts', () => {
  const rows = aggregateRecentBirds(
    [
      {commonName: 'American Robin', detectedAt: iso(10), confidence: 0.8},
      {commonName: 'american robin', detectedAt: iso(20), confidence: 0.9},
      {commonName: "Steller's Jay", detectedAt: iso(30), confidence: 0.7},
    ],
    {now}
  );
  const robin = rows.find((r) => r.speciesKey === 'american-robin');
  assert.equal(robin.detectionCount, 2);
  assert.equal(robin.highestConfidence, 0.9);
  assert.equal(robin.firstDetectedAt, iso(20));
  assert.equal(robin.lastDetectedAt, iso(10));
});

test('drops detections outside the window and below min confidence', () => {
  const rows = aggregateRecentBirds(
    [
      {commonName: 'Old Bird', detectedAt: iso(60 * 30), confidence: 0.9}, // 30h ago
      {commonName: 'Quiet Bird', detectedAt: iso(5), confidence: 0.2},
      {commonName: 'Good Bird', detectedAt: iso(5), confidence: 0.9},
    ],
    {now, lookbackHours: 24, minConfidence: 0.5}
  );
  assert.deepEqual(rows.map((r) => r.speciesKey), ['good-bird']);
});

test('sorts by count desc then recency, and respects maxSpecies', () => {
  const rows = aggregateRecentBirds(
    [
      {commonName: 'A', detectedAt: iso(10)},
      {commonName: 'B', detectedAt: iso(10)},
      {commonName: 'B', detectedAt: iso(9)},
      {commonName: 'C', detectedAt: iso(1)},
    ],
    {now, maxSpecies: 2}
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].speciesKey, 'b'); // highest count first
});

test('ignores malformed rows', () => {
  const rows = aggregateRecentBirds(
    [{detectedAt: iso(5)}, {commonName: 'X', detectedAt: 'not-a-date'}, null],
    {now}
  );
  assert.equal(rows.length, 0);
});
