import {test} from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {promises as fs} from 'node:fs';

import {slugify, normalizeBaseUrl, updateEnvText, tokenEnvName, probeStation, findPlaces, runSetup, serviceUnit} from '../src/setup/wizard.js';
import {parseStations} from '../src/collector/config.js';
import {createSiteServer} from '../src/site-server.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

/** A scripted person: answers are consumed in order; running out fails the test. */
function scripted(answers) {
  const said = [];
  const asked = [];
  const next = (question) => {
    asked.push(question);
    if (!answers.length) throw new Error(`no scripted answer for: ${question}`);
    return answers.shift();
  };
  return {
    said,
    asked,
    left: answers,
    io: {
      say: (text = '') => said.push(text),
      ask: async (q, fallback) => {
        const a = next(q);
        return a === '' ? fallback ?? '' : a;
      },
      choose: async (q, options, fallback = 0) => {
        const a = next(q);
        return a === '' ? fallback : Number(a) - 1;
      },
      confirm: async (q, fallback = false) => {
        const a = next(q);
        return a === '' ? fallback : a === 'y';
      },
    },
  };
}

async function project() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flock-setup-'));
  await fs.mkdir(path.join(root, 'site'));
  for (const name of ['index.html', 'flock.css', 'flock.js']) await fs.writeFile(path.join(root, 'site', name), name);
  return root;
}

/** A pretend internet: one station with the add-on, the geocoder, nothing else. */
function fakeFetch({token = '', installed = true} = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push(u.href);
    if (u.hostname === 'geocoding-api.open-meteo.com') {
      const name = u.searchParams.get('name');
      if (name === 'Nowhere') return json({});
      return json({results: [
        {name, admin1: 'British Columbia', country: 'Canada', latitude: 49.24881, longitude: -122.98052, timezone: 'America/Vancouver'},
        {name, admin1: 'Somewhere', country: 'Elsewhere', latitude: 1, longitude: 2, timezone: 'Europe/London'},
      ]});
    }
    if (u.hostname === 'offline.local') throw Object.assign(new TypeError('fetch failed'), {cause: {code: 'ENOTFOUND'}});
    if (u.pathname.endsWith('/detections-since.php')) {
      if (!installed) return new Response('not found', {status: 404});
      if (token && init.headers?.['X-Birds-Token'] !== token) return json({error: 'unauthorized'}, 401);
      return json({apiVersion: 1, maxRowid: 39147, rows: []});
    }
    return new Response('<html>hello</html>', {status: 200});
  };
  return {impl, calls};
}

test('slugs, addresses and token names', () => {
  assert.equal(slugify("Grandma's Garden"), 'grandmas-garden');
  assert.equal(slugify('Café du Nord!'), 'cafe-du-nord');
  assert.equal(slugify('***'), 'station');
  assert.ok(slugify('a'.repeat(60)).length <= 32);
  assert.equal(normalizeBaseUrl('birdnet.local'), 'http://birdnet.local');
  assert.equal(normalizeBaseUrl(' https://birds.example.org/index.php '), 'https://birds.example.org');
  assert.equal(normalizeBaseUrl('192.168.1.20:8080/'), 'http://192.168.1.20:8080');
  assert.equal(normalizeBaseUrl('https://example.org/pi/'), 'https://example.org/pi');
  assert.equal(normalizeBaseUrl(''), null);
  assert.equal(normalizeBaseUrl('not a url'), null);
  assert.equal(tokenEnvName('the-garden'), 'BIRD_STATION_TOKEN_THE_GARDEN');
});

test('updateEnvText changes only the named keys', () => {
  const before = '# my settings\nBIRD_FEED_DIR=/old\nBIRD_ADMIN_PASSWORD="keep this one"\n# BIRD_SITE_PORT=1\nBIRD_SITE_PORT=9000\n';
  const after = updateEnvText(before, {BIRD_FEED_DIR: '/new/place', BIRD_SITE_PORT: null, BIRD_COLLECTOR_USER_AGENT: 'birdnet-flock/0.1 (me@example.org)'});
  assert.equal(after, '# my settings\nBIRD_FEED_DIR=/new/place\nBIRD_ADMIN_PASSWORD="keep this one"\n# BIRD_SITE_PORT=1\n\nBIRD_COLLECTOR_USER_AGENT="birdnet-flock/0.1 (me@example.org)"\n');
  assert.equal(updateEnvText('', {A: '1'}), 'A=1\n');
  assert.equal(updateEnvText(after, {}), after);
});

test('probeStation tells the cases apart', async () => {
  assert.deepEqual(await probeStation('http://pi.test', {fetchImpl: fakeFetch().impl}), {state: 'ok', detections: 39147});
  assert.equal((await probeStation('http://pi.test', {fetchImpl: fakeFetch({installed: false}).impl})).state, 'missing');
  assert.equal((await probeStation('http://pi.test', {fetchImpl: fakeFetch({token: 's3'}).impl})).state, 'token');
  assert.equal((await probeStation('http://pi.test', {token: 's3', fetchImpl: fakeFetch({token: 's3'}).impl})).state, 'ok');
  assert.equal((await probeStation('http://offline.local', {fetchImpl: fakeFetch().impl})).state, 'unreachable');
  // http that redirects to https: the https address is the one to keep.
  const redirected = async () => Object.defineProperty(json({apiVersion: 1, maxRowid: 5}), 'url', {value: 'https://pi.test/detections-since.php?since=0&limit=1'});
  assert.deepEqual(await probeStation('http://pi.test', {fetchImpl: redirected}), {state: 'ok', detections: 5, baseUrl: 'https://pi.test'});
  assert.equal((await probeStation('http://other.test', {fetchImpl: redirected})).baseUrl, undefined, 'never adopt a different host');
  // A server that answers every address with a page (a login wall, a catch-all site).
  assert.equal((await probeStation('http://pi.test', {fetchImpl: async () => new Response('<html>', {status: 200})})).state, 'not-birdnet');
});

test('findPlaces rounds the position and survives a failing geocoder', async () => {
  const places = await findPlaces('Burnaby', {fetchImpl: fakeFetch().impl});
  assert.deepEqual(places[0], {label: 'Burnaby, British Columbia, Canada', timezone: 'America/Vancouver', latitude: 49.25, longitude: -122.98});
  assert.deepEqual(await findPlaces('Nowhere', {fetchImpl: fakeFetch().impl}), []);
  assert.deepEqual(await findPlaces('x', {fetchImpl: async () => { throw new Error('offline'); }}), []);
});

test('first run, built-in server: writes the station, .env and a service file', async () => {
  const root = await project();
  const person = scripted([
    'pi.test',          // address
    'Grandma\'s garden', // name
    'Burnaby',          // town
    '1',                // which Burnaby
    'n',                // another station?
    '1',                // built-in server
    '',                 // port → 8080
    '1',                // Wikipedia photos
    'me@example.org',   // contact
  ]);
  let collected = 0;
  const out = await runSetup({io: person.io, root, fetchImpl: fakeFetch().impl, systemTimeZone: 'UTC', user: 'birds', nodePath: '/usr/bin/node', collect: async () => { collected++; return true; }});
  assert.equal(person.left.length, 0);
  assert.equal(collected, 1);
  assert.deepEqual(out.mode, 'builtin');

  const stations = parseStations(JSON.parse(await fs.readFile(path.join(root, 'data', 'stations.json'), 'utf8')));
  assert.equal(stations.length, 1);
  assert.deepEqual(
    {id: stations[0].id, label: stations[0].label, baseUrl: stations[0].baseUrl, timezone: stations[0].timezone, lat: stations[0].latitude, lon: stations[0].longitude, color: stations[0].color},
    {id: 'grandmas-garden', label: "Grandma's garden", baseUrl: 'http://pi.test', timezone: 'America/Vancouver', lat: 49.25, lon: -122.98, color: '#b8336a'}
  );
  const env = await fs.readFile(path.join(root, '.env'), 'utf8');
  assert.match(env, new RegExp(`^BIRD_FEED_DIR=${path.join(root, '.bird-feeds').replace(/[.\\]/g, '\\$&')}$`, 'm'));
  assert.match(env, /^BIRD_SITE_PORT=8080$/m);
  assert.match(env, /^BIRD_ILLUSTRATIONS=wikipedia$/m);
  assert.match(env, /^BIRD_COLLECTOR_USER_AGENT="birdnet-flock\/0\.1 \(me@example\.org\)"$/m);
  assert.equal((await fs.stat(path.join(root, '.env'))).mode & 0o077, 0, '.env is private to the account');
  const unit = await fs.readFile(path.join(root, 'data', 'birdnet-flock.service'), 'utf8');
  assert.equal(unit, serviceUnit({user: 'birds', dir: root, node: '/usr/bin/node'}));
  assert.ok(person.said.some((l) => l.includes('node bin/birds.js start')));
  assert.ok(person.said.some((l) => l.includes('39,147 detections')));
});

test('a station without the add-on gets the install command, then is re-checked', async () => {
  const root = await project();
  let installed = false;
  const base = fakeFetch();
  const fetchImpl = async (url, init) => {
    if (String(url).includes('detections-since.php') && !installed) {
      installed = true; // "they ran the installer" before the re-check
      return new Response('nope', {status: 404});
    }
    return base.impl(url, init);
  };
  const person = scripted(['pi.test', '1', 'Home', '', '', 'n', '1', '', '2', '']);
  await runSetup({io: person.io, root, fetchImpl, systemTimeZone: 'Europe/London'});
  assert.equal(person.left.length, 0);
  assert.ok(person.said.some((l) => l.includes('curl -fsSL https://raw.githubusercontent.com/cmall/birdnet-flock/main/birdnet-pi/install.sh | bash')));
  const stations = JSON.parse(await fs.readFile(path.join(root, 'data', 'stations.json'), 'utf8'));
  // No town given: the time zone falls back to this computer's, and there is no position.
  assert.deepEqual([stations[0].timezone, stations[0].latitude, stations[0].longitude], ['Europe/London', null, null]);
  assert.match(await fs.readFile(path.join(root, '.env'), 'utf8'), /^BIRD_ILLUSTRATIONS=none$/m);
});

test('a station that wants a token: the token is asked for and saved under its id', async () => {
  const root = await project();
  const person = scripted(['https://pi.test', 'wrong', 's3cret', 'The Garden', '', '', 'n', '1', '', '1', '']);
  await runSetup({io: person.io, root, fetchImpl: fakeFetch({token: 's3cret'}).impl, systemTimeZone: 'UTC'});
  assert.equal(person.left.length, 0);
  assert.match(await fs.readFile(path.join(root, '.env'), 'utf8'), /^BIRD_STATION_TOKEN_THE_GARDEN=s3cret$/m);
  assert.ok(person.said.some((l) => l.includes("didn't accept that token")));
});

test('an unreachable address can be retyped', async () => {
  const root = await project();
  const person = scripted(['offline.local', '1', 'pi.test', 'Home', '', '', 'n', '1', '', '1', '']);
  await runSetup({io: person.io, root, fetchImpl: fakeFetch().impl, systemTimeZone: 'UTC'});
  assert.equal(person.left.length, 0);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, 'data', 'stations.json'), 'utf8'))[0].baseUrl, 'http://pi.test');
});

test('second run: adds a house, keeps the first and every other setting; own web server', async () => {
  const root = await project();
  const webroot = await fs.mkdtemp(path.join(os.tmpdir(), 'flock-webroot-'));
  await fs.mkdir(path.join(root, 'data'));
  await fs.writeFile(path.join(root, 'data', 'stations.json'), JSON.stringify([{id: 'home', label: 'Home', baseUrl: 'https://home.test', timezone: 'America/Toronto', color: '#b8336a', siteUrl: 'https://home.example.org'}]));
  await fs.writeFile(path.join(root, '.env'), 'BIRD_ADMIN_PASSWORD="do not touch"\nBIRD_SITE_PORT=8080\nBIRD_COLLECTOR_USER_AGENT=mine/1.0\nBIRD_ILLUSTRATIONS_URL=https://art.test/birds.json\n');
  const person = scripted([
    'y',          // add another station
    'pi.test',
    'Home',       // same name as the existing one → id must not clash
    'Burnaby', '1',
    'n',          // no more
    '2',          // own web server
    webroot,
    'y',          // schedule with cron
  ]);
  const cron = [];
  const out = await runSetup({io: person.io, root, fetchImpl: fakeFetch().impl, systemTimeZone: 'UTC', nodePath: '/usr/bin/node', addCron: async (line) => { cron.push(line); return true; }});
  assert.equal(person.left.length, 0);
  assert.equal(out.mode, 'webroot');
  const stations = parseStations(JSON.parse(await fs.readFile(path.join(root, 'data', 'stations.json'), 'utf8')));
  assert.deepEqual(stations.map((s) => s.id), ['home', 'home-2']);
  assert.equal(stations[0].siteUrl, 'https://home.example.org');
  assert.equal(stations[1].color, '#2e7d4f');
  const env = await fs.readFile(path.join(root, '.env'), 'utf8');
  assert.match(env, /^BIRD_ADMIN_PASSWORD="do not touch"$/m);
  assert.match(env, /^BIRD_COLLECTOR_USER_AGENT=mine\/1\.0$/m);
  assert.doesNotMatch(env, /BIRD_SITE_PORT/);
  assert.doesNotMatch(env, /^BIRD_ILLUSTRATIONS=/m, 'a generator in use is left alone, with no question asked');
  assert.ok(env.includes(`BIRD_FEED_DIR=${path.join(webroot, 'bird-feeds')}`));
  assert.equal(await fs.readFile(path.join(webroot, 'flock.js'), 'utf8'), 'flock.js');
  assert.deepEqual(cron, [`*/5 * * * * cd ${root} && /usr/bin/node bin/birds.js collect >> ${path.join(root, 'collect.log')} 2>&1`]);
});

test('the built-in web server: site files, feeds, page addresses, and nothing outside', async () => {
  const root = await project();
  const feeds = path.join(root, 'feeds');
  await fs.mkdir(path.join(feeds, 'home'), {recursive: true});
  await fs.writeFile(path.join(feeds, 'stations.json'), '{"ok":true}');
  await fs.writeFile(path.join(root, 'secret.txt'), 'private');
  const server = createSiteServer({siteDir: path.join(root, 'site'), feedDir: feeds});
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  /** A raw request, so the path reaches the server exactly as written. */
  const raw = (p) => new Promise((resolve, reject) => {
    http.get(base + p, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({status: res.statusCode, body, headers: res.headers}));
    }).on('error', reject);
  });
  try {
    assert.equal((await raw('/')).body, 'index.html');
    assert.equal((await raw('/flock.css')).body, 'flock.css');
    assert.equal((await raw('/garden/2026-12-12')).body, 'index.html', 'page addresses fall back to index.html');
    const feed = await raw('/bird-feeds/stations.json');
    assert.equal(feed.body, '{"ok":true}');
    assert.match(String(feed.headers['cache-control']), /max-age=300/);
    assert.equal((await raw('/bird-feeds/missing.json')).status, 404, 'a missing feed is not answered with the page');
    for (const p of ['/bird-feeds/../secret.txt', '/bird-feeds/%2e%2e/secret.txt', '/../secret.txt', '/%2e%2e%2fsecret.txt', '/bird-feeds/..%2f..%2fsecret.txt']) {
      assert.notEqual((await raw(p)).body, 'private', p);
    }
    assert.equal((await raw('/%E0%A4%A')).status, 400);
    const post = await fetch(base + '/', {method: 'POST'});
    assert.equal(post.status, 405);
  } finally {
    server.close();
  }
});
