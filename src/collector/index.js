/**
 * The collector run (cron entry point: `birds collect`).
 *
 * For each station: fetch rows after the stored cursor, store them, advance the
 * cursor. Then resolve Wikipedia for new species, copy the day's best clips and
 * write the static feeds. A station that fails to respond is skipped: its feeds
 * keep the last data and stations.json records when it was last reached; the next
 * successful poll backfills from the cursor.
 * @module collector
 */

import path from 'node:path';
import {readJson, writeJson} from '../util/json-file.js';
import {normalizeSpeciesKey} from '../species/normalize.js';
import {loadCollectorConfig, loadStations} from './config.js';
import {openCollectorDb} from './db.js';
import {createBirdNetPiAdapter} from './adapters/birdnet-pi.js';
import {createWikipedia} from './wikipedia.js';
import {createClipCopier} from './clips.js';
import {createFeedWriter, SPECIES_FORMAT} from './feeds.js';
import {openAtlas} from './atlas.js';
import {loadIllustrations} from './illustrations.js';
import {publishLocalPoses} from './poses.js';
import {loadReferenceSongs} from './xeno-canto.js';
import {speciesSlug} from './feeds.js';
import {loadWeather} from './weather.js';
import {bodyLengthLookup} from './body-lengths.js';
import {zonedToUtc, localDate, addDays} from './time.js';

const WIKI_RETRY_MS = 7 * 24 * 3600 * 1000;

/**
 * @param {Object} deps
 * @param {import('../config.js').BirdConfig} deps.config
 * @param {import('../logger.js').Logger} [deps.logger]
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {import('./config.js').CollectorConfig} [deps.collectorConfig]
 * @param {import('./config.js').Station[]} [deps.stations]
 * @param {import('./db.js').CollectorDb} [deps.db]   left open when passed in
 * @param {{now?: Date, rebuild?: boolean, wikipedia?: boolean}} [opts]
 */
export async function runCollect(deps, opts = {}) {
  const {config, logger} = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = opts.now ?? new Date();
  const cc = deps.collectorConfig ?? loadCollectorConfig(config);
  const stations = deps.stations ?? (await loadStations(cc));
  const db = deps.db ?? (await openCollectorDb(cc.dbFile));

  try {
    /** @type {Map<string, Set<string>>} station id → days that gained rows */
    const touchedDays = new Map();
    /** @type {Set<string>} */
    const touchedSpecies = new Set();
    /** @type {Array<{id: string, ok: boolean, mode?: string, inserted?: number, error?: string}>} */
    const results = [];
    /** @type {Map<string, {adapter: ReturnType<typeof createBirdNetPiAdapter>, headers: Record<string, string>}>} */
    const reached = new Map();

    // ---- 1. poll every station ------------------------------------------------
    for (const station of stations) {
      db.ensureStation(station.id);
      /** @type {Record<string, string>} */
      const headers = {'user-agent': cc.userAgent};
      if (station.access) {
        if (cc.accessClientId && cc.accessClientSecret) {
          headers['CF-Access-Client-Id'] = cc.accessClientId;
          headers['CF-Access-Client-Secret'] = cc.accessClientSecret;
        } else {
          logger?.warn('station wants the Access service token but BIRD_ACCESS_CLIENT_ID/SECRET are not set', {station: station.id});
        }
      }
      // The add-on's own shared secret, when the Pi was installed with --token:
      // BIRD_STATION_TOKEN_<ID>, the id in capitals with dashes as underscores.
      const stationToken = process.env[`BIRD_STATION_TOKEN_${station.id.toUpperCase().replace(/-/g, '_')}`];
      if (stationToken) headers['X-Birds-Token'] = stationToken;
      const adapter = createBirdNetPiAdapter({station, headers, fetchImpl, timeoutMs: cc.timeoutMs, fallbackWindowHours: cc.fallbackWindowHours});
      const days = new Set();
      touchedDays.set(station.id, days);
      try {
        let cursor = db.getStation(station.id)?.cursor ?? 0;
        let inserted = 0;
        let mode = 'cursor';
        for (let page = 0; page < cc.maxPagesPerRun; page++) {
          const res = await adapter.fetchSince(cursor, cc.pageSize);
          mode = res.mode;
          const rows = [];
          for (const r of res.rows) {
            const at = zonedToUtc(r.date, r.time, station.timezone);
            if (!at) continue;
            rows.push({...r, detectedAt: at.toISOString(), speciesKey: normalizeSpeciesKey(r.commonName)});
          }
          const out = db.insertDetections(station.id, rows);
          inserted += out.inserted;
          for (const d of out.dates) days.add(d);
          for (const s of out.species) touchedSpecies.add(s);
          cursor = res.nextCursor;
          // Persist after every page so a crash mid-backfill resumes where it stopped.
          db.markReached(station.id, {cursor, mode, at: now.toISOString()});
          if (!res.hasMore) break;
        }
        if (mode === 'window') {
          logger?.warn('station has no cursor shim yet; used the rolling-window shim', {station: station.id});
        }
        reached.set(station.id, {adapter, headers});
        results.push({id: station.id, ok: true, mode, inserted});
        logger?.info('station polled', {station: station.id, mode, inserted, cursor});
      } catch (err) {
        const message = /** @type {any} */ (err)?.message ?? String(err);
        db.markFailed(station.id, {error: message, at: now.toISOString()});
        results.push({id: station.id, ok: false, error: message});
        logger?.error('station unreachable', {station: station.id, error: message});
      }
    }

    // ---- 2. Wikipedia, once per species ---------------------------------------
    let wikiResolved = 0;
    if (opts.wikipedia !== false) {
      const overrides = await readJson(cc.wikipediaOverridesFile, {});
      const wikipedia = createWikipedia({userAgent: cc.userAgent, overrides, fetchImpl, timeoutMs: cc.timeoutMs});
      const due = db.allSpecies().filter((s) => {
        if (!s.wikiCheckedAt) return true;
        if (s.wiki?.status === 'ok') return false;
        // Unresolved: try again weekly, or at once when an override was added.
        return Boolean(overrides[s.sciName]) || now.getTime() - Date.parse(s.wikiCheckedAt) > WIKI_RETRY_MS;
      });
      for (const s of due.slice(0, cc.wikipediaMaxPerRun)) {
        try {
          const entry = await wikipedia.resolve(s.sciName);
          db.saveWiki(s.sciName, entry, now.toISOString());
          touchedSpecies.add(s.sciName);
          wikiResolved++;
          if (entry.status === 'missing') {
            logger?.warn('no Wikipedia article found; add an override', {scientificName: s.sciName, commonName: s.commonName});
          }
        } catch (err) {
          const message = String(/** @type {any} */ (err)?.message ?? err);
          // Rate-limited: stop for this run instead of failing every remaining lookup.
          // Unidentified clients get a small allowance, so say how to get a larger one.
          if (message.includes('429')) {
            logger?.warn('Wikipedia is rate-limiting lookups; the rest will be done on later runs. Set BIRD_COLLECTOR_USER_AGENT to something that identifies you (a site or an email) for a larger allowance.', {resolved: wikiResolved, remaining: due.length - wikiResolved});
            break;
          }
          // Network trouble: leave it unchecked so the next run retries.
          logger?.warn('wikipedia lookup failed', {scientificName: s.sciName, error: message});
        }
      }
    }

    // ---- 3. clips + feeds -----------------------------------------------------
    const atlas = await openAtlas({feedDir: cc.feedDir, publicBase: cc.feedPublicBaseUrl, logger});
    const feeds = createFeedWriter({db, cc, stations, atlas});
    const clips = createClipCopier({db, cc, fetchImpl, logger});
    let clipsCopied = 0;
    let clipsPruned = 0;
    // Species files are only written when something about them changes: a new visit, a
    // recording that has gone, or a newer version of this program with more to say.
    const formatFile = path.join(cc.feedDir, 'species', 'format.json');
    let staleSpecies = (await readJson(formatFile, null))?.format !== SPECIES_FORMAT;
    /** @type {Record<string, {today: string, speciesToday: number, days: number, speciesEver: number}>} */
    const perStation = {};
    for (const station of stations) {
      const today = localDate(now, station.timezone);
      const days = opts.rebuild
        ? new Set(db.daysForStation(station.id, 0).map((d) => d.date))
        : touchedDays.get(station.id) ?? new Set();
      const live = reached.get(station.id);
      if (cc.clipsEnabled && live) {
        const oldest = addDays(today, -cc.clipLookbackDays);
        for (const date of days) {
          if (date >= oldest) clipsCopied += await clips.copyDay(station, live.adapter, live.headers, date);
        }
      }
      // Old clips go, and the day files that linked to them lose their "Hear it" button.
      if (cc.clipKeepDays > 0) {
        const pruned = await clips.pruneBefore(station, addDays(today, -cc.clipKeepDays));
        clipsPruned += pruned.length;
        if (pruned.length) staleSpecies = true;
        for (const date of pruned) days.add(date);
      }
      for (const date of days) await feeds.writeDay(station, date, now);
      perStation[station.id] = await feeds.writeStation(station, now);
    }
    const allSpecies = db.allSpecies();
    for (const s of allSpecies) {
      if (opts.rebuild || staleSpecies || touchedSpecies.has(s.sciName)) await feeds.writeSpecies(s, now);
    }
    await writeJson(formatFile, {format: SPECIES_FORMAT});
    const weather = await loadWeather({
      stations,
      url: cc.weatherUrl,
      airUrl: cc.airUrl,
      auroraUrl: cc.auroraUrl,
      cacheFile: cc.weatherCacheFile,
      fetchImpl,
      userAgent: cc.userAgent,
      timeoutMs: cc.timeoutMs,
      now,
      logger,
    });
    await feeds.writeStationsIndex(perStation, now, weather);
    const source = ['generated', 'wikipedia', 'none'].includes(cc.illustrations)
      ? cc.illustrations
      : cc.illustrationsUrl && cc.illustrationsUrl !== 'off' ? 'generated' : 'wikipedia';
    const illustrations = source !== 'generated' ? {} : await loadIllustrations({
      url: cc.illustrationsUrl,
      cacheFile: cc.illustrationsCacheFile,
      fetchImpl,
      userAgent: cc.userAgent,
      timeoutMs: cc.timeoutMs,
      logger,
    });
    // Wikipedia's lead photo stands in wherever there is no drawing.
    if (source !== 'none') {
      for (const s of allSpecies) {
        const photo = s.wiki?.status === 'ok' ? s.wiki.photo : null;
        if (!illustrations[s.speciesKey] && photo?.url) {
          illustrations[s.speciesKey] = {url: photo.url, thumbnailUrl: photo.url, kind: 'photo', credit: 'Photo from Wikipedia', pageUrl: s.wiki.url};
        }
      }
    }
    // Real body lengths, so the site can draw the birds at believable relative sizes.
    const lengthOf = bodyLengthLookup(await readJson(cc.bodyLengthsFile, {}));
    /** @type {string[]} */
    const sizeMissing = [];
    for (const s of allSpecies) {
      const lengthCm = lengthOf(s.sciName);
      if (lengthCm === null) sizeMissing.push(s.sciName);
      else if (illustrations[s.speciesKey]) illustrations[s.speciesKey] = {...illustrations[s.speciesKey], lengthCm};
    }
    // Extra poses kept in the data folder (asleep, flying) join the drawings they belong to.
    // A photograph has no poses: only the same hand can draw the same bird again.
    const localPoses = await publishLocalPoses({posesDir: cc.posesDir, feedDir: cc.feedDir, publicBase: cc.feedPublicBaseUrl, logger});
    for (const [speciesKey, local] of Object.entries(localPoses)) {
      const pic = illustrations[speciesKey];
      if (!pic || pic.kind !== 'generated') continue;
      // Poses drawn from an earlier version of the bird would not match it; leave them out until redrawn.
      // A touched-up copy of the same drawing (its ground taken away, say) still matches.
      if (local.source && local.source !== pic.url && !pic.sameDrawingAs?.includes(local.source)) continue;
      illustrations[speciesKey] = {...pic, poses: {...pic.poses, ...local.poses}};
    }
    await feeds.writeIllustrations(illustrations, now);
    // Reference recordings, when a xeno-canto key is set: one small file the bird pages read.
    if (cc.xenoCantoKey) {
      const songs = await loadReferenceSongs({apiKey: cc.xenoCantoKey, cacheFile: cc.referenceSongsCacheFile, species: allSpecies, fetchImpl, userAgent: cc.userAgent, now, logger});
      await feeds.writeReferences(Object.fromEntries(Object.entries(songs).map(([sciName, r]) => [speciesSlug(sciName), r])), now);
    }

    return {
      stations: results,
      species: allSpecies.length,
      wikiResolved,
      wikiMissing: db.allSpecies().filter((s) => s.wiki?.status === 'missing').map((s) => s.sciName),
      clipsCopied,
      clipDaysPruned: clipsPruned,
      sizeMissing,
      feedDir: cc.feedDir,
    };
  } finally {
    if (!deps.db) db.close();
  }
}
