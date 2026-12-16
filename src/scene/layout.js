/**
 * Deterministic scene layout. Given the day's birds it produces a stable set of
 * placed scene items — the same inputs yield the same layout for the whole day,
 * so the background doesn't reshuffle on every page load.
 *
 * Coordinates are viewport percentages (responsive). Birds are only placed in
 * zones appropriate to their animation profile, and obvious overlap is avoided.
 * @module scene/layout
 */

import {getProfileConfig} from '../profiles.js';

/** @typedef {import('../types.js').BirdAnimationProfile} BirdAnimationProfile */
/** @typedef {import('../types.js').BirdSceneItem} BirdSceneItem */

/**
 * Habitat zone geometry as percentage rectangles: birds are placed within
 * [xMin,xMax] x [yMin,yMax]. `layer` is a base stacking order (higher = nearer).
 * @type {Record<string, {xMin:number,xMax:number,yMin:number,yMax:number,layer:number}>}
 */
const ZONES = {
  sky: {xMin: 8, xMax: 92, yMin: 4, yMax: 22, layer: 1},
  'high-branch': {xMin: 10, xMax: 90, yMin: 14, yMax: 34, layer: 2},
  'tree-trunk': {xMin: 6, xMax: 20, yMin: 26, yMax: 58, layer: 3},
  'low-branch': {xMin: 12, xMax: 88, yMin: 40, yMax: 60, layer: 4},
  feeder: {xMin: 24, xMax: 46, yMin: 46, yMax: 62, layer: 5},
  fence: {xMin: 6, xMax: 94, yMin: 62, yMax: 74, layer: 5},
  ground: {xMin: 6, xMax: 94, yMin: 76, yMax: 90, layer: 6},
  water: {xMin: 10, xMax: 90, yMin: 80, yMax: 92, layer: 6},
};

/** Deterministic string hash → 32-bit int (FNV-1a). @param {string} str */
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 seeded PRNG. @param {number} seed */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Build the deterministic seed from the day + style + species set.
 * @param {{date?: string, styleVersion: number, speciesKeys: string[]}} input
 */
export function buildSeed(input) {
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const keys = [...input.speciesKeys].sort().join(',');
  return `${date}|v${input.styleVersion}|${keys}`;
}

/** @param {{a:number,b:number}} box1 @param {{a:number,b:number}} box2 */
function overlaps1d(box1, box2, gap) {
  return box1.a < box2.b + gap && box2.a < box1.b + gap;
}

/**
 * @typedef {Object} SceneBirdInput
 * @property {string} speciesKey
 * @property {string} commonName
 * @property {BirdAnimationProfile} animationProfile
 * @property {string} [assetUrl]
 * @property {number} [relativeScale]
 * @property {"left"|"right"} [defaultFacing]
 */

/**
 * Produce a deterministic scene layout.
 * @param {SceneBirdInput[]} birds  candidate birds (already ordered by priority)
 * @param {Object} opts
 * @param {string} opts.seed
 * @param {number} [opts.maxVisible=6]
 * @returns {BirdSceneItem[]}
 */
export function layoutScene(birds, opts) {
  const rng = mulberry32(hashString(opts.seed));
  const maxVisible = opts.maxVisible ?? 6;
  const candidates = birds.slice(0, maxVisible);

  /** @type {BirdSceneItem[]} */
  const items = [];
  /** placed horizontal spans per zone, to reduce overlap */
  /** @type {Record<string, Array<{a:number,b:number}>>} */
  const occupied = {};

  candidates.forEach((bird, index) => {
    const cfg = getProfileConfig(bird.animationProfile);
    const habitats = cfg.habitats.length ? cfg.habitats : ['low-branch'];
    const zoneName = habitats[Math.floor(rng() * habitats.length)] ?? 'low-branch';
    const zone = ZONES[zoneName] ?? ZONES['low-branch'];

    const baseScale = cfg.minScale + rng() * (cfg.maxScale - cfg.minScale);
    const scale = +(baseScale * (bird.relativeScale ?? 1)).toFixed(3);
    // approximate horizontal footprint as a percentage for overlap avoidance
    const halfWidth = 4 * scale;

    // try a few x positions to avoid stacking birds on top of each other
    let xPercent = zone.xMin + rng() * (zone.xMax - zone.xMin);
    const spans = (occupied[zoneName] ??= []);
    for (let attempt = 0; attempt < 6; attempt++) {
      const span = {a: xPercent - halfWidth, b: xPercent + halfWidth};
      if (!spans.some((s) => overlaps1d(s, span, 2))) break;
      xPercent = zone.xMin + rng() * (zone.xMax - zone.xMin);
    }
    spans.push({a: xPercent - halfWidth, b: xPercent + halfWidth});

    const yPercent = zone.yMin + rng() * (zone.yMax - zone.yMin);
    const [durMin, durMax] = cfg.preferredDurationSeconds;
    const durationSeconds = +(durMin + rng() * (durMax - durMin)).toFixed(1);

    // Stagger entrances so birds don't all pop in at once; later birds start
    // "off-screen" and enter via their profile's behavior.
    const delaySeconds = +(index * (1.2 + rng() * 1.8)).toFixed(1);

    items.push({
      id: `${bird.speciesKey}-${index}`,
      speciesKey: bird.speciesKey,
      commonName: bird.commonName,
      assetUrl: bird.assetUrl,
      fallbackProfile: bird.animationProfile,
      xPercent: +xPercent.toFixed(2),
      yPercent: +yPercent.toFixed(2),
      scale,
      facing: bird.defaultFacing ?? (rng() < 0.5 ? 'left' : 'right'),
      layer: zone.layer,
      delaySeconds,
      durationSeconds,
      movementStyle: cfg.movementStyle,
      opacity: +(0.82 + rng() * 0.16).toFixed(2),
      zone: zoneName,
    });
  });

  return items;
}
