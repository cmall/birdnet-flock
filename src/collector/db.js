/**
 * The collector's SQLite store (node:sqlite, built into Node 22.5+ — no native
 * dependency to build on the server). Holds every detection from every station,
 * each station's cursor, the Wikipedia cache and the copied clips.
 * @module collector/db
 */

import {mkdirSync} from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS detections (
  id INTEGER PRIMARY KEY,
  station_id TEXT NOT NULL,
  source_rowid INTEGER,
  local_date TEXT NOT NULL,
  local_time TEXT NOT NULL,
  detected_at TEXT NOT NULL,
  common_name TEXT NOT NULL,
  sci_name TEXT NOT NULL,
  species_key TEXT NOT NULL,
  confidence REAL,
  file_name TEXT,
  UNIQUE (station_id, local_date, local_time, sci_name)
);
CREATE INDEX IF NOT EXISTS detections_station_date ON detections (station_id, local_date);
CREATE INDEX IF NOT EXISTS detections_sci ON detections (sci_name);
CREATE TABLE IF NOT EXISTS stations (
  id TEXT PRIMARY KEY,
  cursor INTEGER NOT NULL DEFAULT 0,
  mode TEXT,
  last_attempt_at TEXT,
  last_reached_at TEXT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS species (
  sci_name TEXT PRIMARY KEY,
  common_name TEXT NOT NULL,
  species_key TEXT NOT NULL,
  wiki_json TEXT,
  wiki_checked_at TEXT
);
CREATE TABLE IF NOT EXISTS clips (
  station_id TEXT NOT NULL,
  local_date TEXT NOT NULL,
  species_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  confidence REAL,
  audio_path TEXT,
  spectrogram_path TEXT,
  PRIMARY KEY (station_id, local_date, species_key)
);
`;

/**
 * @param {string} file path, or ':memory:' for tests
 */
export async function openCollectorDb(file) {
  // Imported lazily so the rest of the worker still runs on a Node without node:sqlite.
  const {DatabaseSync} = await import('node:sqlite');
  if (file !== ':memory:') mkdirSync(path.dirname(file), {recursive: true});
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  const q = {
    insert: db.prepare(
      `INSERT OR IGNORE INTO detections
         (station_id, source_rowid, local_date, local_time, detected_at, common_name, sci_name, species_key, confidence, file_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ),
    // A row first seen through the window shim gains its rowid + clip name later.
    enrich: db.prepare(
      `UPDATE detections SET source_rowid = COALESCE(source_rowid, ?), file_name = COALESCE(file_name, ?)
       WHERE station_id = ? AND local_date = ? AND local_time = ? AND sci_name = ?`
    ),
    species: db.prepare(
      `INSERT INTO species (sci_name, common_name, species_key) VALUES (?, ?, ?)
       ON CONFLICT (sci_name) DO UPDATE SET common_name = excluded.common_name, species_key = excluded.species_key`
    ),
  };

  /** @param {any} r */
  const toDetection = (r) => ({
    stationId: /** @type {string} */ (r.station_id),
    localDate: /** @type {string} */ (r.local_date),
    localTime: /** @type {string} */ (r.local_time),
    detectedAt: /** @type {string} */ (r.detected_at),
    commonName: /** @type {string} */ (r.common_name),
    sciName: /** @type {string} */ (r.sci_name),
    speciesKey: /** @type {string} */ (r.species_key),
    confidence: /** @type {number | null} */ (r.confidence),
    fileName: /** @type {string | null} */ (r.file_name),
  });

  return {
    close: () => db.close(),

    /** @param {string} id */
    ensureStation(id) {
      db.prepare('INSERT OR IGNORE INTO stations (id) VALUES (?)').run(id);
    },
    /** @param {string} id */
    getStation(id) {
      const r = /** @type {any} */ (db.prepare('SELECT * FROM stations WHERE id = ?').get(id));
      return r
        ? {
            id,
            cursor: Number(r.cursor),
            mode: /** @type {string | null} */ (r.mode),
            lastAttemptAt: /** @type {string | null} */ (r.last_attempt_at),
            lastReachedAt: /** @type {string | null} */ (r.last_reached_at),
            lastError: /** @type {string | null} */ (r.last_error),
          }
        : null;
    },
    /** @param {string} id @param {{cursor: number, mode: string, at: string}} v */
    markReached(id, v) {
      db.prepare('UPDATE stations SET cursor = ?, mode = ?, last_attempt_at = ?, last_reached_at = ?, last_error = NULL WHERE id = ?')
        .run(v.cursor, v.mode, v.at, v.at, id);
    },
    /** @param {string} id @param {{error: string, at: string}} v */
    markFailed(id, v) {
      db.prepare('UPDATE stations SET last_attempt_at = ?, last_error = ? WHERE id = ?').run(v.at, v.error.slice(0, 300), id);
    },

    /**
     * Append detections (idempotent). Returns which days and species gained rows.
     * @param {string} stationId
     * @param {Array<{rowid: number | null, date: string, time: string, detectedAt: string, commonName: string, sciName: string, speciesKey: string, confidence: number | null, fileName: string | null}>} rows
     */
    insertDetections(stationId, rows) {
      let inserted = 0;
      /** @type {Set<string>} */ const dates = new Set();
      /** @type {Set<string>} */ const species = new Set();
      db.exec('BEGIN');
      try {
        for (const r of rows) {
          const res = q.insert.run(stationId, r.rowid, r.date, r.time, r.detectedAt, r.commonName, r.sciName, r.speciesKey, r.confidence, r.fileName);
          if (Number(res.changes) > 0) {
            inserted++;
            dates.add(r.date);
            species.add(r.sciName);
            q.species.run(r.sciName, r.commonName, r.speciesKey);
          } else if (r.rowid !== null || r.fileName !== null) {
            const up = q.enrich.run(r.rowid, r.fileName, stationId, r.date, r.time, r.sciName);
            if (Number(up.changes) > 0 && r.fileName !== null) dates.add(r.date);
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return {inserted, dates, species};
    },

    /** @param {string} stationId @param {string} date @param {number} minConfidence */
    detectionsForDay(stationId, date, minConfidence) {
      return db
        .prepare('SELECT * FROM detections WHERE station_id = ? AND local_date = ? AND COALESCE(confidence, 1) >= ? ORDER BY detected_at')
        .all(stationId, date, minConfidence)
        .map(toDetection);
    },
    /** Every day with at least one detection over the floor, newest first. @param {string} stationId @param {number} minConfidence */
    daysForStation(stationId, minConfidence) {
      return db
        .prepare(
          `SELECT local_date AS date, COUNT(DISTINCT species_key) AS species, COUNT(*) AS detections
           FROM detections WHERE station_id = ? AND COALESCE(confidence, 1) >= ?
           GROUP BY local_date ORDER BY local_date DESC`
        )
        .all(stationId, minConfidence)
        .map((r) => ({date: String(r.date), species: Number(r.species), detections: Number(r.detections)}));
    },
    /** First local date each species was heard at a station. @param {string} stationId @param {number} minConfidence */
    firstDates(stationId, minConfidence) {
      /** @type {Map<string, string>} */
      const out = new Map();
      for (const r of db
        .prepare('SELECT species_key, MIN(local_date) AS d FROM detections WHERE station_id = ? AND COALESCE(confidence, 1) >= ? GROUP BY species_key')
        .all(stationId, minConfidence)) {
        out.set(String(r.species_key), String(r.d));
      }
      return out;
    },
    /**
     * How well a station knows each species: the number of days it has been heard, and
     * the station's own first day and day count. Used to tell a rare visitor from a regular.
     * @param {string} stationId @param {number} minConfidence
     */
    familiarity(stationId, minConfidence) {
      /** @type {Map<string, number>} */
      const daysHeard = new Map();
      for (const r of db
        .prepare('SELECT species_key, COUNT(DISTINCT local_date) AS n FROM detections WHERE station_id = ? AND COALESCE(confidence, 1) >= ? GROUP BY species_key')
        .all(stationId, minConfidence)) {
        daysHeard.set(String(r.species_key), Number(r.n));
      }
      const s = /** @type {any} */ (db
        .prepare('SELECT MIN(local_date) AS first, COUNT(DISTINCT local_date) AS days FROM detections WHERE station_id = ? AND COALESCE(confidence, 1) >= ?')
        .get(stationId, minConfidence));
      return {daysHeard, firstDay: /** @type {string | null} */ (s?.first ?? null), stationDays: Number(s?.days ?? 0)};
    },
    /**
     * Every date each species has been heard at a station, oldest first.
     * @param {string} stationId @param {number} minConfidence
     * @returns {Map<string, string[]>} speciesKey → sorted local dates
     */
    speciesDates(stationId, minConfidence) {
      /** @type {Map<string, string[]>} */
      const out = new Map();
      for (const r of db
        .prepare('SELECT DISTINCT species_key, local_date FROM detections WHERE station_id = ? AND COALESCE(confidence, 1) >= ? ORDER BY species_key, local_date')
        .all(stationId, minConfidence)) {
        const list = out.get(String(r.species_key));
        if (list) list.push(String(r.local_date));
        else out.set(String(r.species_key), [String(r.local_date)]);
      }
      return out;
    },
    /** Every species a station has heard, with how often and when. @param {string} stationId @param {number} minConfidence */
    speciesAtStation(stationId, minConfidence) {
      return db
        .prepare(
          `SELECT species_key, MAX(common_name) AS common_name, MAX(sci_name) AS sci_name,
                  COUNT(DISTINCT local_date) AS days, COUNT(*) AS detections,
                  MIN(local_date) AS first, MAX(local_date) AS last
           FROM detections WHERE station_id = ? AND COALESCE(confidence, 1) >= ?
           GROUP BY species_key ORDER BY days DESC, detections DESC, common_name`
        )
        .all(stationId, minConfidence)
        .map((r) => ({
          speciesKey: String(r.species_key),
          commonName: String(r.common_name),
          sciName: String(r.sci_name),
          daysHeard: Number(r.days),
          detections: Number(r.detections),
          firstHeardDate: String(r.first),
          lastHeardDate: String(r.last),
        }));
    },
    /** @param {string} stationId @param {string} sciName @param {number} minConfidence */
    detectionsForSpecies(stationId, sciName, minConfidence) {
      return db
        .prepare('SELECT * FROM detections WHERE station_id = ? AND sci_name = ? AND COALESCE(confidence, 1) >= ? ORDER BY detected_at')
        .all(stationId, sciName, minConfidence)
        .map(toDetection);
    },
    /**
     * For each other bird at a station: in how many of this bird's hours it was heard too, and in how many hours at all.
     * @param {string} stationId @param {string} sciName @param {number} minConfidence
     */
    companyKept(stationId, sciName, minConfidence) {
      const hour = "local_date || ' ' || substr(local_time, 1, 2)";
      const where = 'station_id = ? AND COALESCE(confidence, 1) >= ?';
      const mine = `SELECT DISTINCT ${hour} FROM detections WHERE ${where} AND sci_name = ?`;
      const one = (/** @type {string} */ sql, /** @type {any[]} */ ...args) => Number(/** @type {any} */ (db.prepare(sql).get(...args)).n);
      return {
        slots: one(`SELECT COUNT(DISTINCT ${hour}) AS n FROM detections WHERE ${where} AND sci_name = ?`, stationId, minConfidence, sciName),
        all: one(`SELECT COUNT(DISTINCT ${hour}) AS n FROM detections WHERE ${where}`, stationId, minConfidence),
        others: db
          .prepare(
            `SELECT species_key, MAX(common_name) AS common_name, sci_name, COUNT(DISTINCT ${hour}) AS total,
                    COUNT(DISTINCT CASE WHEN ${hour} IN (${mine}) THEN ${hour} END) AS together
             FROM detections WHERE ${where} AND sci_name <> ? GROUP BY sci_name HAVING together >= 5`
          )
          .all(stationId, minConfidence, sciName, stationId, minConfidence, sciName)
          .map((r) => ({speciesKey: String(r.species_key), commonName: String(r.common_name), sciName: String(r.sci_name), total: Number(r.total), together: Number(r.together)})),
      };
    },
    /** @param {string} stationId */
    lastDetectionAt(stationId) {
      const r = /** @type {any} */ (db.prepare('SELECT MAX(detected_at) AS t FROM detections WHERE station_id = ?').get(stationId));
      return /** @type {string | null} */ (r?.t ?? null);
    },

    allSpecies() {
      return db.prepare('SELECT * FROM species ORDER BY common_name').all().map((r) => ({
        sciName: String(r.sci_name),
        commonName: String(r.common_name),
        speciesKey: String(r.species_key),
        wiki: r.wiki_json ? JSON.parse(String(r.wiki_json)) : null,
        wikiCheckedAt: /** @type {string | null} */ (r.wiki_checked_at ?? null),
      }));
    },
    /** @param {string} sciName @param {unknown} wiki @param {string} at */
    saveWiki(sciName, wiki, at) {
      db.prepare('UPDATE species SET wiki_json = ?, wiki_checked_at = ? WHERE sci_name = ?').run(JSON.stringify(wiki), at, sciName);
    },

    /** @param {string} stationId @param {string} date @param {string} speciesKey */
    getClip(stationId, date, speciesKey) {
      const r = /** @type {any} */ (db.prepare('SELECT * FROM clips WHERE station_id = ? AND local_date = ? AND species_key = ?').get(stationId, date, speciesKey));
      return r
        ? {
            fileName: String(r.file_name),
            confidence: /** @type {number | null} */ (r.confidence),
            audioPath: /** @type {string | null} */ (r.audio_path),
            spectrogramPath: /** @type {string | null} */ (r.spectrogram_path),
          }
        : null;
    },
    /** The newest recording of a bird that is still kept. @param {string} stationId @param {string} speciesKey */
    latestClip(stationId, speciesKey) {
      const r = /** @type {any} */ (db
        .prepare('SELECT local_date, audio_path FROM clips WHERE station_id = ? AND species_key = ? AND audio_path IS NOT NULL ORDER BY local_date DESC LIMIT 1')
        .get(stationId, speciesKey));
      return r ? {date: String(r.local_date), audioPath: String(r.audio_path)} : null;
    },
    /** Days before `date` that still have clips. @param {string} stationId @param {string} date */
    clipDatesBefore(stationId, date) {
      return db
        .prepare('SELECT DISTINCT local_date AS d FROM clips WHERE station_id = ? AND local_date < ? ORDER BY local_date')
        .all(stationId, date)
        .map((r) => String(r.d));
    },
    /** @param {string} stationId @param {string} date */
    deleteClipsBefore(stationId, date) {
      db.prepare('DELETE FROM clips WHERE station_id = ? AND local_date < ?').run(stationId, date);
    },
    /** @param {{stationId: string, date: string, speciesKey: string, fileName: string, confidence: number | null, audioPath: string, spectrogramPath: string | null}} c */
    saveClip(c) {
      db.prepare(
        `INSERT INTO clips (station_id, local_date, species_key, file_name, confidence, audio_path, spectrogram_path)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (station_id, local_date, species_key) DO UPDATE SET
           file_name = excluded.file_name, confidence = excluded.confidence,
           audio_path = excluded.audio_path, spectrogram_path = excluded.spectrogram_path`
      ).run(c.stationId, c.date, c.speciesKey, c.fileName, c.confidence, c.audioPath, c.spectrogramPath);
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof openCollectorDb>>} CollectorDb */
