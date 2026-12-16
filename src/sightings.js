/**
 * A running log of when each species was first and last heard, kept across
 * syncs (each sync only sees the last 24 hours). Feeds the "all birds" API.
 * Worker-private: `<dataDir>/sightings.json`.
 * @module sightings
 */

import path from 'node:path';
import {readJson, writeJson} from './util/json-file.js';

/**
 * @typedef {{speciesKey: string, commonName: string, scientificName?: string, firstSeenAt: string, lastSeenAt: string, highestConfidence?: number}} Sighting
 */

/** @param {string} dataDir */
export function createSightings(dataDir) {
  const file = path.join(dataDir, 'sightings.json');

  /** @returns {Promise<Record<string, Sighting>>} */
  const load = () => readJson(file, {});

  return {
    load,
    /**
     * Merge a sync's recent birds into the log.
     * @param {Array<import('./types.js').RecentBird>} recent
     */
    async record(recent) {
      const all = await load();
      for (const b of recent) {
        const prev = all[b.speciesKey];
        const first = prev && prev.firstSeenAt < b.firstDetectedAt ? prev.firstSeenAt : b.firstDetectedAt;
        const last = prev && prev.lastSeenAt > b.lastDetectedAt ? prev.lastSeenAt : b.lastDetectedAt;
        all[b.speciesKey] = {
          speciesKey: b.speciesKey,
          commonName: b.commonName,
          scientificName: b.scientificName ?? prev?.scientificName,
          firstSeenAt: first,
          lastSeenAt: last,
          highestConfidence: Math.max(prev?.highestConfidence ?? 0, b.highestConfidence ?? 0) || undefined,
        };
      }
      await writeJson(file, all);
      return all;
    },
  };
}
