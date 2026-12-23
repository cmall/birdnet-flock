/**
 * Species heard at every house on a family site, read from its public feeds.
 *
 * The generator listens to one station (BIRD_DETECTOR_URL), whose birds make up its
 * recent scene. A family site has more houses than that, and a bird only another
 * house has heard still needs a drawing. This only supplies the species list; it
 * never adds to the scene or to what the station itself has heard.
 * @module detections/family-feeds
 */

import {normalizeSpeciesKey} from '../species/normalize.js';

/**
 * @param {string} baseUrl  the site's feeds, e.g. https://flock.example.org/bird-feeds
 * @param {Object} [opts]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {number} [opts.timeoutMs]
 * @param {import('../logger.js').Logger} [opts.logger]
 * @returns {Promise<Array<{speciesKey: string, commonName: string, scientificName: string}>>}
 */
export async function familySpecies(baseUrl, opts = {}) {
  const {fetchImpl = fetch, timeoutMs = 15000, logger} = opts;
  const base = baseUrl.replace(/\/+$/, '');
  /** @param {string} path */
  const get = async (path) => {
    const res = await fetchImpl(`${base}/${path}`, {signal: AbortSignal.timeout(timeoutMs)});
    if (!res.ok) throw new Error(`${path} responded ${res.status}`);
    return res.json();
  };

  const {stations = []} = await get('stations.json');
  /** @type {Map<string, {speciesKey: string, commonName: string, scientificName: string}>} */
  const found = new Map();
  for (const station of stations) {
    try {
      const {birds = []} = await get(`${encodeURIComponent(station.id)}/birds.json`);
      for (const b of birds) {
        if (!b.commonName || !b.scientificName) continue;
        const speciesKey = normalizeSpeciesKey(b.commonName);
        if (!found.has(speciesKey)) found.set(speciesKey, {speciesKey, commonName: b.commonName, scientificName: b.scientificName});
      }
    } catch (err) {
      logger?.warn('could not read a house\'s birds', {station: station.id, error: /** @type {any} */ (err)?.message});
    }
  }
  return [...found.values()];
}
