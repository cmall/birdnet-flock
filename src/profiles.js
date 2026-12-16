/**
 * Animation profiles. Rather than bespoke code per species, every bird maps to
 * one of a small set of reusable profiles. Each profile carries habitat + motion
 * defaults used by both the scene layout (server) and the renderer (browser).
 *
 * This is intentionally a simple, easy-to-edit mapping table. Unknown species
 * fall back to "generic-bird".
 * @module profiles
 */

/** @typedef {import('./types.js').BirdAnimationProfile} BirdAnimationProfile */
/** @typedef {import('./types.js').AnimationProfileConfig} AnimationProfileConfig */

/** @type {Record<BirdAnimationProfile, AnimationProfileConfig>} */
export const ANIMATION_PROFILES = {
  'small-perching-bird': {
    habitats: ['low-branch', 'high-branch', 'feeder'],
    minScale: 0.55,
    maxScale: 0.8,
    movementStyle: 'bob',
    movementFrequency: 0.5,
    enterExitBehavior: 'hop-in',
    preferredDurationSeconds: [18, 34],
  },
  'medium-perching-bird': {
    habitats: ['low-branch', 'high-branch', 'fence', 'feeder'],
    minScale: 0.75,
    maxScale: 1.0,
    movementStyle: 'perch',
    movementFrequency: 0.35,
    enterExitBehavior: 'fade',
    preferredDurationSeconds: [22, 40],
  },
  'large-perching-bird': {
    habitats: ['high-branch', 'fence'],
    minScale: 1.0,
    maxScale: 1.3,
    movementStyle: 'perch',
    movementFrequency: 0.25,
    enterExitBehavior: 'fade',
    preferredDurationSeconds: [26, 46],
  },
  'ground-hopper': {
    habitats: ['ground'],
    minScale: 0.7,
    maxScale: 0.95,
    movementStyle: 'hop',
    movementFrequency: 0.6,
    enterExitBehavior: 'hop-in',
    preferredDurationSeconds: [16, 30],
  },
  woodpecker: {
    habitats: ['tree-trunk'],
    minScale: 0.8,
    maxScale: 1.05,
    movementStyle: 'cling',
    movementFrequency: 0.45,
    enterExitBehavior: 'fade',
    preferredDurationSeconds: [20, 38],
  },
  hummingbird: {
    habitats: ['sky', 'feeder', 'low-branch'],
    minScale: 0.35,
    maxScale: 0.55,
    movementStyle: 'hover',
    movementFrequency: 0.9,
    enterExitBehavior: 'fly-in',
    preferredDurationSeconds: [10, 20],
  },
  'crow-or-jay': {
    habitats: ['high-branch', 'fence', 'ground'],
    minScale: 1.0,
    maxScale: 1.25,
    movementStyle: 'bob',
    movementFrequency: 0.3,
    enterExitBehavior: 'fly-in',
    preferredDurationSeconds: [24, 42],
  },
  raptor: {
    habitats: ['high-branch', 'sky'],
    minScale: 1.15,
    maxScale: 1.5,
    movementStyle: 'glide',
    movementFrequency: 0.15,
    enterExitBehavior: 'fly-in',
    preferredDurationSeconds: [30, 52],
  },
  waterfowl: {
    habitats: ['water', 'ground'],
    minScale: 1.0,
    maxScale: 1.35,
    movementStyle: 'perch',
    movementFrequency: 0.2,
    enterExitBehavior: 'fade',
    preferredDurationSeconds: [26, 46],
  },
  'generic-bird': {
    habitats: ['low-branch', 'high-branch', 'ground'],
    minScale: 0.7,
    maxScale: 1.0,
    movementStyle: 'bob',
    movementFrequency: 0.4,
    enterExitBehavior: 'fade',
    preferredDurationSeconds: [20, 36],
  },
};

/**
 * Keyword rules matched against the lowercased common name, in order. First hit
 * wins. Keep this list human-editable; it is the single place to teach the system
 * which species animate like what.
 * @type {Array<{match: RegExp, profile: BirdAnimationProfile}>}
 */
const NAME_RULES = [
  {match: /hummingbird/, profile: 'hummingbird'},
  {match: /woodpecker|sapsucker|flicker/, profile: 'woodpecker'},
  {match: /\b(crow|raven|jay|magpie|nutcracker)\b/, profile: 'crow-or-jay'},
  {match: /hawk|eagle|falcon|osprey|harrier|kite|owl|vulture|kestrel|merlin/, profile: 'raptor'},
  {match: /duck|goose|geese|swan|mallard|teal|merganser|grebe|heron|egret|loon|coot/, profile: 'waterfowl'},
  {match: /junco|towhee|sparrow|thrush|robin|starling|blackbird|dove|quail|pheasant|grouse|pipit/, profile: 'ground-hopper'},
  {match: /chickadee|kinglet|warbler|wren|bushtit|finch|siskin|creeper|nuthatch|vireo|goldfinch|titmouse/, profile: 'small-perching-bird'},
  {match: /grosbeak|tanager|waxwing|oriole|meadowlark|cardinal|thrasher|mockingbird|shrike|flycatcher|swallow|bluebird/, profile: 'medium-perching-bird'},
  {match: /pigeon|band-tailed|hawk|grackle/, profile: 'large-perching-bird'},
];

/**
 * Choose the animation profile for a species. Deterministic and side-effect free.
 * @param {{commonName: string, scientificName?: string}} species
 * @returns {BirdAnimationProfile}
 */
export function chooseAnimationProfile(species) {
  const name = (species.commonName || '').toLowerCase();
  for (const rule of NAME_RULES) {
    if (rule.match.test(name)) return rule.profile;
  }
  return 'generic-bird';
}

/**
 * Resolve a profile config, always returning a valid config even for a bad key
 * (fallbacks for incomplete metadata, spec §"sensible fallbacks").
 * @param {BirdAnimationProfile | string | undefined} profile
 * @returns {AnimationProfileConfig}
 */
export function getProfileConfig(profile) {
  return (
    ANIMATION_PROFILES[/** @type {BirdAnimationProfile} */ (profile ?? '')] ??
    ANIMATION_PROFILES['generic-bird']
  );
}
