/**
 * Mock detection source for local development and tests. Deterministic-ish sample
 * of species a Pacific-Northwest yard might hear, spread across the last 24h.
 * @module detections/mock
 */

/** @typedef {import('../types.js').BirdDetection} BirdDetection */

const SAMPLE = [
  {commonName: 'Black-capped Chickadee', scientificName: 'Poecile atricapillus', base: 18},
  {commonName: "Steller's Jay", scientificName: 'Cyanocitta stelleri', base: 9},
  {commonName: "Anna's Hummingbird", scientificName: 'Calypte anna', base: 12},
  {commonName: 'Spotted Towhee', scientificName: 'Pipilo maculatus', base: 7},
  {commonName: 'Northern Flicker', scientificName: 'Colaptes auratus', base: 5},
  {commonName: 'American Robin', scientificName: 'Turdus migratorius', base: 14},
  {commonName: 'Dark-eyed Junco', scientificName: 'Junco hyemalis', base: 11},
  {commonName: 'Bald Eagle', scientificName: 'Haliaeetus leucocephalus', base: 2},
];

/**
 * @param {{now?: Date, seed?: number}} [opts]
 * @returns {BirdDetection[]}
 */
export function mockDetections(opts = {}) {
  const now = opts.now ?? new Date();
  /** @type {BirdDetection[]} */
  const out = [];
  let n = opts.seed ?? 1;
  const rand = () => {
    n = (n * 1103515245 + 12345) & 0x7fffffff;
    return n / 0x7fffffff;
  };
  for (const s of SAMPLE) {
    const count = Math.max(1, Math.round(s.base * (0.6 + rand() * 0.8)));
    for (let i = 0; i < count; i++) {
      const minutesAgo = Math.floor(rand() * 24 * 60);
      out.push({
        id: `${s.commonName}-${i}`,
        commonName: s.commonName,
        scientificName: s.scientificName,
        detectedAt: new Date(now.getTime() - minutesAgo * 60000).toISOString(),
        confidence: +(0.65 + rand() * 0.34).toFixed(2),
        source: 'mock',
      });
    }
  }
  return out;
}

/** Source object matching the DetectionSource interface. */
export function createMockSource() {
  return {
    name: 'mock',
    /** @param {{hours?: number, now?: Date}} [opts] */
    async getDetections(opts = {}) {
      return mockDetections({now: opts.now});
    },
  };
}
