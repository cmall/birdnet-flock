/**
 * Turn raw detections into visits. BirdNET logs a row every few seconds while a
 * bird sings, so raw rows read as noise; detections of one species that fall
 * within `gapMinutes` of each other are one visit.
 * @module collector/visits
 */

/**
 * @typedef {Object} StoredDetection
 * @property {string} detectedAt   ISO instant
 * @property {string} localTime    HH:MM:SS at the station
 * @property {string} commonName
 * @property {string} sciName
 * @property {string} speciesKey
 * @property {number | null} confidence
 * @property {string | null} [fileName]
 */

/**
 * @typedef {Object} Visit
 * @property {string} startAt
 * @property {string} endAt
 * @property {string} startLocal  HH:MM at the station
 * @property {string} endLocal
 * @property {number} detections
 */

/**
 * Group one species' detections into visits.
 * @param {StoredDetection[]} detections any order
 * @param {{gapMinutes?: number}} [opts]
 * @returns {Visit[]} oldest first
 */
export function groupVisits(detections, opts = {}) {
  const gapMs = (opts.gapMinutes ?? 10) * 60_000;
  const sorted = [...detections].sort((a, b) => a.detectedAt.localeCompare(b.detectedAt));
  /** @type {Visit[]} */
  const visits = [];
  let lastMs = -Infinity;
  for (const d of sorted) {
    const ms = Date.parse(d.detectedAt);
    const current = visits[visits.length - 1];
    if (!current || ms - lastMs > gapMs) {
      visits.push({
        startAt: d.detectedAt,
        endAt: d.detectedAt,
        startLocal: d.localTime.slice(0, 5),
        endLocal: d.localTime.slice(0, 5),
        detections: 1,
      });
    } else {
      current.endAt = d.detectedAt;
      current.endLocal = d.localTime.slice(0, 5);
      current.detections++;
    }
    lastMs = ms;
  }
  return visits;
}

/**
 * Roll a day's detections (one station) up into one entry per species,
 * newest visitor first.
 * @param {StoredDetection[]} detections
 * @param {{gapMinutes?: number}} [opts]
 */
export function summarizeDay(detections, opts = {}) {
  /** @type {Map<string, StoredDetection[]>} */
  const bySpecies = new Map();
  for (const d of detections) {
    const list = bySpecies.get(d.speciesKey);
    if (list) list.push(d);
    else bySpecies.set(d.speciesKey, [d]);
  }
  const birds = [];
  for (const [speciesKey, list] of bySpecies) {
    const visits = groupVisits(list, opts);
    const first = visits[0];
    const last = visits[visits.length - 1];
    if (!first || !last) continue;
    let best = list[0];
    for (const d of list) {
      if (best && (d.confidence ?? 0) > (best.confidence ?? 0)) best = d;
    }
    birds.push({
      speciesKey,
      commonName: list[0]?.commonName ?? speciesKey,
      scientificName: list[0]?.sciName ?? '',
      visitCount: visits.length,
      detectionCount: list.length,
      firstHeardAt: first.startAt,
      lastHeardAt: last.endAt,
      firstHeardLocal: first.startLocal,
      lastHeardLocal: last.endLocal,
      highestConfidence: best?.confidence ?? null,
      visits,
    });
  }
  birds.sort((a, b) => b.lastHeardAt.localeCompare(a.lastHeardAt));
  return birds;
}
