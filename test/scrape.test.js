import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseTodaysDetections} from '../src/detections/birdnetpi-scrape.js';

// Fixture modelled on BirdNET-Pi's todays_detections.php?ajax_detections=true
// legacy-mode output (one <tr> per detection).
const FIXTURE = `
<table>
<tr class="relative" id="1">
  <td>14:45:33<br></td>
  <td id="recent_detection_middle_td"><div><div></div><div><form action="" method="GET">
    <input type="hidden" name="view" value="Species Stats">
    <button class="a2" type="submit" name="species" value="American Crow">American Crow</button>
    <br><i>Corvus brachyrhynchos<br></i><br></div></form></div></td>
  <td><b>Confidence:</b>86%<br></td>
</tr>
<tr class="relative" id="2">
  <td>09:12:07<br></td>
  <td id="recent_detection_middle_td"><div><div></div><div><form action="" method="GET">
    <button class="a2" type="submit" name="species" value="Steller&#039;s Jay">Steller's Jay</button>
    <br><i>Cyanocitta stelleri<br></i><br></div></form></div></td>
  <td><b>Confidence:</b>72%<br></td>
</tr>
</table>`;

test('parses species, scientific name, confidence and time', () => {
  const rows = parseTodaysDetections(FIXTURE, {date: '2026-07-11'});
  assert.equal(rows.length, 2);
  assert.equal(rows[0].commonName, 'American Crow');
  assert.equal(rows[0].scientificName, 'Corvus brachyrhynchos');
  assert.equal(rows[0].confidence, 0.86);
  assert.equal(rows[0].detectedAt, '2026-07-11T14:45:33');
  assert.equal(rows[0].source, 'birdnetpi-scrape');
});

test('decodes HTML entities in names (apostrophes)', () => {
  const rows = parseTodaysDetections(FIXTURE, {date: '2026-07-11'});
  assert.equal(rows[1].commonName, "Steller's Jay");
  assert.equal(rows[1].confidence, 0.72);
});

test('ignores non-detection rows / empty input', () => {
  assert.equal(parseTodaysDetections('<tr><td>no species here</td></tr>').length, 0);
  assert.equal(parseTodaysDetections('').length, 0);
});
