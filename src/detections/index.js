/**
 * Detection-source factory + the RecentBird facade. The rest of the system
 * depends only on this interface, so the detector can be swapped freely.
 * @module detections
 */

import {createMockSource} from './mock.js';
import {createBirdNetPiSource} from './birdnetpi-http.js';
import {createBirdNetPiScrapeSource} from './birdnetpi-scrape.js';
import {aggregateRecentBirds} from './aggregate.js';

/**
 * @typedef {Object} DetectionSource
 * @property {string} name
 * @property {(opts?: {hours?: number, now?: Date}) => Promise<import('../types.js').BirdDetection[]>} getDetections
 */

/**
 * @param {import('../config.js').BirdConfig} config
 * @param {import('../logger.js').Logger} [logger]
 * @returns {DetectionSource}
 */
export function createDetectionSource(config, logger) {
  if (config.detector === 'birdnetpi-http') {
    return createBirdNetPiSource({
      baseUrl: config.detectorBaseUrl,
      authHeader: config.detectorAuthHeader,
      logger,
    });
  }
  if (config.detector === 'birdnetpi-scrape') {
    return createBirdNetPiScrapeSource({baseUrl: config.detectorBaseUrl, logger});
  }
  return createMockSource();
}

/**
 * Fetch + aggregate into RecentBird[] over the lookback window.
 * @param {DetectionSource} source
 * @param {import('../config.js').BirdConfig} config
 * @returns {Promise<import('../types.js').RecentBird[]>}
 */
export async function getRecentBirds(source, config) {
  const detections = await source.getDetections({hours: config.lookbackHours});
  return aggregateRecentBirds(detections, {
    lookbackHours: config.lookbackHours,
    minConfidence: config.detectorMinConfidence,
    maxSpecies: config.maxSceneSpecies,
  });
}
