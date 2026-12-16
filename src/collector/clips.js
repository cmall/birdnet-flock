/**
 * Copy the best clip of the day for each species from a Pi to the web server.
 * The Pi purges old clips, and copying one short clip per species per day keeps
 * audio traffic through the tunnel tiny (and nothing else on the Pi public).
 * @module collector/clips
 */

import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fetchBytes} from './http.js';

const MAX_AUDIO_BYTES = 6 * 1024 * 1024;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

/** @param {string} file @param {Buffer} body */
async function writeAtomic(file, body) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, body);
  await fs.rename(tmp, file);
}

/**
 * @param {Object} deps
 * @param {import('./db.js').CollectorDb} deps.db
 * @param {import('./config.js').CollectorConfig} deps.cc
 * @param {typeof fetch} deps.fetchImpl
 * @param {import('../logger.js').Logger} [deps.logger]
 */
export function createClipCopier({db, cc, fetchImpl, logger}) {
  return {
    /**
     * Delete a station's clips from before `cutoff` (YYYY-MM-DD): the files, and
     * the records that point at them.
     * @param {import('./config.js').Station} station
     * @param {string} cutoff the oldest day to keep
     * @returns {Promise<string[]>} the days whose clips were removed, so their day files can be rewritten
     */
    async pruneBefore(station, cutoff) {
      const dates = new Set(db.clipDatesBefore(station.id, cutoff));
      const dir = path.join(cc.feedDir, 'clips', station.id);
      // Also sweep folders the database no longer knows about.
      for (const name of await fs.readdir(dir).catch(() => [])) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(name) && name < cutoff) dates.add(name);
      }
      for (const date of dates) {
        try {
          await fs.rm(path.join(dir, date), {recursive: true, force: true});
        } catch (err) {
          logger?.warn('could not delete old clips', {station: station.id, date, error: /** @type {any} */ (err)?.message});
        }
      }
      db.deleteClipsBefore(station.id, cutoff);
      return [...dates].sort();
    },

    /**
     * Ensure the best clip for every species heard at `station` on `date`.
     * Failures are logged and skipped — a missing clip never fails a run.
     * @param {import('./config.js').Station} station
     * @param {ReturnType<import('./adapters/birdnet-pi.js').createBirdNetPiAdapter>} adapter
     * @param {Record<string, string>} headers
     * @param {string} date
     * @returns {Promise<number>} clips copied
     */
    async copyDay(station, adapter, headers, date) {
      /** @type {Map<string, import('./visits.js').StoredDetection>} */
      const best = new Map();
      for (const d of db.detectionsForDay(station.id, date, station.minConfidence)) {
        if (!d.fileName || station.blockSpecies.includes(d.sciName)) continue;
        const cur = best.get(d.speciesKey);
        if (!cur || (d.confidence ?? 0) > (cur.confidence ?? 0)) best.set(d.speciesKey, d);
      }
      let copied = 0;
      for (const [speciesKey, d] of best) {
        const have = db.getClip(station.id, date, speciesKey);
        if (have && (have.fileName === d.fileName || (have.confidence ?? 0) >= (d.confidence ?? 0))) continue;
        const urls = adapter.clipUrls({date, fileName: /** @type {string} */ (d.fileName)});
        if (!urls) continue;
        try {
          const audio = await fetchBytes(fetchImpl, urls.audioUrl, {headers, timeoutMs: cc.timeoutMs, maxBytes: MAX_AUDIO_BYTES});
          // A missing file comes back as the BirdNET-Pi homepage (200, HTML).
          if (audio.status !== 200 || !/^audio\//.test(audio.contentType)) {
            throw new Error(`clip not available (status ${audio.status}, ${audio.contentType || 'no type'})`);
          }
          const ext = (/\.([a-z0-9]{2,4})$/i.exec(/** @type {string} */ (d.fileName))?.[1] ?? 'mp3').toLowerCase();
          const rel = path.posix.join('clips', station.id, date);
          const audioPath = path.posix.join(rel, `${speciesKey}.${ext}`);
          await writeAtomic(path.join(cc.feedDir, audioPath), audio.body);

          let spectrogramPath = null;
          try {
            const img = await fetchBytes(fetchImpl, urls.spectrogramUrl, {headers, timeoutMs: cc.timeoutMs, maxBytes: MAX_IMAGE_BYTES});
            if (img.status === 200 && /^image\/png/.test(img.contentType)) {
              spectrogramPath = path.posix.join(rel, `${speciesKey}.png`);
              await writeAtomic(path.join(cc.feedDir, spectrogramPath), img.body);
            }
          } catch {
            // the spectrogram is a nice-to-have
          }
          db.saveClip({
            stationId: station.id,
            date,
            speciesKey,
            fileName: /** @type {string} */ (d.fileName),
            confidence: d.confidence,
            audioPath,
            spectrogramPath,
          });
          copied++;
        } catch (err) {
          logger?.warn('clip copy failed', {station: station.id, date, speciesKey, error: /** @type {any} */ (err)?.message});
        }
      }
      return copied;
    },
  };
}
