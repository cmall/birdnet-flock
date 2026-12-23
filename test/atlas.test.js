import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {mapSquare, openAtlas} from '../src/collector/atlas.js';
import {habits, companions} from '../src/collector/habits.js';
import {openCollectorDb} from '../src/collector/db.js';
await import('../site/bird-map.js');
const {BirdMap} = globalThis;

const atlas = JSON.parse(await fs.readFile(new URL('../src/collector/atlas/birds.json', import.meta.url), 'utf8'));
const HERE = [49.2, -122.9];

test('a house is placed in a map square, never at its position', () => {
  const at = mapSquare(atlas.map, ...HERE);
  assert.deepEqual(at.map(Number.isInteger), [true, true]);
  assert.deepEqual(mapSquare(atlas.map, 49.25, -122.8), at, 'neighbours share a square');
  assert.equal(mapSquare(atlas.map, -33.9, 151.2), null, 'Sydney is off this map');
  assert.equal(mapSquare(atlas.map, null, null), null);
});

test('every bird in the atlas has a map file and a full year', async () => {
  const files = new Set(await fs.readdir(new URL('../src/collector/atlas/', import.meta.url)));
  for (const [slug, b] of Object.entries(atlas.birds)) {
    assert.ok(files.has(`${slug}.webp`), slug);
    assert.equal(b.where.length, 48);
    assert.equal(b.track.length, 48);
    assert.ok(b.where.flat().every((i) => atlas.regions[i]), slug);
  }
});

test('a bird\'s map is copied into the feeds when it is first heard', async () => {
  const feedDir = await fs.mkdtemp(path.join(os.tmpdir(), 'birds-atlas-'));
  const a = await openAtlas({feedDir, publicBase: '/bird-feeds'});
  const rufous = await a.bird('selasphorus-rufus');
  assert.match(rufous.map.url, /^\/bird-feeds\/maps\/selasphorus-rufus\.webp\?s=\d+$/);
  await fs.access(path.join(feedDir, 'maps/selasphorus-rufus.webp'));
  assert.equal(await a.bird('not-a-bird'), null);
});

const summer = Array.from({length: 48}, (_, w) => (w >= 10 && w <= 31 ? 0.9 : 0));
const map = (slug) => ({regions: atlas.regions, ...atlas.birds[slug]});

test('the story says where a bird is and when it will be back', () => {
  const tell = (curve, week, slug = 'selasphorus-rufus') => BirdMap.story({name: 'Rufous Hummingbird', house: 'Hillcrest', map: map(slug), curve, week});
  const away = tell(summer, 46);
  assert.equal(away.title, 'Away for now');
  assert.match(away.text, /look for them in Mexico/);
  assert.match(away.text, /back around Hillcrest in mid March/);
  assert.equal(tell(summer, 20).title, 'Here now');
  assert.equal(tell(summer, 11).title, 'Just arriving');
  assert.equal(tell(summer, 30).title, 'Leaving soon');
  assert.equal(tell(summer, 8).title, 'Back very soon');
  assert.equal(tell(Array(48).fill(0.9), 5).title, 'Here all year');
  assert.equal(tell(Array(48).fill(0.05), 5).title, 'A rare visitor');
  const winter = summer.map((v) => 0.9 - v);
  assert.match(tell(winter, 0).text, /stay until mid March/, 'a season across the new year');
  const owl = BirdMap.story({name: 'Great Horned Owl', house: 'Hillcrest', map: map('bubo-virginianus'), curve: winter, week: 20});
  assert.equal(owl.title, 'Harder to find just now', 'a bird that does not travel never leaves');
  assert.doesNotMatch(owl.text, /back|left/);
  const twice = Array.from({length: 48}, (_, w) => ((w > 12 && w < 18) || (w > 30 && w < 36) ? 0.8 : 0));
  assert.match(tell(twice, 14).text, /pass through again from/);
});

test('stages of the journey, and none for a bird that stays put', () => {
  const t = atlas.birds['selasphorus-rufus'].track;
  assert.equal(BirdMap.stage(t, 1).key, 'winter');
  assert.equal(BirdMap.stage(t, 11).key, 'north');
  assert.equal(BirdMap.stage(t, 18).key, 'summer');
  assert.equal(BirdMap.stage(t, 32).key, 'south');
  assert.equal(BirdMap.stage(atlas.birds['calypte-anna'].track, 10), null);
});

test('plain words: weeks, plurals and facts', () => {
  assert.equal(BirdMap.weekOf('2026-01-01'), 0);
  assert.equal(BirdMap.weekOf('2026-12-31'), 47);
  assert.equal(BirdMap.weekName(47), 'late December');
  assert.equal(BirdMap.many('Canada Goose'), 'Canada Geese');
  assert.equal(BirdMap.many('Black-capped Chickadee'), 'Black-capped Chickadees');
  assert.equal(BirdMap.many('Cedar Waxwing'), 'Cedar Waxwings');
  assert.equal(BirdMap.many('Common Goldfinch'), 'Common Goldfinches');
  const f = BirdMap.facts({grams: 10.8, diet: [['insects', 60], ['fruit', 20]], population: {direction: 'down', percent: -48, where: 'in British Columbia', since: 1970}, iucn: 'least concern'}, 13);
  assert.deepEqual(f.map((x) => x.value), ['13 cm', '11 grams', 'Insects', 'Fewer now']);
  assert.equal(f[3].label, 'down by about half in British Columbia since 1970');
  assert.equal(BirdMap.facts({population: {direction: 'unclear', percent: -40}}).length, 0, 'an uncertain trend is not reported');
});

test('habits: hours, months, and arrivals only after a real absence', () => {
  const d = (localDate, localTime) => ({localDate, localTime});
  const listened = Array.from({length: 200}, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  const h = habits({listened, detections: [d('2026-03-20', '07:10:00'), d('2026-03-20', '07:50:00'), d('2026-03-21', '07:05:00'), d('2026-03-28', '09:05:00'), d('2026-06-10', '19:00:00')]});
  assert.equal(h.hours[7], 2, 'one hour of one morning counts once');
  assert.equal(h.months[2], 3);
  assert.equal(h.listening[0], 31);
  assert.deepEqual(h.arrivals, ['2026-03-20'], 'a single visit in June is not an arrival');
});

test('companions are birds heard together more than chance', async () => {
  const db = await openCollectorDb(':memory:');
  db.ensureStation('home');
  const rows = [];
  const add = (day, hour, commonName, sciName) => rows.push({rowid: rows.length + 1, date: `2026-05-${String(day).padStart(2, '0')}`, time: `${String(hour).padStart(2, '0')}:00:00`, detectedAt: 'x', commonName, sciName, speciesKey: sciName, confidence: 0.9, fileName: null});
  for (let day = 1; day <= 28; day++) {
    for (const hour of [7, 8, 9, 10]) add(day, hour, 'Crow', 'crow');          // always about
    if (day % 2) { add(day, 7, 'Chickadee', 'chickadee'); add(day, 7, 'Kinglet', 'kinglet'); }
  }
  db.insertDetections('home', rows);
  const out = companions(db.companyKept('home', 'chickadee', 0.7));
  assert.deepEqual(out.map((c) => c.commonName), ['Kinglet']);
});
