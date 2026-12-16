/**
 * Versioned prompt builder. The species name is treated as *data*, not as free
 * instruction text: it is sanitized and length-limited before being interpolated,
 * so a crafted "common name" cannot inject prompt directives (spec §21).
 *
 * The blocks below are the built-in starting points. Live prompts are kept in
 * the prompt library (src/prompts/library.js) and edited on the admin site;
 * these seed it on first run and act as the fallback.
 * @module provider/prompt
 */

import {sanitizeName} from '../species/normalize.js';

/** @typedef {import('../types.js').BirdImageGenerationRequest} BirdImageGenerationRequest */

/** Current prompt version. Bump when the shared prompt scaffold changes. */
export const PROMPT_VERSION = 3;

/**
 * Per-style visual-direction blocks. Keyed by styleKey (allowlisted in config).
 * @type {Record<string, string>}
 */
const STYLE_BLOCKS = {
  // Newer image models read "flat vector" as licence for polished, semi-realistic
  // rendering, so this block spells out the cartoon look and bans the realism
  // cues they add by default (feather texture, soft gradients, painterly light).
  'flat-geometric': [
    'VISUAL STYLE:',
    'Cute, simplified cartoon bird in a modern flat geometric vector style, like a sticker or an icon set.',
    'Built from a few bold, chunky shapes: a rounded body, a round head, a simple wedge or leaf-shaped wing, and a simple tail.',
    'Flat solid colour fills only. At most one slightly darker flat tone per area for depth. No gradients, no airbrushing, no soft shading.',
    'No feather texture, no individual feathers drawn, no fine detail, no realistic lighting, no highlights or glossy reflections.',
    'Not realistic, not painterly, not 3D, not a field-guide illustration.',
    'A limited palette of about four to six flat colours.',
    'A simple dot eye with a small white highlight; simple geometric bill and stick legs.',
    'Playful, friendly and characterful; slightly exaggerated, compact proportions.',
    'Suitable for use as a fun animated website background.',
  ].join('\n'),
  'paper-cut': [
    'VISUAL STYLE:',
    'Layered paper-cut wildlife illustration.',
    'Soft cut-paper texture.',
    'Simple, clean shapes.',
    'Restrained detail.',
    'Natural but slightly stylized colour.',
    'Consistent with a refined editorial nature illustration.',
    'Suitable for use as a subtle animated website background.',
  ].join('\n'),
  // Future styles (documented in README): 'line-art', 'watercolour-field-guide',
  // 'pixel-art', 'vintage-natural-history'.
};

const POSE_BLOCK = [
  'POSE:',
  'Calm side-profile pose.',
  'Facing right.',
  'Entire body visible.',
  'Feet visible.',
  'Natural neutral posture.',
  'No spread wings.',
  'No dramatic action.',
  'No overlapping body parts that obscure the silhouette.',
].join('\n');

const COMPOSITION_BLOCK = [
  'COMPOSITION:',
  'One bird only.',
  'Centered.',
  'Generous clear margin on every side.',
  'No branch.',
  'No feeder.',
  'No foliage.',
  'No text.',
  'No label.',
  'No border.',
  'No duplicate bird.',
  'No other animal.',
  'No scenery.',
  'No cast shadow.',
  'No ground shadow and no ground line beneath the feet.',
].join('\n');

const BACKGROUND_BLOCK = [
  'BACKGROUND:',
  // Keyed out in assets/background-removal.js — keep the two in step.
  'Solid, flat, pure magenta (#FF00FF) background filling the entire canvas edge to edge.',
  'No gradient, vignette, texture, glow or shadow on the background.',
  'Never use magenta anywhere on the bird; keep any pink plumage clearly distinct from the background.',
  'Where the background shows between the legs or under the tail, it must be the same flat magenta.',
].join('\n');

const OUTPUT_BLOCK = [
  'OUTPUT:',
  'Clean silhouette.',
  'Well-defined edges.',
  'No cropped feathers, feet, tail, or beak.',
  'No malformed anatomy.',
  'No extra legs, toes, wings, heads, or tails.',
].join('\n');

/**
 * The placeholders a prompt template may use. Values are sanitized species
 * names — never free text — so a crafted name can't add prompt lines.
 *   {{species}}         "Herring Gull (Larus argentatus)", or just the common name
 *   {{commonName}}      "Herring Gull"
 *   {{scientificName}}  "Larus argentatus" (empty when unknown)
 */
export const TEMPLATE_PLACEHOLDERS = ['species', 'commonName', 'scientificName'];

/**
 * The editable part of a style's prompt, as first seeded into the prompt
 * library. The admin site edits copies of this; the background block is NOT
 * part of it (see FIXED_BACKGROUND_BLOCK).
 * @param {string} styleKey
 */
export function defaultTemplate(styleKey) {
  const styleBlock = STYLE_BLOCKS[styleKey] ?? STYLE_BLOCKS['paper-cut'];
  return [
    'Create one full-body illustration of a {{species}}.',
    'The bird must be recognizable as this species from its key colours, markings and bill shape, simplified into the cartoon style below rather than drawn realistically.',
    '',
    styleBlock,
    '',
    POSE_BLOCK,
    '',
    COMPOSITION_BLOCK,
    '',
    OUTPUT_BLOCK,
  ].join('\n');
}

/** Styles that ship with a built-in template. */
export const BUILT_IN_STYLES = Object.keys(STYLE_BLOCKS);

/**
 * Always appended, never editable: background-removal.js keys out exactly this
 * magenta, so a template that dropped or changed it would break every cut-out.
 */
export const FIXED_BACKGROUND_BLOCK = BACKGROUND_BLOCK;

const MAX_NOTES_LENGTH = 1000;

/**
 * Render a prompt from a template.
 * @param {string} template
 * @param {{commonName: string, scientificName?: string}} species
 * @param {string} [notes]  per-species extra instructions (admin-written)
 */
export function renderPrompt(template, species, notes) {
  const commonName = sanitizeName(species.commonName) || 'small bird';
  const scientificName = species.scientificName ? sanitizeName(species.scientificName) : '';
  /** @type {Record<string, string>} */
  const values = {
    species: scientificName ? `${commonName} (${scientificName})` : commonName,
    commonName,
    scientificName,
  };
  const body = String(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, name) =>
    Object.prototype.hasOwnProperty.call(values, name) ? values[name] : m
  );
  const parts = [body.trim()];
  const extra = String(notes ?? '').trim().slice(0, MAX_NOTES_LENGTH);
  if (extra) parts.push(`SPECIES NOTES (${commonName}):\n${extra}`);
  parts.push(FIXED_BACKGROUND_BLOCK);
  return parts.join('\n\n');
}

/**
 * Build the generation prompt for a species + style from the built-in
 * template. The worker normally renders from the prompt library instead
 * (src/prompts/library.js); this is the fallback when no library is wired in.
 * @param {{commonName: string, scientificName?: string, styleKey: string, template?: string, notes?: string, promptVersion?: number}} input
 * @returns {{prompt: string, promptVersion: number}}
 */
export function buildBirdPrompt(input) {
  const template = input.template ?? defaultTemplate(input.styleKey);
  return {
    prompt: renderPrompt(template, input, input.notes),
    promptVersion: input.promptVersion ?? PROMPT_VERSION,
  };
}
