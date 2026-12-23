/**
 * Write the static JSON feeds the family site reads:
 *
 *   stations.json                 every station, when it was last reached
 *   <station>/today.json          today's birds (station-local day)
 *   <station>/days/index.json     every day with birds, newest first (the calendar)
 *   <station>/birds.json          every species the house has ever heard
 *   <station>/days/<date>.json    one day's birds as visits
 *   species/<sci-slug>.json       Wikipedia summary, facts, its map, and its habits at each house
 *   maps/<sci-slug>.webp          where the bird is through the year (see atlas.js)
 *   <station>/years/<year>.json   the year in review
 *   illustrations.json            speciesKey → bird art
 *
 * @module collector/feeds
 */

import path from 'node:path';
import {writeJson} from '../util/json-file.js';
import {normalizeSpeciesKey} from '../species/normalize.js';
import {summarizeDay, groupVisits} from './visits.js';
import {localDate, addDays} from './time.js';
import {streakEnding, returnOn, milestoneCrossed, yearReview} from './story.js';
import {sunTimes, clockAt} from './sun.js';
import {habits, companions} from './habits.js';

export const FEED_API_VERSION = 1;
const SPECIES_DAYS_KEPT = 60;
/** Raise this when species files gain something, so every one is written again on the next run. */
export const SPECIES_FORMAT = 2;

/** Species file slug from the scientific name: "Cyanocitta stelleri" → "cyanocitta-stelleri". @param {string} sciName */
export const speciesSlug = (sciName) => normalizeSpeciesKey(sciName);

/**
 * @param {Object} deps
 * @param {import('./db.js').CollectorDb} deps.db
 * @param {import('./config.js').CollectorConfig} deps.cc
 * @param {import('./config.js').Station[]} deps.stations
 * @param {Awaited<ReturnType<typeof import('./atlas.js').openAtlas>>} [deps.atlas]
 */
export function createFeedWriter({db, cc, stations, atlas}) {
  const base = cc.feedPublicBaseUrl;
  const stationInfo = (/** @type {import('./config.js').Station} */ s) => ({id: s.id, label: s.label, timezone: s.timezone, color: s.color, siteUrl: s.siteUrl});

  /** @type {Set<string>} */
  const yearsWritten = new Set();
  // Every date each species was heard, read once per station per run (a rebuild writes hundreds of days).
  /** @type {Map<string, Map<string, string[]>>} */
  const datesCache = new Map();
  const datesFor = (/** @type {import('./config.js').Station} */ station) => {
    let dates = datesCache.get(station.id);
    if (!dates) {
      dates = db.speciesDates(station.id, station.minConfidence);
      for (const s of db.speciesAtStation(station.id, station.minConfidence)) if (station.blockSpecies.includes(s.sciName)) dates.delete(s.speciesKey);
      datesCache.set(station.id, dates);
    }
    return dates;
  };

  /** @type {Map<string, string[]>} */
  const listenedCache = new Map();
  const listenedDates = (/** @type {import('./config.js').Station} */ station) => {
    let dates = listenedCache.get(station.id);
    if (!dates) listenedCache.set(station.id, dates = db.daysForStation(station.id, station.minConfidence).map((d) => d.date));
    return dates;
  };

  /** @param {import('./config.js').Station} station @param {string} date */
  function buildDay(station, date) {
    const detections = db
      .detectionsForDay(station.id, date, station.minConfidence)
      .filter((d) => !station.blockSpecies.includes(d.sciName));
    const firsts = db.firstDates(station.id, station.minConfidence);
    // Until a station has some history every bird would count as new and rare, so it
    // gets a settling-in period with neither flag.
    const known = db.familiarity(station.id, station.minConfidence);
    const settled = known.firstDay !== null && date >= addDays(known.firstDay, cc.settleDays);
    const rareLimit = Math.max(3, Math.floor(known.stationDays * cc.rareShare));
    const dates = datesFor(station);
    const birds = summarizeDay(detections, {gapMinutes: cc.visitGapMinutes}).map((b) => {
      const clip = db.getClip(station.id, date, b.speciesKey);
      const daysHeard = known.daysHeard.get(b.speciesKey) ?? 1;
      const firstEver = settled && firsts.get(b.speciesKey) === date;
      const heardOn = dates.get(b.speciesKey) ?? [];
      const streak = streakEnding(heardOn, date);
      const returned = settled && !firstEver ? returnOn(heardOn, date) : null;
      return {
        ...b,
        // Days in a row up to and including this one, once it is a real run.
        ...(streak >= 3 ? {streak} : {}),
        // Back after a season away, and when it arrived the year before.
        ...(returned ? {returned} : {}),
        // First time this house has ever heard this species.
        firstEver,
        // Days this house has heard it, and whether that makes it a rare visitor here.
        daysHeard,
        rare: settled && !firstEver && daysHeard <= rareLimit,
        clip: clip?.audioPath
          ? {
              audioUrl: `${base}/${clip.audioPath}`,
              spectrogramUrl: clip.spectrogramPath ? `${base}/${clip.spectrogramPath}` : null,
            }
          : null,
        speciesUrl: `${base}/species/${speciesSlug(b.scientificName)}.json`,
      };
    });
    // Did today's new birds carry the house past a round number?
    let before = 0, after = 0;
    for (const list of dates.values()) {
      if (list[0] < date) before++;
      if (list[0] <= date) after++;
    }
    const milestone = settled ? milestoneCrossed(before, after) : null;
    // When the sun rose and set that day, on the house's clock: tells the site which visits were in the dark.
    // Only the two times are published, never the position they were worked out from.
    const sun = station.latitude !== null && station.longitude !== null ? sunTimes(date, station.latitude, station.longitude) : null;
    return {
      apiVersion: FEED_API_VERSION, station: stationInfo(station), date, speciesCount: birds.length,
      ...(milestone ? {milestone} : {}),
      ...(sun ? {sun: {riseLocal: clockAt(sun.sunrise, station.timezone), setLocal: clockAt(sun.sunset, station.timezone)}} : {}),
      birds,
    };
  }

  return {
    /** @param {import('./config.js').Station} station @param {string} date @param {Date} now */
    async writeDay(station, date, now) {
      const day = {...buildDay(station, date), generatedAt: now.toISOString()};
      await writeJson(path.join(cc.feedDir, station.id, 'days', `${date}.json`), day);
      return day;
    },

    /** today.json + the calendar index. @param {import('./config.js').Station} station @param {Date} now */
    async writeStation(station, now) {
      const today = localDate(now, station.timezone);
      const days = db.daysForStation(station.id, station.minConfidence);
      const day = buildDay(station, today);
      // So a morning with no visitors yet is never an empty page.
      const latest = days.find((d) => d.date < today && d.species > 0);
      await writeJson(path.join(cc.feedDir, station.id, 'today.json'), {
        ...day,
        generatedAt: now.toISOString(),
        previousDay: latest ? {date: latest.date, url: `${base}/${station.id}/days/${latest.date}.json`} : null,
      });
      await writeJson(path.join(cc.feedDir, station.id, 'days', 'index.json'), {
        apiVersion: FEED_API_VERSION,
        station: stationInfo(station),
        generatedAt: now.toISOString(),
        days: days.map((d) => ({...d, url: `${base}/${station.id}/days/${d.date}.json`})),
      });
      // Every bird this house has ever heard, most often heard first.
      const known = db.familiarity(station.id, station.minConfidence);
      const settled = known.firstDay !== null && today >= addDays(known.firstDay, cc.settleDays);
      const rareLimit = Math.max(3, Math.floor(known.stationDays * cc.rareShare));
      const everyone = db
        .speciesAtStation(station.id, station.minConfidence)
        .filter((s) => !station.blockSpecies.includes(s.sciName))
        .map(({sciName, ...s}) => ({
          ...s,
          scientificName: sciName,
          rare: settled && s.daysHeard <= rareLimit,
          speciesUrl: `${base}/species/${speciesSlug(sciName)}.json`,
        }));
      // The year in review, for every year the house has listened in.
      const names = new Map(everyone.map((b) => [b.speciesKey, {commonName: b.commonName, scientificName: b.scientificName}]));
      const years = [...new Set(days.map((d) => Number(d.date.slice(0, 4))))].sort((a, b) => b - a);
      for (const year of years) {
        // Past years never change; write them once (and again on a rebuild, which clears the cache).
        if (year !== Number(today.slice(0, 4)) && yearsWritten.has(`${station.id}/${year}`)) continue;
        const review = yearReview({year, days, speciesDates: datesFor(station), names, speciesUrl: (sci) => `${base}/species/${speciesSlug(sci)}.json`});
        if (review) await writeJson(path.join(cc.feedDir, station.id, 'years', `${year}.json`), {apiVersion: FEED_API_VERSION, station: stationInfo(station), generatedAt: now.toISOString(), ...review});
        yearsWritten.add(`${station.id}/${year}`);
      }
      await writeJson(path.join(cc.feedDir, station.id, 'birds.json'), {
        apiVersion: FEED_API_VERSION,
        station: stationInfo(station),
        generatedAt: now.toISOString(),
        years: years.map((year) => ({year, url: `${base}/${station.id}/years/${year}.json`})),
        today,
        daysListening: known.stationDays,
        count: everyone.length,
        birds: everyone,
      });
      return {today, speciesToday: day.speciesCount, days: days.length, speciesEver: everyone.length};
    },

    /** @param {{sciName: string, commonName: string, speciesKey: string, wiki: any}} species @param {Date} now */
    async writeSpecies(species, now) {
      /** @type {Record<string, unknown>} */
      const houses = {};
      for (const station of stations) {
        if (station.blockSpecies.includes(species.sciName)) continue;
        const detections = db.detectionsForSpecies(station.id, species.sciName, station.minConfidence);
        if (detections.length === 0) continue;
        /** @type {Map<string, typeof detections>} */
        const byDate = new Map();
        for (const d of detections) {
          const list = byDate.get(d.localDate);
          if (list) list.push(d);
          else byDate.set(d.localDate, [d]);
        }
        const days = [...byDate.entries()]
          .sort((a, b) => b[0].localeCompare(a[0]))
          .slice(0, SPECIES_DAYS_KEPT)
          .map(([date, list]) => {
            const visits = groupVisits(list, {gapMinutes: cc.visitGapMinutes});
            return {
              date,
              visitCount: visits.length,
              firstHeardLocal: visits[0]?.startLocal ?? null,
              lastHeardLocal: visits[visits.length - 1]?.endLocal ?? null,
            };
          });
        houses[station.id] = {
          label: station.label,
          timezone: station.timezone,
          firstHeardAt: detections[0]?.detectedAt ?? null,
          lastHeardAt: detections[detections.length - 1]?.detectedAt ?? null,
          daysHeard: byDate.size,
          days,
          // The 75 km square of the map the house is in; its position is never published.
          square: atlas?.square(station.latitude, station.longitude) ?? null,
          ...habits({detections, listened: listenedDates(station)}),
          companions: companions(db.companyKept(station.id, species.sciName, station.minConfidence))
            .filter((c) => !station.blockSpecies.includes(c.scientificName)),
          clip: (() => {
            const clip = db.latestClip(station.id, species.speciesKey);
            return clip ? {date: clip.date, audioUrl: `${base}/${clip.audioPath}`} : null;
          })(),
        };
      }
      const wiki = species.wiki?.status === 'ok' ? species.wiki : null;
      await writeJson(path.join(cc.feedDir, 'species', `${speciesSlug(species.sciName)}.json`), {
        apiVersion: FEED_API_VERSION,
        generatedAt: now.toISOString(),
        speciesKey: species.speciesKey,
        commonName: species.commonName,
        scientificName: species.sciName,
        wikipedia: wiki
          ? {title: wiki.title, url: wiki.url, description: wiki.description ?? null, extract: wiki.extract, photo: wiki.photo ?? null, credit: wiki.credit}
          : null,
        atlas: (await atlas?.bird(speciesSlug(species.sciName))) ?? null,
        houses,
      });
    },

    /** species slug → a clean recording from xeno-canto. @param {Record<string, unknown>} references @param {Date} now */
    async writeReferences(references, now) {
      await writeJson(path.join(cc.feedDir, 'references.json'), {apiVersion: FEED_API_VERSION, generatedAt: now.toISOString(), credit: 'Recordings from xeno-canto.org', references});
    },

    /** speciesKey → picture, joined by the site. @param {Record<string, unknown>} illustrations @param {Date} now */
    async writeIllustrations(illustrations, now) {
      await writeJson(path.join(cc.feedDir, 'illustrations.json'), {
        apiVersion: FEED_API_VERSION,
        generatedAt: now.toISOString(),
        illustrations,
      });
    },

    /**
     * @param {Record<string, {today: string, speciesToday: number, days: number, speciesEver: number}>} perStation
     * @param {Date} now
     * @param {Record<string, unknown>} [weather] by station id
     */
    async writeStationsIndex(perStation, now, weather = {}) {
      await writeJson(path.join(cc.feedDir, 'stations.json'), {
        apiVersion: FEED_API_VERSION,
        generatedAt: now.toISOString(),
        // Choices the person running the site has made for every reader.
        site: {animations: cc.siteAnimations !== false},
        stations: stations.map((s) => {
          const st = db.getStation(s.id);
          return {
            ...stationInfo(s),
            // Which half of the world, for the seasons and the moon. The position itself is not published.
            southern: s.latitude !== null && s.latitude < 0,
            // Reached on the latest attempt? The site shows a quiet line when not.
            online: Boolean(st?.lastReachedAt) && !st?.lastError,
            lastReachedAt: st?.lastReachedAt ?? null,
            lastAttemptAt: st?.lastAttemptAt ?? null,
            lastDetectionAt: db.lastDetectionAt(s.id),
            today: perStation[s.id]?.today ?? null,
            speciesToday: perStation[s.id]?.speciesToday ?? 0,
            daysWithBirds: perStation[s.id]?.days ?? 0,
            speciesEver: perStation[s.id]?.speciesEver ?? 0,
            birdsUrl: `${base}/${s.id}/birds.json`,
            // Current weather and sun times at the house, or null. The position itself is not published.
            weather: weather[s.id] ?? null,
            todayUrl: `${base}/${s.id}/today.json`,
            daysUrl: `${base}/${s.id}/days/index.json`,
          };
        }),
      });
    },
  };
}
