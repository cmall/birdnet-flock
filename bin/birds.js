#!/usr/bin/env node
/**
 * birds CLI — the operational entry point for the bird-background worker.
 *
 *   birds sync                              run the full 24h sync (cron target)
 *   birds refresh                           republish recent.json + the public API from the last sync (no spend)
 *   birds collect [--rebuild] [--no-wikipedia]  poll every station + write the family feeds (see COLLECTOR.md)
 *   birds admin                             run the admin website (see ADMIN.md)
 *   birds seed [--out <file>]              write a mock manifest for local dev
 *   birds generate --species "Name" [--scientific "X"] [--force] [--style key]
 *   birds retry-failed [--force]
 *   birds list-assets [--status ready]
 *   birds rebaseline [--force] [--dry-run]  re-detect every live bird's feet line (no cost)
 *   birds review --species <key> [--approve|--reject|--regenerate|--disable]
 *                [--profile <p>] [--scale <n>] [--baseline <n>]
 *
 * @module bin/birds
 */

import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promises as fs} from 'node:fs';

import {loadDotEnv} from '../src/util/dotenv.js';
import {loadConfig} from '../src/config.js';
import {loadRuntime} from '../src/runtime.js';
import {createLogger} from '../src/logger.js';
import {normalizeSpeciesKey, normalizeSpecies} from '../src/species/normalize.js';
import {createStorage} from '../src/assets/storage.js';
import {createAssetStore} from '../src/assets/store.js';
import {createProvider} from '../src/provider/index.js';
import {createEnsureAsset} from '../src/assets/ensure.js';
import {createDetectionSource} from '../src/detections/index.js';
import {runSync, refreshOutputs} from '../src/sync.js';
import {redetectBaselines} from '../src/assets/rebaseline.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadDotEnv(path.join(__dirname, '..', '.env'));

/** Tiny flag parser: `--key value` and `--flag`. @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string | boolean>} */
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function ctx() {
  const config = loadConfig();
  const logger = createLogger({level: config.logLevel});
  return {config, logger};
}

/** Config with the admin site's choices (site style, image model) applied, plus the prompt library. */
async function siteCtx() {
  const {config: raw, logger} = ctx();
  const {config, prompts} = await loadRuntime(raw, logger);
  return {raw, config, logger, prompts};
}

async function cmdRefresh() {
  const {config, logger} = ctx();
  const manifest = await refreshOutputs({config, logger});
  process.stdout.write(`refreshed — ${manifest ? manifest.birds.length + ' recent species' : 'no recent.json yet (run sync)'}; public API written\n`);
}

async function cmdAdmin() {
  const {startAdminServer} = await import('../admin/server.js');
  const {config, logger} = ctx();
  await startAdminServer({config, logger});
}

async function cmdSync() {
  const {config, logger} = ctx();
  const manifest = await runSync({config, logger});
  process.stdout.write(
    `sync ok — ${manifest.birds.length} species, ${manifest.scene.length} on-scene\n`
  );
}

/** Family bird stations collector (cron target). @param {Record<string, any>} args */
async function cmdCollect(args) {
  const {runCollect} = await import('../src/collector/index.js');
  const {config, logger} = ctx();
  const out = await runCollect({config, logger}, {rebuild: Boolean(args.rebuild), wikipedia: !args['no-wikipedia']});
  for (const s of out.stations) {
    process.stdout.write(s.ok ? `  ${s.id}: ok (${s.mode}), ${s.inserted} new detections\n` : `  ${s.id}: UNREACHABLE — ${s.error}\n`);
  }
  process.stdout.write(
    `collect done — ${out.species} species known, ${out.wikiResolved} Wikipedia lookups, ${out.clipsCopied} clips copied → ${out.feedDir}\n`
  );
  if (out.clipDaysPruned) process.stdout.write(`removed clips for ${out.clipDaysPruned} day(s) past the keep limit\n`);
  if (out.sizeMissing.length) process.stdout.write(`no body length for: ${out.sizeMissing.join(', ')} (add to data/body-lengths.json; drawn at a middling size until then)\n`);
  if (out.wikiMissing.length) process.stdout.write(`no Wikipedia article for: ${out.wikiMissing.join(', ')} (add to wikipedia-overrides.json)\n`);
  // Every station down is a failed run, so cron mail / monitoring notices.
  if (out.stations.length && out.stations.every((s) => !s.ok)) process.exitCode = 1;
}

/** @param {Record<string, any>} args */
async function cmdSeed(args) {
  // Force mock detector + provider so seeding never spends money.
  process.env.BIRD_DETECTOR = 'mock';
  process.env.BIRD_IMAGE_PROVIDER = 'mock';
  const {config, logger} = ctx();
  const manifest = await runSync({config, logger}, {requestId: 'seed'});
  if (args.out) {
    const out = path.resolve(String(args.out));
    await fs.mkdir(path.dirname(out), {recursive: true});
    await fs.writeFile(out, JSON.stringify(manifest, null, 2));
    process.stdout.write(`seeded mock manifest → ${out}\n`);
  } else {
    process.stdout.write(`seeded mock manifest in ${config.storageDir}\n`);
  }
}

/** @param {Record<string, any>} args */
async function cmdGenerate(args) {
  if (!args.species) throw new Error('generate requires --species "Common Name"');
  const {raw, config, logger, prompts} = await siteCtx();
  const storage = createStorage(config);
  const store = createAssetStore({rootDir: config.storageDir, logger});
  const provider = createProvider(config, logger);
  const {ensureAsset} = createEnsureAsset({store, storage, provider, config, logger, prompts});
  const species = normalizeSpecies({
    commonName: String(args.species),
    scientificName: args.scientific ? String(args.scientific) : undefined,
  });
  const record = await ensureAsset(species, {
    allowGenerate: true,
    forceRegenerate: Boolean(args.force),
    styleKey: args.style ? String(args.style) : undefined,
  });
  // Show it on the sites now rather than at the next sync.
  if (record.status === 'ready') await refreshOutputs({config: raw, logger});
  process.stdout.write(`${species.speciesKey}: ${record.status}${record.processedImageUrl ? ' → ' + record.processedImageUrl : ''}\n`);
}

/** Backfill: generate an asset for every species BirdNET-Pi has ever recorded. */
async function cmdGenerateAll(args) {
  const {raw, config, logger, prompts} = await siteCtx();
  const source = createDetectionSource(config, logger);
  if (typeof source.getAllSpecies !== 'function') {
    throw new Error(
      'generate-all needs BIRD_DETECTOR=birdnetpi-http with the recent-detections.php shim installed'
    );
  }
  const storage = createStorage(config);
  const store = createAssetStore({rootDir: config.storageDir, logger});
  const provider = createProvider(config, logger);
  const {ensureAsset} = createEnsureAsset({store, storage, provider, config, logger, prompts});

  // Distinct species by normalized key.
  const seen = new Set();
  /** @type {Array<{commonName:string,scientificName?:string,speciesKey:string}>} */
  const species = [];
  for (const d of await source.getAllSpecies()) {
    const s = normalizeSpecies(d);
    if (!seen.has(s.speciesKey)) {
      seen.add(s.speciesKey);
      species.push(s);
    }
  }
  const limit = args.limit ? parseInt(String(args.limit), 10) : species.length;
  const todo = species.slice(0, limit);
  process.stdout.write(`generating ${todo.length} of ${species.length} species (ignores the daily cap)...\n`);

  let ready = 0, failed = 0, other = 0;
  for (const s of todo) {
    const rec = await ensureAsset(s, {allowGenerate: true, forceRegenerate: Boolean(args.force)});
    if (rec.status === 'ready') ready++;
    else if (rec.status === 'failed') failed++;
    else other++;
    process.stdout.write(`  ${s.speciesKey}: ${rec.status}\n`);
  }
  if (ready) await refreshOutputs({config: raw, logger});
  process.stdout.write(`done — ready: ${ready}, failed: ${failed}, other: ${other}\n`);
}

/** @param {Record<string, any>} args */
async function cmdRetryFailed(args) {
  const {raw, config, logger, prompts} = await siteCtx();
  const storage = createStorage(config);
  const store = createAssetStore({rootDir: config.storageDir, logger});
  const provider = createProvider(config, logger);
  const {ensureAsset} = createEnsureAsset({store, storage, provider, config, logger, prompts});
  const failed = (await store.list({styleKey: config.styleKey, styleVersion: config.styleVersion}))
    .filter((a) => a.status === 'failed');
  process.stdout.write(`retrying ${failed.length} failed asset(s)\n`);
  for (const a of failed) {
    const record = await ensureAsset(
      {commonName: a.commonName, scientificName: a.scientificName, speciesKey: a.speciesKey},
      {allowGenerate: true, forceRegenerate: Boolean(args.force)}
    );
    process.stdout.write(`  ${a.speciesKey}: ${record.status}\n`);
  }
  if (failed.length) await refreshOutputs({config: raw, logger});
}

/** @param {Record<string, any>} args */
async function cmdListAssets(args) {
  const {config, logger} = await siteCtx();
  const store = createAssetStore({rootDir: config.storageDir, logger});
  const styleKey = args.style ? String(args.style) : config.styleKey;
  let assets = await store.list({styleKey, styleVersion: config.styleVersion});
  if (args.status) assets = assets.filter((a) => a.status === String(args.status));
  assets.sort((a, b) => a.speciesKey.localeCompare(b.speciesKey));
  const rows = assets.map((a) => ({
    species: a.speciesKey,
    status: a.status,
    v: a.assetVersion,
    review: a.reviewStatus ?? '-',
    profile: a.animationProfile ?? '-',
    provider: a.provider ?? '-',
    error: a.errorMessage ? a.errorMessage.slice(0, 40) : '',
  }));
  if (rows.length === 0) process.stdout.write('(no assets yet)\n');
  else console.table(rows);
}

/** @param {Record<string, any>} args */
async function cmdReview(args) {
  if (!args.species) throw new Error('review requires --species <key>');
  const {config, logger} = await siteCtx();
  const store = createAssetStore({rootDir: config.storageDir, logger});
  const speciesKey = normalizeSpeciesKey(String(args.species));
  const id = {speciesKey, styleKey: config.styleKey, styleVersion: config.styleVersion};
  const record = await store.get(id);
  if (!record) throw new Error(`no asset record for ${speciesKey}`);

  if (args.approve) record.reviewStatus = 'approved';
  if (args.reject) {
    record.reviewStatus = 'rejected';
    record.status = 'rejected';
  }
  if (args.disable) record.reviewStatus = 'rejected';
  if (args.profile) record.animationProfile = String(args.profile);
  if (args.scale) record.relativeScale = Number(args.scale);
  if (args.baseline) record.baseline = Number(args.baseline);
  if (args.regenerate) {
    // Queue a fresh version; ensureAsset(force) on next run bumps assetVersion.
    record.status = 'queued';
  }
  await store.save(record, {allowInvalidTransition: true});
  await refreshOutputs({config: loadConfig(), logger});
  process.stdout.write(`${speciesKey}: status=${record.status} review=${record.reviewStatus}\n`);
}

/** @param {Record<string, any>} args */
async function cmdRebaseline(args) {
  const {raw, config, logger} = await siteCtx();
  const store = createAssetStore({rootDir: config.storageDir, logger});
  const storage = createStorage(config);
  const results = await redetectBaselines({config, store, storage, logger}, {force: Boolean(args.force), dryRun: Boolean(args['dry-run'])});
  const changed = results.filter((r) => !r.skipped && !r.unchanged);
  for (const r of changed) {
    process.stdout.write(`  ${r.styleKey}/${r.speciesKey}: ${r.from ?? '-'} → ${r.to}\n`);
  }
  const manual = results.filter((r) => r.skipped === 'manual').length;
  process.stdout.write(`${args['dry-run'] ? 'would change' : 'changed'} ${changed.length} of ${results.length}` +
    (manual ? ` (${manual} set by hand kept — use --force to redo them)` : '') + '\n');
  if (changed.length && !args['dry-run']) await refreshOutputs({config: raw, logger});
}

const COMMANDS = {
  sync: cmdSync,
  refresh: cmdRefresh,
  collect: cmdCollect,
  admin: cmdAdmin,
  seed: cmdSeed,
  generate: cmdGenerate,
  'generate-all': cmdGenerateAll,
  'retry-failed': cmdRetryFailed,
  'list-assets': cmdListAssets,
  review: cmdReview,
  rebaseline: cmdRebaseline,
};

async function main() {
  const [, , command, ...rest] = process.argv;
  const handler = COMMANDS[/** @type {keyof typeof COMMANDS} */ (command)];
  if (!handler) {
    process.stderr.write(
      `Unknown command "${command ?? ''}". Available: ${Object.keys(COMMANDS).join(', ')}\n`
    );
    process.exit(2);
  }
  try {
    await handler(parseArgs(rest));
  } catch (err) {
    process.stderr.write(`error: ${/** @type {any} */ (err)?.message ?? err}\n`);
    process.exit(1);
  }
}

main();
