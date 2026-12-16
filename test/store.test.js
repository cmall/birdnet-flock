import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAssetStore, canTransition} from '../src/assets/store.js';

async function tmpStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'birds-store-'));
  return {dir, store: createAssetStore({rootDir: dir, staleLockMs: 50})};
}

const identity = {speciesKey: 'american-robin', styleKey: 'paper-cut', styleVersion: 1};
const baseRecord = (status) => ({
  ...identity,
  commonName: 'American Robin',
  assetVersion: 1,
  status,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

test('canTransition enforces the workflow', () => {
  assert.ok(canTransition('missing', 'queued'));
  assert.ok(canTransition('generating', 'processing'));
  assert.ok(canTransition('processing', 'ready'));
  assert.ok(!canTransition('ready', 'generating'));
  assert.ok(!canTransition('missing', 'ready'));
  assert.ok(canTransition('failed', 'queued'));
});

test('save round-trips and rejects invalid transitions', async () => {
  const {store} = await tmpStore();
  await store.save(baseRecord('queued'), {allowInvalidTransition: true});
  const got = await store.get(identity);
  assert.equal(got.status, 'queued');
  await store.save({...got, status: 'generating'}); // valid
  await assert.rejects(() => store.save({...got, status: 'ready'})); // queued->ready invalid
});

test('lock is exclusive and recovers when stale', async () => {
  const {store} = await tmpStore();
  const release1 = await store.acquireLock(identity);
  assert.ok(release1);
  assert.equal(await store.acquireLock(identity), null); // held
  await new Promise((r) => setTimeout(r, 70)); // exceed staleLockMs
  const release2 = await store.acquireLock(identity); // stale → recovered
  assert.ok(release2);
  await release2();
  await release1();
});

test('list returns saved records filtered by style', async () => {
  const {store} = await tmpStore();
  await store.save(baseRecord('ready'), {allowInvalidTransition: true});
  const all = await store.list({styleKey: 'paper-cut', styleVersion: 1});
  assert.equal(all.length, 1);
  assert.equal((await store.list({styleKey: 'other', styleVersion: 1})).length, 0);
});
