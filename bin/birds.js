#!/usr/bin/env node
/**
 * birds CLI — the operational entry point for the bird-background worker.
 *
 *   birds setup                             question-and-answer set-up of the family site
 *   birds start                             serve the family site and poll the stations (no other web server needed)
 *   birds poses [--species a,b] [--limit n] [--force]  draw asleep and flying poses for the birds (see docs/FLOCK.md)
 *   birds sync                              run the full 24h sync (cron target)
 *   birds refresh                           republish recent.json + the public API from the last sync (no spend)
 *   birds collect [--rebuild] [--no-wikipedia]  poll every station + write the family feeds (see COLLECTOR.md)
 *   birds name [<house> "New name"]          change what a house is called on the site (alone: list the names)
 *   birds admin                             run the admin website (see ADMIN.md)
 *   birds seed [--out <file>]              write a mock manifest for local dev
 *   birds generate --species "Name" [--scientific "X"] [--force] [--style key]
 *   birds retry-failed [--force]
 *   birds list-assets [--status ready]
 *   birds rebaseline [--force] [--dry-run]  re-detect every live bird's feet line (no cost)
 *   birds mend --species a,b [--poses] [--dry-run]  fill see-through patches in old drawings, or in their local poses (no cost)
 *   birds deground [--dry-run] [--species a,b]  take painted ground out from under published birds (no cost)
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
import {degroundLibrary} from '../src/assets/deground.js';
import {mendImage, mendPoses} from '../src/assets/mend.js';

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

/** Show the houses' names, or change one. @param {Record<string, any>} args */
async function cmdName(args) {
  const {loadCollectorConfig, loadStations, renameHouse} = await import('../src/collector/config.js');
  const {writeJson} = await import('../src/util/json-file.js');
  const {config, logger} = ctx();
  const cc = loadCollectorConfig(config);
  const [id, ...words] = process.argv.slice(3);
  if (!id) {
    for (const s of await loadStations(cc)) process.stdout.write(`  ${s.id.padEnd(16)} ${s.label}\n`);
    return;
  }
  const {list, before, after} = renameHouse(JSON.parse(await fs.readFile(cc.stationsFile, 'utf8')), id, words.join(' '));
  await writeJson(cc.stationsFile, list, {mode: (await fs.stat(cc.stationsFile)).mode & 0o777});
  const {runCollect} = await import('../src/collector/index.js');
  await runCollect({config, logger}, {rebuild: true});
  process.stdout.write(`"${before}" is now called "${after}". Its web addresses have not changed.\n`);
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

/**
 * Take the painted ground (a soft shadow, a cream oval) out from under drawings already
 * published. The bird is untouched and keeps its place, so its poses still fit.
 */
async function cmdDeground(args) {
  const {raw, config, logger} = await siteCtx();
  const store = createAssetStore({rootDir: config.storageDir, logger});
  const storage = createStorage(config);
  const species = typeof args.species === 'string' ? args.species.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  const dryRun = Boolean(args['dry-run']);
  const results = await degroundLibrary({config, store, storage, logger}, {dryRun, species});
  const changed = results.filter((r) => !r.skipped);
  for (const r of changed) {
    const b = r.baseline && r.baseline.from !== r.baseline.to ? `, feet line ${r.baseline.from ?? '-'} → ${r.baseline.to}` : '';
    process.stdout.write(`  ${r.styleKey}/${r.speciesKey}${b}\n`);
  }
  const clean = results.filter((r) => r.skipped === 'clean').length;
  process.stdout.write(`${dryRun ? 'would take the ground from' : 'took the ground from'} ${changed.length} of ${results.length} birds` +
    ` (${clean} had none)\n`);
  if (changed.length && !dryRun) await refreshOutputs({config: raw, logger});
}

/** The terminal side of `birds setup`: plain numbered questions, no dependencies. */
async function terminalIO() {
  const readline = await import('node:readline');
  const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
  const lines = rl[Symbol.asyncIterator]();
  const out = (/** @type {string} */ text) => process.stdout.write(text);
  const line = async () => {
    const next = await lines.next();
    if (next.done) throw new Error('setup stopped before it finished; nothing more was typed. Run it again to pick up where you left off.');
    return String(next.value);
  };
  /** @type {import('../src/setup/wizard.js').SetupIO} */
  const io = {
    say: (text = '') => out(text + '\n'),
    ask: async (question, fallback) => {
      out(`\n${question}${fallback ? ` [${fallback}]` : ''}\n> `);
      const answer = (await line()).trim();
      return answer === '' ? fallback ?? '' : answer;
    },
    choose: async (question, options, fallback = 0) => {
      out(`\n${question}\n`);
      options.forEach((option, i) => out(`  ${i + 1}. ${option}\n`));
      for (;;) {
        out(`Type a number [${fallback + 1}]\n> `);
        const answer = (await line()).trim();
        if (answer === '') return fallback;
        const n = Number(answer);
        if (Number.isInteger(n) && n >= 1 && n <= options.length) return n - 1;
      }
    },
    confirm: async (question, fallback = false) => {
      for (;;) {
        out(`\n${question} (y/n) [${fallback ? 'y' : 'n'}]\n> `);
        const answer = (await line()).trim().toLowerCase();
        if (answer === '') return fallback;
        if (answer === 'y' || answer === 'yes') return true;
        if (answer === 'n' || answer === 'no') return false;
      }
    },
  };
  return {io, close: () => rl.close()};
}

async function cmdSetup() {
  const os = await import('node:os');
  const {spawn, spawnSync} = await import('node:child_process');
  const {runSetup} = await import('../src/setup/wizard.js');
  const root = path.join(__dirname, '..');
  const {io, close} = await terminalIO();

  const collect = () =>
    new Promise((resolve) => {
      // A fresh process, so it reads the .env that setup has just written.
      const child = spawn(process.execPath, [path.join(root, 'bin', 'birds.js'), 'collect'], {
        cwd: root,
        stdio: ['ignore', 'inherit', 'inherit'],
        env: {...process.env, BIRD_LOG_LEVEL: process.env.BIRD_LOG_LEVEL ?? 'warn', NODE_NO_WARNINGS: '1'},
      });
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
    });

  // Offer to schedule the collector only where there is a crontab to add to.
  const listed = spawnSync('crontab', ['-l'], {encoding: 'utf8'});
  const hasCrontab = !listed.error && (listed.status === 0 || /no crontab/i.test(listed.stderr ?? ''));
  const addCron = !hasCrontab
    ? undefined
    : async (/** @type {string} */ cronLine) => {
        const current = listed.status === 0 ? listed.stdout : '';
        // Replace an earlier line for this same folder rather than adding a second one.
        const marker = `cd ${root} && `;
        const kept = current.split('\n').filter((l) => !(l.includes(marker) && l.includes('bin/birds.js collect')));
        while (kept.length && kept[kept.length - 1] === '') kept.pop();
        const written = spawnSync('crontab', ['-'], {input: [...kept, cronLine].join('\n') + '\n', encoding: 'utf8'});
        return !written.error && written.status === 0;
      };

  try {
    await runSetup({io, root, user: os.userInfo().username, home: os.homedir(), collect, addCron});
  } finally {
    close();
  }
}

/** Serve the family site and keep its feeds fresh, in one process. */
async function cmdStart() {
  const {createSiteServer} = await import('../src/site-server.js');
  const {runCollect} = await import('../src/collector/index.js');
  const {loadCollectorConfig, loadStations} = await import('../src/collector/config.js');
  const {config, logger} = ctx();
  const cc = loadCollectorConfig(config);
  await loadStations(cc); // fail now, with the "run setup" message, rather than on the first poll
  const port = Number(process.env.BIRD_SITE_PORT || 8080);
  const host = process.env.BIRD_SITE_HOST || '0.0.0.0';
  const everyMinutes = Math.max(1, Number(process.env.BIRD_COLLECT_EVERY_MINUTES || 5));
  const stamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

  const server = createSiteServer({siteDir: path.join(__dirname, '..', 'site'), feedDir: cc.feedDir});
  await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      const code = /** @type {any} */ (err).code;
      reject(new Error(code === 'EADDRINUSE' ? `port ${port} is already in use; set BIRD_SITE_PORT in .env to another one (or run setup again)`
        : code === 'EACCES' ? `this account may not use port ${port}; choose one above 1024 (BIRD_SITE_PORT in .env)` : String(err)));
    });
    server.listen(port, host, () => resolve(undefined));
  });
  process.stdout.write(`${stamp()}  the family site is at http://localhost:${port}  (checking the stations every ${everyMinutes} min; Ctrl-C stops it)\n`);

  let running = false;
  const poll = async () => {
    if (running) return; // a slow run must not pile up behind itself
    running = true;
    try {
      const out = await runCollect({config, logger});
      const down = out.stations.filter((s) => !s.ok);
      const added = out.stations.reduce((n, s) => n + (s.ok ? s.inserted : 0), 0);
      process.stdout.write(`${stamp()}  ${added} new detection${added === 1 ? '' : 's'}` +
        (down.length ? `; could not reach ${down.map((s) => `${s.id} (${s.error})`).join(', ')}` : '') + '\n');
    } catch (err) {
      process.stderr.write(`${stamp()}  collect failed: ${/** @type {any} */ (err)?.message ?? err}\n`);
    } finally {
      running = false;
    }
  };
  await poll();
  setInterval(poll, everyMinutes * 60_000);
}

/** Draw the extra poses (asleep, flying) for birds that have a perched drawing. @param {Record<string, any>} args */
async function cmdPoses(args) {
  const {runPoses} = await import('../src/poses/generate.js');
  const {loadCollectorConfig} = await import('../src/collector/config.js');
  const {config, logger} = ctx();
  const num = (/** @type {any} */ v) => (v === undefined || v === true ? undefined : Number(v));
  const out = await runPoses({config, cc: loadCollectorConfig(config), logger, say: (line) => process.stdout.write(line + '\n')}, {
    species: typeof args.species === 'string' ? args.species.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    limit: num(args.limit),
    parallel: num(args.parallel),
    maxImages: num(args['max-images']),
    force: Boolean(args.force),
    model: typeof args.model === 'string' ? args.model : undefined,
    quality: typeof args.quality === 'string' ? args.quality : undefined,
  });
  if (out.dryRun) return;
  // GPT Image prices: $30 per million output tokens, $8 per million image input tokens.
  const cost = (out.outputTokens * 30 + out.inputTokens * 8) / 1e6;
  process.stdout.write(`poses done: ${out.made} of ${out.images} pictures kept, about $${cost.toFixed(2)}.\n`);
  for (const s of out.skipped) process.stdout.write(`  left out: ${s.speciesKey} ${s.pose} (${s.reason})\n`);
  if (out.skipped.length) process.stdout.write('Run the command again to retry the ones left out.\n');
}

const COMMANDS = {
  poses: cmdPoses,
  setup: cmdSetup,
  start: cmdStart,
  sync: cmdSync,
  refresh: cmdRefresh,
  collect: cmdCollect,
  name: cmdName,
  admin: cmdAdmin,
  seed: cmdSeed,
  generate: cmdGenerate,
  'generate-all': cmdGenerateAll,
  'retry-failed': cmdRetryFailed,
  'list-assets': cmdListAssets,
  review: cmdReview,
  rebaseline: cmdRebaseline,
  deground: cmdDeground,
  mend: cmdMend,
};

/** Paint white plumage back in where an old cut-out erased it. @param {Record<string, any>} args */
async function cmdMend(args) {
  const species = typeof args.species === 'string' ? args.species.split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (!species.length) throw new Error('mend needs --species a,b: look at the birds first, a few real gaps look like patches');
  const dryRun = Boolean(args['dry-run']);
  const {raw, config, logger} = await siteCtx();
  if (args.poses) {
    const {loadCollectorConfig} = await import('../src/collector/config.js');
    const changed = await mendPoses(loadCollectorConfig(config).posesDir, species, {dryRun});
    process.stdout.write(`${dryRun ? 'would mend' : 'mended'} ${changed.length} poses\n`);
    return;
  }
  const store = createAssetStore({rootDir: config.storageDir, logger});
  const results = await degroundLibrary({config, store, storage: createStorage(config), logger}, {dryRun, species, edit: mendImage, note: 'patches filled'});
  const changed = results.filter((r) => !r.skipped);
  process.stdout.write(`${dryRun ? 'would mend' : 'mended'} ${changed.length} birds: ${changed.map((r) => r.speciesKey).join(', ') || 'none'}\n`);
  if (changed.length && !dryRun) await refreshOutputs({config: raw, logger});
}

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
