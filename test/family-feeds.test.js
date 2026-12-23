import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {loadConfig} from '../src/config.js';
import {createLogger} from '../src/logger.js';
import {runSync} from '../src/sync.js';

const pheasant = {commonName: 'Ring-necked Pheasant', scientificName: 'Phasianus colchicus'};
const swan = {commonName: 'Trumpeter Swan', scientificName: 'Cygnus buccinator'};
const finch = {commonName: 'House Finch', scientificName: 'Haemorhous mexicanus'};

/** One server standing in for the family site. */
async function setup(t, overrides = {}) {
  const pages = {
    '/feeds/stations.json': {stations: [{id: 'home'}, {id: 'away'}, {id: 'broken'}]},
    '/feeds/home/birds.json': {birds: [finch]},
    '/feeds/away/birds.json': {birds: [finch, pheasant, swan]},
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x').pathname;
    const body = pages[url];
    res.writeHead(body ? 200 : 500, {'content-type': 'application/json'});
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'birds-family-'));
  const base = `http://127.0.0.1:${server.address().port}`;
  const config = {
    ...loadConfig(), provider: 'mock', detector: 'mock', dryRun: false, adminReviewRequired: false,
    storageDir: path.join(dir, 'web'), dataDir: path.join(dir, 'data'), storagePrefix: 'bird-assets',
    publicBaseUrl: '/bird-assets', maxNewPerDay: 50, familyFeedsUrl: `${base}/feeds/`, ...overrides,
  };
  const run = () => runSync({config, logger: createLogger({level: 'error'})});
  const api = async (f) => JSON.parse(await fs.readFile(path.join(dir, 'web/bird-assets/api/v1', f), 'utf8'));
  const drawn = async () => (await api('birds.json')).birds.filter((b) => b.image).map((b) => b.commonName);
  return {run, api, drawn};
}

test('a bird only another house has heard is drawn, but stays out of this scene', async (t) => {
  const {run, api, drawn} = await setup(t);
  const manifest = await run();
  const names = await drawn();
  assert.ok(names.includes(pheasant.commonName));
  assert.ok(names.includes(swan.commonName));
  assert.ok(!manifest.birds.some((b) => b.commonName === pheasant.commonName));
  assert.ok(!(await api('recent.json')).birds.some((b) => b.commonName === pheasant.commonName));
});

test('birds from other houses share the daily cap and are drawn once', async (t) => {
  const own = await setup(t, {familyFeedsUrl: undefined});
  const mine = (await own.run()).birds.length;
  const {run, drawn} = await setup(t, {maxNewPerDay: mine + 1});
  await run();
  const first = await drawn();
  assert.equal(first.length, mine + 1);
  await run();
  assert.deepEqual((await drawn()).sort(), first.sort());
});

test('an unreachable family site does not stop the sync', async (t) => {
  const {run} = await setup(t, {familyFeedsUrl: 'http://127.0.0.1:1/feeds'});
  assert.ok((await run()).birds.length > 0);
});
