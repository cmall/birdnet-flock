/**
 * Aggregate raw detections into per-species RecentBird rows over a lookback
 * window. Pure and deterministic given its inputs.
 * @module detections/aggregate
 */

import {normalizeSpecies} from '../species/normalize.js';

/** @typedef {import('../types.js').BirdDetection} BirdDetection */
/** @typedef {import('../types.js').RecentBird} RecentBird */

/**
 * @param {BirdDetection[]} detections
 * @param {Object} [opts]
 * @param {number} [opts.lookbackHours=24]
 * @param {number} [opts.minConfidence=0]     drop detections below this confidence
 * @param {number} [opts.maxSpecies]          keep only the top N species
 * @param {Date}   [opts.now]                 window end (defaults to current time)
 * @returns {RecentBird[]} sorted by detectionCount desc, then recency desc
 */
export function aggregateRecentBirds(detections, opts = {}) {
  const lookbackHours = opts.lookbackHours ?? 24;
  const minConfidence = opts.minConfidence ?? 0;
  const now = opts.now ?? new Date();
  const windowStart = now.getTime() - lookbackHours * 3600 * 1000;

  /** @type {Map<string, RecentBird>} */
  const byKey = new Map();

  for (const d of detections) {
    if (!d || !d.commonName) continue;
    const ts = Date.parse(d.detectedAt);
    if (Number.isNaN(ts)) continue;
    if (ts < windowStart || ts > now.getTime()) continue;
    const conf = typeof d.confidence === 'number' ? d.confidence : undefined;
    if (conf !== undefined && conf < minConfidence) continue;

    const {speciesKey, commonName, scientificName} = normalizeSpecies(d);
    const iso = new Date(ts).toISOString();
    const existing = byKey.get(speciesKey);

    if (!existing) {
      byKey.set(speciesKey, {
        speciesKey,
        commonName,
        scientificName,
        detectionCount: 1,
        firstDetectedAt: iso,
        lastDetectedAt: iso,
        highestConfidence: conf,
      });
    } else {
      existing.detectionCount += 1;
      if (iso < existing.firstDetectedAt) existing.firstDetectedAt = iso;
      if (iso > existing.lastDetectedAt) existing.lastDetectedAt = iso;
      if (conf !== undefined) {
        existing.highestConfidence =
          existing.highestConfidence === undefined
            ? conf
            : Math.max(existing.highestConfidence, conf);
      }
      // Prefer a scientific name if we didn't have one yet.
      if (!existing.scientificName && scientificName) {
        existing.scientificName = scientificName;
      }
    }
  }

  const rows = [...byKey.values()].sort((a, b) => {
    if (b.detectionCount !== a.detectionCount) return b.detectionCount - a.detectionCount;
    return Date.parse(b.lastDetectedAt) - Date.parse(a.lastDetectedAt);
  });

  return opts.maxSpecies ? rows.slice(0, opts.maxSpecies) : rows;
}
