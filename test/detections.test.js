import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mapDetectionRow} from '../src/detections/birdnetpi-http.js';
import {mockDetections} from '../src/detections/mock.js';

test('maps BirdNET-Pi column shape (Com_Name / Sci_Name / Date+Time)', () => {
  const d = mapDetectionRow({
    Com_Name: 'Northern Flicker',
    Sci_Name: 'Colaptes auratus',
    Confidence: '0.83',
    Date: '2026-07-11',
    Time: '06:12:00',
  });
  assert.equal(d.commonName, 'Northern Flicker');
  assert.equal(d.scientificName, 'Colaptes auratus');
  assert.equal(d.confidence, 0.83);
  assert.match(d.detectedAt, /^2026-07-11T/);
  assert.equal(d.source, 'birdnetpi');
});

test('maps generic JSON shape (commonName / detectedAt)', () => {
  const d = mapDetectionRow({commonName: 'Robin', detectedAt: '2026-07-11T10:00:00Z', confidence: 0.9});
  assert.equal(d.commonName, 'Robin');
  assert.equal(d.confidence, 0.9);
});

test('returns null when there is no usable name', () => {
  assert.equal(mapDetectionRow({Confidence: 0.9}), null);
});

test('mock detections all fall within the last 24h', () => {
  const now = new Date('2026-07-11T18:00:00Z');
  const rows = mockDetections({now});
  assert.ok(rows.length > 0);
  for (const r of rows) {
    const age = now.getTime() - Date.parse(r.detectedAt);
    assert.ok(age >= 0 && age <= 24 * 3600 * 1000);
  }
});
