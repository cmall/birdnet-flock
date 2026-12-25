import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {zonedToUtc, localDate, addDays} from '../src/collector/time.js';
import {groupVisits, summarizeDay} from '../src/collector/visits.js';
import {parseStations, loadCollectorConfig, renameHouse} from '../src/collector/config.js';
import {mapCursorRow, mapWindowRow, createBirdNetPiAdapter} from '../src/collector/adapters/birdnet-pi.js';
import {openCollectorDb} from '../src/collector/db.js';
import {createWikipedia} from '../src/collector/wikipedia.js';
import {runCollect} from '../src/collector/index.js';
import {loadConfig} from '../src/config.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
const html = () => new Response('<html>BirdNET-Pi</html>', {status: 200, headers: {'content-type': 'text/html'}});

// ---- time --------------------------------------------------------------------

test('station-local time converts to UTC across DST', () => {
  // Toronto is used because its rules are stable across tzdata releases.
  assert.equal(zonedToUtc('2026-12-13', '07:42:10', 'America/Toronto')?.toISOString(), '2026-12-13T12:42:10.000Z');
  assert.equal(zonedToUtc('2026-07-01', '07:42:10', 'America/Toronto')?.toISOString(), '2026-07-01T11:42:10.000Z');
  assert.equal(zonedToUtc('2026-07-01', '07:42', 'America/Vancouver')?.toISOString(), '2026-07-01T14:42:00.000Z');
  assert.equal(zonedToUtc('nope', '07:42', 'America/Toronto'), null);
});

test('localDate and addDays', () => {
  assert.equal(localDate(new Date('2026-12-14T03:00:00Z'), 'America/Toronto'), '2026-12-13');
  assert.equal(localDate(new Date('2026-12-14T05:00:00Z'), 'America/Toronto'), '2026-12-14');
  assert.equal(addDays('2026-03-01', -2), '2026-02-27');
});

// ---- visits ------------------------------------------------------------------

const det = (time, over = {}) => ({
  detectedAt: `2026-12-13T${time}.000Z`,
  localTime: time,
  commonName: 'Song Sparrow',
  sciName: 'Melospiza melodia',
  speciesKey: 'song-sparrow',
  confidence: 0.8,
  ...over,
});

test('detections within the gap are one visit', () => {
  const visits = groupVisits([det('07:00:00'), det('07:04:00'), det('07:13:00'), det('09:00:00')], {gapMinutes: 10});
  assert.equal(visits.length, 2);
  assert.deepEqual([visits[0].startLocal, visits[0].endLocal, visits[0].detections], ['07:00', '07:13', 3]);
  assert.equal(visits[1].startLocal, '09:00');
});

test('a day is summarized per species, newest visitor first', () => {
  const jay = {commonName: "Steller's Jay", sciName: 'Cyanocitta stelleri', speciesKey: 'stellers-jay'};
  const birds = summarizeDay([det('07:00:00'), det('15:10:00', {confidence: 0.95}), det('16:00:00', jay)]);
  assert.deepEqual(birds.map((b) => b.speciesKey), ['stellers-jay', 'song-sparrow']);
  const sparrow = birds[1];
  assert.equal(sparrow.visitCount, 2);
  assert.equal(sparrow.firstHeardLocal, '07:00');
  assert.equal(sparrow.lastHeardLocal, '15:10');
  assert.equal(sparrow.highestConfidence, 0.95);
});

// ---- config ------------------------------------------------------------------

test('station list is validated', () => {
  const ok = parseStations([{id: 'home', baseUrl: 'https://birdnet.example.org/', timezone: 'America/Vancouver'}]);
  assert.equal(ok[0].baseUrl, 'https://birdnet.example.org');
  assert.equal(ok[0].minConfidence, 0.7);
  assert.equal(parseStations([{id: 'a', baseUrl: 'https://pi.test', timezone: 'UTC', siteUrl: 'https://a.test/x'}])[0].siteUrl, 'https://a.test');
  assert.throws(() => parseStations([{id: 'a', baseUrl: 'https://a.test', timezone: 'UTC', siteUrl: 'https://a.test'}]), /different hosts/);
  assert.throws(() => parseStations([{id: 'Home!', baseUrl: 'https://x.test', timezone: 'America/Vancouver'}]), /slug/);
  assert.throws(() => parseStations([{id: 'a', baseUrl: 'https://x.test', timezone: 'Mars/Olympus'}]), /time zone/);
  assert.throws(() => parseStations([{id: 'a', baseUrl: 'https://x.test', timezone: 'UTC'}, {id: 'a', baseUrl: 'https://y.test', timezone: 'UTC'}]), /duplicate/);
});

// ---- adapter -----------------------------------------------------------------

test('cursor rows are mapped and unsafe file names dropped', () => {
  const r = mapCursorRow({rowid: 7, Date: '2026-12-13', Time: '07:42:10', Com_Name: "Steller's Jay", Sci_Name: 'Cyanocitta stelleri', Confidence: 0.91, File_Name: 'Stellers_Jay-91-2026-12-13-birdnet-07:42:10.mp3'});
  assert.equal(r.rowid, 7);
  assert.equal(r.fileName, 'Stellers_Jay-91-2026-12-13-birdnet-07:42:10.mp3');
  assert.equal(mapCursorRow({rowid: 8, Date: '2026-12-13', Time: '07:42:10', Com_Name: 'X', File_Name: '../../etc/passwd'}).fileName, null);
  assert.equal(mapCursorRow({rowid: 9, Date: 'bad', Time: '07:42:10', Com_Name: 'X'}), null);
  assert.equal(mapWindowRow({commonName: 'Robin', scientificName: 'Turdus migratorius', confidence: 0.8, detectedAt: '2026-12-13T07:42:10'}).time, '07:42:10');
});

test('adapter pages the cursor shim and falls back to the window shim', async () => {
  const station = parseStations([{id: 'home', baseUrl: 'https://pi.test', timezone: 'America/Vancouver'}])[0];
  const calls = [];
  const withShim = createBirdNetPiAdapter({
    station,
    fetchImpl: async (url) => {
      calls.push(String(url));
      return json({rows: [{rowid: 5, Date: '2026-12-13', Time: '07:00:00', Com_Name: 'Robin', Sci_Name: 'Turdus migratorius', Confidence: 0.8, File_Name: null}], hasMore: true});
    },
  });
  const page = await withShim.fetchSince(4, 1);
  assert.equal(calls[0], 'https://pi.test/detections-since.php?since=4&limit=1');
  assert.deepEqual([page.mode, page.nextCursor, page.hasMore, page.rows.length], ['cursor', 5, true, 1]);

  const noShim = createBirdNetPiAdapter({
    station,
    fetchImpl: async (url) =>
      String(url).includes('detections-since')
        ? html()
        : json({detections: [{commonName: 'Robin', scientificName: 'Turdus migratorius', confidence: 0.8, detectedAt: '2026-12-13T07:00:00'}]}),
  });
  const win = await noShim.fetchSince(0, 100);
  assert.deepEqual([win.mode, win.nextCursor, win.hasMore, win.rows.length], ['window', 0, false, 1]);

  const blocked = createBirdNetPiAdapter({station, fetchImpl: async () => new Response('', {status: 302, headers: {location: 'https://x.cloudflareaccess.com'}})});
  await assert.rejects(() => blocked.fetchSince(0, 100), /redirected/);

  assert.equal(
    withShim.clipUrls({date: '2026-12-13', fileName: 'Stellers_Jay-91-2026-12-13-birdnet-07:42:10.mp3'}).audioUrl,
    'https://pi.test/By_Date/2026-12-13/Stellers_Jay/Stellers_Jay-91-2026-12-13-birdnet-07%3A42%3A10.mp3'
  );
});

// ---- db ----------------------------------------------------------------------

test('detections are stored once; a later cursor row enriches a window row', async () => {
  const db = await openCollectorDb(':memory:');
  const row = {rowid: null, date: '2026-12-13', time: '07:00:00', detectedAt: '2026-12-13T15:00:00.000Z', commonName: 'Robin', sciName: 'Turdus migratorius', speciesKey: 'robin', confidence: 0.8, fileName: null};
  assert.equal(db.insertDetections('home', [row]).inserted, 1);
  assert.equal(db.insertDetections('home', [row]).inserted, 0);
  assert.equal(db.insertDetections('home', [{...row, rowid: 12, fileName: 'Robin-80-2026-12-13-birdnet-07:00:00.mp3'}]).inserted, 0);
  const stored = db.detectionsForDay('home', '2026-12-13', 0.7);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].fileName, 'Robin-80-2026-12-13-birdnet-07:00:00.mp3');
  assert.equal(db.detectionsForDay('home', '2026-12-13', 0.9).length, 0);
  assert.equal(db.allSpecies().length, 1);
  db.close();
});

// ---- wikipedia ---------------------------------------------------------------

test('wikipedia resolves through Wikidata, then the scientific name, then gives up', async () => {
  const summary = (title) => json({type: 'standard', title, extract: 'A bird.', content_urls: {desktop: {page: `https://en.wikipedia.org/wiki/${title}`}}, thumbnail: {source: 'https://upload.test/a.jpg', width: 3, height: 4}});
  const viaWikidata = createWikipedia({
    userAgent: 'test',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('list=search')) return json({query: {search: [{title: 'Q1'}]}});
      if (u.includes('wbgetentities')) return json({entities: {Q1: {sitelinks: {enwiki: {title: "Steller's jay"}}}}});
      return summary("Steller's jay");
    },
  });
  const a = await viaWikidata.resolve('Cyanocitta stelleri');
  assert.deepEqual([a.status, a.via, a.title, a.photo.width], ['ok', 'wikidata', "Steller's jay", 3]);

  const viaName = createWikipedia({
    userAgent: 'test',
    fetchImpl: async (url) => (String(url).includes('wikidata.org') ? json({query: {search: []}}) : summary('Turdus migratorius')),
  });
  assert.equal((await viaName.resolve('Turdus migratorius')).via, 'scientific-name');

  const none = createWikipedia({
    userAgent: 'test',
    fetchImpl: async (url) => (String(url).includes('wikidata.org') ? json({query: {search: []}}) : json({}, 404)),
  });
  assert.equal((await none.resolve('Nonexistus birdus')).status, 'missing');
});

// ---- the whole run -----------------------------------------------------------

test('collect: polls, backfills from the cursor, survives a dead station, writes feeds', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'collector-'));
  const config = loadConfig();
  const cc = {...loadCollectorConfig(config, {}), feedDir: path.join(dir, 'feeds'), dbFile: ':memory:', wikipediaOverridesFile: path.join(dir, 'none.json'), pageSize: 2, weatherUrl: 'https://weather.test/v1/forecast', weatherCacheFile: path.join(dir, 'weather-cache.json'), illustrationsUrl: 'https://art.test/birds.json', illustrationsCacheFile: path.join(dir, 'art-cache.json'), airUrl: 'https://air.test/v1/air-quality', auroraUrl: 'https://kp.test/kp.json', posesDir: path.join(dir, 'poses')};
  const stations = parseStations([
    {id: 'home', label: 'Home', baseUrl: 'https://home.test', timezone: 'America/Toronto', color: '#b8336a', latitude: 43.6532, longitude: -79.3832},
    {id: 'parents', label: 'Parents', baseUrl: 'https://parents.test', timezone: 'America/Halifax', access: true},
  ]);
  const piRows = [
    {rowid: 1, Date: '2026-12-12', Time: '16:00:00', Com_Name: 'Song Sparrow', Sci_Name: 'Melospiza melodia', Confidence: 0.9, File_Name: 'Song_Sparrow-90-2026-12-12-birdnet-16:00:00.mp3'},
    {rowid: 2, Date: '2026-12-13', Time: '07:42:10', Com_Name: "Steller's Jay", Sci_Name: 'Cyanocitta stelleri', Confidence: 0.91, File_Name: 'Stellers_Jay-91-2026-12-13-birdnet-07:42:10.mp3'},
    {rowid: 3, Date: '2026-12-13', Time: '07:45:00', Com_Name: "Steller's Jay", Sci_Name: 'Cyanocitta stelleri', Confidence: 0.95, File_Name: 'Stellers_Jay-95-2026-12-13-birdnet-07:45:00.mp3'},
    {rowid: 4, Date: '2026-12-13', Time: '09:00:00', Com_Name: 'Song Sparrow', Sci_Name: 'Melospiza melodia', Confidence: 0.4, File_Name: null},
  ];
  let parentsUp = false;
  const weatherQueries = [];
  const airQueries = [];
  const homeTokens = new Set();
  process.env.BIRD_STATION_TOKEN_HOME = 's3cret';
  const seenHeaders = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(String(url));
    if (u.host === 'parents.test') {
      seenHeaders.push(init.headers);
      if (!parentsUp) throw new Error('connect ECONNREFUSED');
      return json({rows: [], hasMore: false});
    }
    if (u.host === 'home.test') homeTokens.add(init.headers['X-Birds-Token']);
    if (u.host === 'home.test' && u.pathname === '/detections-since.php') {
      const since = Number(u.searchParams.get('since'));
      const limit = Number(u.searchParams.get('limit'));
      const rows = piRows.filter((r) => r.rowid > since).slice(0, limit);
      return json({rows, hasMore: rows.length === limit});
    }
    if (u.host === 'home.test' && u.pathname.endsWith('.mp3')) return new Response('mp3', {headers: {'content-type': 'audio/mpeg'}});
    if (u.host === 'home.test' && u.pathname.endsWith('.png')) return new Response('png', {headers: {'content-type': 'image/png'}});
    if (u.host === 'www.wikidata.org') return json({query: {search: []}});
    if (u.host === 'air.test') {
      airQueries.push(u.searchParams);
      return json({current: {pm2_5: 91.4}});
    }
    if (u.host === 'kp.test') return json([['time_tag', 'Kp', 'a_running', 'station_count'], ['2026-12-12 15:00:00', '4.33', '27', '8'], ['2026-12-12 18:00:00', '7.67', '80', '8']]);
    if (u.host === 'weather.test') {
      weatherQueries.push(u.searchParams);
      return json({current: {time: 1797192000, temperature_2m: 3.6, weather_code: 61, cloud_cover: 96.2, wind_speed_10m: 11.4, wind_direction_10m: 271.6}, daily: {sunrise: [1797165900, 1797252330], sunset: [1797197940, 1797284350]}});
    }
    if (u.host === 'art.test') return json({birds: [{speciesKey: 'stellers-jay', image: {url: 'https://art.test/jay.webp', thumbnailUrl: 'https://art.test/jay-t.webp', baseline: 0.85, relativeScale: 1.1}}, {speciesKey: 'no-art', image: null}]});
    if (u.host === 'en.wikipedia.org') {
      return u.pathname.includes('Melospiza') ? json({}, 404) : json({type: 'standard', title: "Steller's jay", extract: 'A jay.', content_urls: {desktop: {page: 'https://en.wikipedia.org/wiki/Steller%27s_jay'}}});
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  const db = await openCollectorDb(':memory:');
  const now = new Date('2026-12-13T20:00:00Z'); // mid-afternoon at both stations
  const out = await runCollect({config, collectorConfig: cc, stations, db, fetchImpl}, {now});

  assert.deepEqual(out.stations.map((s) => [s.id, s.ok]), [['home', true], ['parents', false]]);
  assert.equal(out.stations[0].inserted, 4);
  assert.equal(db.getStation('home').cursor, 4);
  assert.deepEqual(out.wikiMissing, ['Melospiza melodia']);
  assert.equal(seenHeaders[0]['CF-Access-Client-Id'], undefined); // no token configured
  // The add-on's shared secret goes to its own station only.
  assert.deepEqual([...homeTokens], ['s3cret']);
  assert.equal(seenHeaders[0]['X-Birds-Token'], undefined);
  delete process.env.BIRD_STATION_TOKEN_HOME;

  const read = async (rel) => JSON.parse(await fs.readFile(path.join(cc.feedDir, rel), 'utf8'));
  const today = await read('home/today.json');
  assert.equal(today.date, '2026-12-13');
  assert.deepEqual(today.birds.map((b) => b.speciesKey), ['stellers-jay']); // the 0.4 sparrow is under the floor
  const jay = today.birds[0];
  // The station is one day old, so nothing is flagged as new or rare yet.
  assert.deepEqual([jay.visitCount, jay.detectionCount, jay.firstHeardLocal, jay.lastHeardLocal, jay.firstEver, jay.rare, jay.daysHeard], [1, 2, '07:42', '07:45', false, false, 1]);
  assert.equal(jay.firstHeardAt, '2026-12-13T12:42:10.000Z');
  assert.equal(jay.clip.audioUrl, '/bird-feeds/clips/home/2026-12-13/stellers-jay.mp3');
  assert.equal(jay.clip.spectrogramUrl, '/bird-feeds/clips/home/2026-12-13/stellers-jay.png');
  assert.equal(today.previousDay.date, '2026-12-12');
  assert.equal(await fs.readFile(path.join(cc.feedDir, 'clips/home/2026-12-13/stellers-jay.mp3'), 'utf8'), 'mp3');

  assert.deepEqual((await read('home/days/index.json')).days.map((d) => d.date), ['2026-12-13', '2026-12-12']);
  const species = await read('species/cyanocitta-stelleri.json');
  assert.equal(species.wikipedia.title, "Steller's jay");
  assert.equal(species.houses.home.days[0].visitCount, 1);
  assert.equal((await read('species/melospiza-melodia.json')).wikipedia, null);

  assert.deepEqual((await read('illustrations.json')).illustrations, {'stellers-jay': {url: 'https://art.test/jay.webp', thumbnailUrl: 'https://art.test/jay-t.webp', baseline: 0.85, relativeScale: 1.1, kind: 'generated', lengthCm: 31}});
  assert.deepEqual(out.sizeMissing, []);

  // Every bird the house has heard: the under-the-floor sparrow detection doesn't count.
  const everyone = await read('home/birds.json');
  assert.deepEqual(everyone.birds.map((b) => [b.speciesKey, b.daysHeard, b.firstHeardDate, b.lastHeardDate]), [['stellers-jay', 1, '2026-12-13', '2026-12-13'], ['song-sparrow', 1, '2026-12-12', '2026-12-12']]);
  assert.equal(everyone.count, 2);

  const index = await read('stations.json');
  assert.deepEqual(index.stations.map((s) => [s.id, s.online, s.speciesToday]), [['home', true, 1], ['parents', false, 0]]);
  assert.equal(index.stations[0].speciesEver, 2);
  assert.equal((await read('parents/today.json')).birds.length, 0);

  // Weather: only for the station with a position, rounded on the way out and never published.
  assert.equal(weatherQueries.length, 1);
  assert.deepEqual([weatherQueries[0].get('latitude'), weatherQueries[0].get('longitude')], ['43.65', '-79.38']);
  const w = index.stations[0].weather;
  assert.deepEqual([w.temperatureC, w.condition, w.summary, w.cloudCover, w.windKph], [4, 'rain', 'Light rain', 96, 11]);
  assert.equal(w.sunrise[0], '2026-12-13T12:45:00.000Z');
  assert.equal(index.stations[1].weather, null);
  // The sky's extras: wind direction, smoke from the air-quality feed, aurora from the Kp index.
  assert.equal(w.windFromDeg, 272);
  assert.equal(w.smoke, 'smoke');
  assert.equal(w.aurora, 0.67, 'Kp 7.67 at 43.65°N: a storm strong enough to show');
  assert.deepEqual([airQueries.length, airQueries[0].get('latitude'), airQueries[0].get('current')], [1, '43.65', 'pm2_5']);
  assert.deepEqual(index.site, {animations: true});
  assert.equal(index.stations[0].southern, false);
  assert.equal(JSON.stringify(index).includes('43.6'), false, 'no part of a position is published');
  assert.ok(!JSON.stringify(index).includes('43.6'));

  // Second run: nothing new at home, parents comes back, token is sent only there.
  parentsUp = true;
  const out2 = await runCollect(
    {config, collectorConfig: {...cc, accessClientId: 'id', accessClientSecret: 'secret'}, stations, db, fetchImpl},
    {now: new Date('2026-12-13T21:00:00Z')}
  );
  assert.deepEqual(out2.stations.map((s) => [s.id, s.ok, s.inserted]), [['home', true, 0], ['parents', true, 0]]);
  assert.equal(seenHeaders.at(-1)['CF-Access-Client-Id'], 'id');
  assert.equal((await read('stations.json')).stations[1].online, true);

  // A settled station: a regular for thirty days, then a newcomer, then the newcomer once more.
  {
    const db2 = await openCollectorDb(':memory:');
    const row = (date, name, sci) => ({rowid: null, date, time: '08:00:00', detectedAt: `${date}T13:00:00.000Z`, commonName: name, sciName: sci, speciesKey: name.toLowerCase().replace(/ /g, '-'), confidence: 0.9, fileName: null});
    const days = Array.from({length: 30}, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
    db2.insertDetections('home', [...days.map((d) => row(d, 'Song Sparrow', 'Melospiza melodia')), row('2026-11-30', 'Bald Eagle', 'Haliaeetus leucocephalus'), row('2026-12-01', 'Bald Eagle', 'Haliaeetus leucocephalus'), row('2026-12-01', 'Song Sparrow', 'Melospiza melodia')]);
    const quiet = async () => new Response('{}', {status: 404});
    await runCollect({config, collectorConfig: {...cc, feedDir: path.join(dir, 'feeds2'), weatherUrl: 'off', illustrationsUrl: 'off', clipsEnabled: false}, stations: [stations[0]], db: db2, fetchImpl: quiet}, {now: new Date('2026-12-01T20:00:00Z'), rebuild: true, wikipedia: false});
    const day = async (d) => Object.fromEntries(JSON.parse(await fs.readFile(path.join(dir, 'feeds2/home/days', `${d}.json`), 'utf8')).birds.map((b) => [b.speciesKey, [b.firstEver, b.rare, b.daysHeard]]));
    assert.deepEqual(await day('2026-11-30'), {'bald-eagle': [true, false, 2], 'song-sparrow': [false, false, 31]});
    assert.deepEqual(await day('2026-12-01'), {'bald-eagle': [false, true, 2], 'song-sparrow': [false, false, 31]});
    assert.deepEqual((await day('2026-11-05'))['song-sparrow'], [false, false, 31]); // inside the settling-in fortnight
    db2.close();
  }

  // A rate-limited Wikipedia stops the lookups for this run and leaves them for the next.
  {
    const db4 = await openCollectorDb(':memory:');
    const row = (name, sci) => ({rowid: null, date: '2026-12-01', time: '08:00:00', detectedAt: '2026-12-01T13:00:00.000Z', commonName: name, sciName: sci, speciesKey: name.toLowerCase(), confidence: 0.9, fileName: null});
    db4.insertDetections('home', [row('Crow', 'Corvus a'), row('Robin', 'Turdus b'), row('Wren', 'Troglodytes c')]);
    let asked = 0;
    const limited = async (url) => { if (String(url).includes('wikidata.org')) asked++; return new Response('{}', {status: 429}); };
    const out4 = await runCollect({config, collectorConfig: {...cc, feedDir: path.join(dir, 'feeds4'), weatherUrl: 'off', illustrations: 'none', clipsEnabled: false}, stations: [stations[0]], db: db4, fetchImpl: limited}, {now: new Date('2026-12-01T20:00:00Z')});
    assert.equal(asked, 1);
    assert.equal(out4.wikiResolved, 0);
    assert.equal(db4.allSpecies().filter((s) => s.wikiCheckedAt).length, 0);
    db4.close();
  }

  // Pictures without a generator: Wikipedia's lead photo, or nothing at all.
  {
    const db3 = await openCollectorDb(':memory:');
    db3.insertDetections('home', [{rowid: 1, date: '2026-12-01', time: '08:00:00', detectedAt: '2026-12-01T13:00:00.000Z', commonName: "Steller's Jay", sciName: 'Cyanocitta stelleri', speciesKey: 'stellers-jay', confidence: 0.9, fileName: null}]);
    db3.saveWiki('Cyanocitta stelleri', {status: 'ok', title: "Steller's jay", url: 'https://en.wikipedia.org/wiki/Steller%27s_jay', extract: 'A jay.', photo: {url: 'https://upload.test/jay.jpg', width: 330, height: 220}}, '2026-12-01T00:00:00Z');
    const quiet = async () => new Response('{}', {status: 404});
    const pictures = async (illustrations) => {
      const feedDir = path.join(dir, `feeds-${illustrations}`);
      await runCollect({config, collectorConfig: {...cc, feedDir, weatherUrl: 'off', illustrationsUrl: '', illustrations, clipsEnabled: false}, stations: [stations[0]], db: db3, fetchImpl: quiet}, {now: new Date('2026-12-01T20:00:00Z'), wikipedia: false});
      return JSON.parse(await fs.readFile(path.join(feedDir, 'illustrations.json'), 'utf8')).illustrations;
    };
    assert.deepEqual(await pictures('wikipedia'), {'stellers-jay': {url: 'https://upload.test/jay.jpg', thumbnailUrl: 'https://upload.test/jay.jpg', kind: 'photo', credit: 'Photo from Wikipedia', pageUrl: 'https://en.wikipedia.org/wiki/Steller%27s_jay', lengthCm: 31}});
    assert.deepEqual(await pictures(''), await pictures('wikipedia')); // nothing to read drawings from, so photos by default
    assert.deepEqual(await pictures('none'), {});
    db3.close();
  }

  // Sixty-one days on: the clips are deleted and the old day file no longer offers one.
  const later = await runCollect({config, collectorConfig: cc, stations, db, fetchImpl}, {now: new Date('2027-02-12T20:00:00Z')});
  assert.equal(later.clipDaysPruned, 2); // 12 and 13 December both had clips
  await assert.rejects(fs.stat(path.join(cc.feedDir, 'clips/home/2026-12-13')));
  assert.equal((await read('home/days/2026-12-13.json')).birds[0].clip, null);
  assert.equal(db.getClip('home', '2026-12-13', 'stellers-jay'), null);
  // Inside the window nothing is touched.
  assert.equal((await runCollect({config, collectorConfig: {...cc, clipKeepDays: 0}, stations, db, fetchImpl}, {now: new Date('2027-02-12T21:00:00Z')})).clipDaysPruned, 0);

  db.close();
  await fs.rm(dir, {recursive: true, force: true});
});

test('sky extras: smoke bands, Kp parsing, aurora by latitude, and the end of rain', async () => {
  const {describeSmoke, latestKp, auroraStrength, loadWeather} = await import('../src/collector/weather.js');
  assert.deepEqual([describeSmoke(8), describeSmoke(35), describeSmoke(79.9), describeSmoke(80), describeSmoke(null), describeSmoke('90')], [undefined, 'haze', 'haze', 'smoke', undefined, undefined]);
  assert.equal(latestKp([['time_tag', 'Kp'], ['a', '2.00'], ['b', '5.33']]), 5.33);
  assert.equal(latestKp([{time_tag: 'a', Kp: 3}, {time_tag: 'b', Kp: 6.67}]), 6.67);
  assert.equal(latestKp([{time_tag: 'a', Kp: 3}, {time_tag: 'b', Kp: null}]), 3, 'an unfilled last row falls back to the one before');
  assert.equal(latestKp([['time_tag', 'Kp']]), null);
  assert.equal(latestKp({nope: 1}), null);
  // Vancouver (49°N) needs Kp 6; the Yukon sees it at 4; Los Angeles never does here.
  assert.deepEqual([auroraStrength(5.67, 49.3), auroraStrength(6, 49.3), auroraStrength(8, 49.3), auroraStrength(4, 60.7), auroraStrength(9, 34), auroraStrength(6, -49.3)], [0, 0.5, 1, 0.5, 0, 0.5]);

  // Rain, then no rain: rainEndedAt is set, carried for an hour, then dropped. A failing extra never loses the weather.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flock-weather-'));
  const station = /** @type {any} */ ({id: 'home', latitude: 49.3, longitude: -123.1, timezone: 'America/Toronto'});
  let code = 63;
  let time = 1797192000;
  const fetchImpl = async (url) => {
    if (String(url).includes('weather.test')) return new Response(JSON.stringify({current: {time, temperature_2m: 9, weather_code: code, cloud_cover: 40, wind_speed_10m: 30}, daily: {sunrise: [1797165900], sunset: [1797197940]}}), {status: 200, headers: {'content-type': 'application/json'}});
    throw new Error('extras are down');
  };
  const run = (now) => loadWeather({stations: [station], url: 'https://weather.test/f', airUrl: 'https://air.test/a', auroraUrl: 'https://kp.test/k', cacheFile: path.join(dir, 'w.json'), fetchImpl, userAgent: 't', now: new Date(now * 1000)});
  const raining = await run(time);
  assert.deepEqual([raining.home.condition, raining.home.rainEndedAt, raining.home.smoke, raining.home.aurora], ['rain', undefined, undefined, undefined]);
  code = 2; time += 600;
  const stopped = await run(time);
  assert.equal(stopped.home.rainEndedAt, new Date(time * 1000).toISOString());
  time += 1800;
  assert.equal((await run(time)).home.rainEndedAt, stopped.home.rainEndedAt, 'still remembered half an hour on');
  time += 3600;
  assert.equal((await run(time)).home.rainEndedAt, undefined, 'forgotten after an hour');
});

test('stories: streaks, returns, milestones and the year in review', async () => {
  const {streakEnding, returnOn, milestoneCrossed, yearReview, daysBetween} = await import('../src/collector/story.js');
  const run = ['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02', '2026-03-04'];
  assert.equal(streakEnding(run, '2026-03-02'), 4, 'a run crosses the end of February');
  assert.equal(streakEnding(run, '2026-03-04'), 1);
  assert.equal(streakEnding(run, '2026-03-03'), 0, 'not heard that day');
  assert.equal(daysBetween('2026-12-31', '2027-01-01'), 1);

  // A swallow: summer 2025, back in April 2026.
  const swallow = ['2025-01-20', '2025-04-03', '2025-04-04', '2025-08-30', '2026-04-11', '2026-04-12'];
  assert.deepEqual(returnOn(swallow, '2026-04-11'), {awayDays: 224, lastSeen: '2025-08-30', lastYear: '2025-04-03'});
  assert.equal(returnOn(swallow, '2026-04-12'), null, 'only the day it comes back');
  assert.equal(returnOn(swallow, '2025-01-20'), null, 'a first visit is not a return');
  assert.deepEqual(returnOn(['2026-01-01', '2026-03-01'], '2026-03-01'), {awayDays: 59, lastSeen: '2026-01-01', lastYear: null});
  assert.equal(returnOn(['2026-01-01', '2026-02-01'], '2026-02-01'), null, 'a month is a quiet spell, not a season away');

  assert.deepEqual([milestoneCrossed(99, 100), milestoneCrossed(98, 101), milestoneCrossed(100, 101), milestoneCrossed(9, 26), milestoneCrossed(0, 0)], [100, 100, null, 25, null]);

  const speciesDates = new Map([
    ['chickadee', ['2025-12-30', '2026-01-01', '2026-01-02', '2026-01-03', '2026-06-01']],
    ['crow', ['2026-01-02', '2026-06-01']],
    ['tern', ['2026-06-01']],
    ['old-timer', ['2025-05-05']],
  ]);
  const names = new Map([['chickadee', {commonName: 'Chickadee', scientificName: 'Poecile a'}], ['crow', {commonName: 'Crow', scientificName: 'Corvus b'}], ['tern', {commonName: 'Tern', scientificName: 'Sterna c'}]]);
  const days = [{date: '2026-06-01', species: 3, detections: 30}, {date: '2026-01-03', species: 1, detections: 4}, {date: '2026-01-02', species: 2, detections: 9}, {date: '2026-01-01', species: 1, detections: 2}, {date: '2025-12-30', species: 1, detections: 1}];
  const y = yearReview({year: 2026, days, speciesDates, names});
  assert.deepEqual([y.daysWithBirds, y.species, y.detections, y.newSpecies], [4, 3, 45, 2]);
  assert.deepEqual(y.busiestDay, {date: '2026-06-01', species: 3});
  assert.deepEqual([y.mostLoyal.commonName, y.mostLoyal.days], ['Chickadee', 4]);
  assert.deepEqual([y.rarest.commonName, y.rarest.date], ['Tern', '2026-06-01']);
  assert.deepEqual([y.longestStreak.commonName, y.longestStreak.streak], ['Chickadee', 3]);
  assert.deepEqual(y.newcomers.map((b) => b.commonName), ['Crow', 'Tern']);
  assert.deepEqual([y.months[0].species, y.months[5].species, y.months[1].species], [2, 3, 0]);
  assert.equal(y.firstOfYear, '2026-01-01');
  assert.equal(yearReview({year: 2024, days, speciesDates, names}), null);
  // Each bird carries the address of its own feed, which is what the site links from.
  const linked = yearReview({year: 2026, days, speciesDates, names, speciesUrl: (sci) => `/bird-feeds/species/${sci.toLowerCase().replace(' ', '-')}.json`});
  assert.equal(linked.mostLoyal.speciesUrl, '/bird-feeds/species/poecile-a.json');
  assert.equal(linked.rarest.speciesUrl, '/bird-feeds/species/sterna-c.json');
  assert.ok(linked.newcomers.every((b) => b.speciesUrl) && linked.regulars.every((b) => b.speciesUrl));
});

test('sunrise and sunset are within a couple of minutes of the almanac', async () => {
  const {sunTimes, clockAt} = await import('../src/collector/sun.js');
  const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
  const near = (got, want, within = 3) => assert.ok(Math.abs(minutes(got) - minutes(want)) <= within, `${got} should be within ${within} minutes of ${want}`);
  // Vancouver, midwinter and midsummer (published almanac times, here in UTC so the
  // test does not depend on a region's daylight-saving rules).
  const dec = sunTimes('2026-12-21', 49.26, -123.11);
  near(clockAt(dec.sunrise, 'UTC'), '16:05');
  near(clockAt(dec.sunset, 'UTC'), '00:16');
  const jun = sunTimes('2026-06-21', 49.26, -123.11);
  near(clockAt(jun.sunrise, 'UTC'), '12:07');
  near(clockAt(jun.sunset, 'UTC'), '04:21');
  // Sydney at the equinox: about twelve hours of day.
  const syd = sunTimes('2026-03-20', -33.87, 151.21);
  near(clockAt(syd.sunrise, 'UTC'), '20:00', 6);
  near(clockAt(syd.sunset, 'UTC'), '08:10', 6);
  assert.equal(clockAt(new Date('2026-07-01T12:30:00Z'), 'America/Toronto'), '08:30');
  // Above the Arctic Circle the midwinter sun never rises.
  assert.equal(sunTimes('2026-12-21', 69.65, 18.96), null);
});

test('reference recordings: picks a short top-quality song and remembers the answer', async () => {
  const {pickRecording, loadReferenceSongs} = await import('../src/collector/xeno-canto.js');
  const recordings = [
    {id: '11', file: 'https://xeno-canto.org/11/download', rec: 'A. Long', lic: '//creativecommons.org/licenses/by-nc-sa/4.0/', type: 'song', length: '3:10'},
    {id: '12', file: 'https://xeno-canto.org/12/download', rec: 'B. Call', lic: '//creativecommons.org/licenses/by-nc-nd/4.0/', type: 'call', length: '0:08'},
    {id: '13', file: 'https://xeno-canto.org/13/download', rec: 'C. Song', lic: '//creativecommons.org/licenses/by-sa/4.0/', type: 'song, male', length: '0:21'},
    {id: '14', file: 'http://insecure.test/14', rec: 'D', type: 'song', length: '0:10'},
    {id: 'x', file: 'https://xeno-canto.org/x', type: 'song', length: '0:10'},
  ];
  assert.deepEqual(pickRecording({recordings}), {audioUrl: 'https://xeno-canto.org/13/download', pageUrl: 'https://xeno-canto.org/13', recordist: 'C. Song', licenceUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', kind: 'song'});
  assert.equal(pickRecording({recordings: [recordings[0]]}), null, 'three minutes is too long to sit through');
  assert.equal(pickRecording({}), null);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flock-xc-'));
  const asked = [];
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    asked.push(u.searchParams.get('query'));
    assert.equal(u.searchParams.get('key'), 'k1');
    return new Response(JSON.stringify({recordings: /corvus/i.test(u.searchParams.get('query')) ? recordings : []}), {status: 200, headers: {'content-type': 'application/json'}});
  };
  const cfg = {apiKey: 'k1', cacheFile: path.join(dir, 'songs.json'), species: [{sciName: 'Corvus brachyrhynchos'}, {sciName: 'Nomen nudum'}], fetchImpl, userAgent: 't', now: new Date('2026-12-01T00:00:00Z')};
  const first = await loadReferenceSongs(cfg);
  assert.deepEqual(Object.keys(first), ['Corvus brachyrhynchos']);
  assert.deepEqual(asked, ['gen:Corvus sp:brachyrhynchos q:A', 'gen:Nomen sp:nudum q:A']);
  await loadReferenceSongs({...cfg, now: new Date('2026-12-02T00:00:00Z')});
  assert.equal(asked.length, 2, 'neither is asked about again the next day');
  await loadReferenceSongs({...cfg, now: new Date('2027-04-01T00:00:00Z')});
  assert.equal(asked.length, 3, 'a species with nothing found is retried after a few months');
  assert.deepEqual(await loadReferenceSongs({...cfg, apiKey: undefined}), {}, 'no key, no lookups');
});

test('renaming a house changes only its label', () => {
  const raw = [{id: 'home', label: 'Home', baseUrl: 'https://a.example', color: '#112233'}, {id: 'parents', label: 'Parents', baseUrl: 'https://b.example'}];
  const {list, before, after} = renameHouse(raw, 'home', "  Grandma's   garden ");
  assert.deepEqual([before, after], ['Home', "Grandma's garden"]);
  assert.deepEqual(list, [{...raw[0], label: "Grandma's garden"}, raw[1]]);
  assert.equal(raw[0].label, 'Home');
  assert.throws(() => renameHouse(raw, 'cabin', 'X'), /no house "cabin"/);
  assert.throws(() => renameHouse(raw, 'home', '   '), /empty/);
  assert.throws(() => renameHouse(raw, 'home', 'x'.repeat(41)), /too long/);
  assert.throws(() => renameHouse(raw, 'home', 'parents'), /already called/);
});
