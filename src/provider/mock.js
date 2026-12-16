/**
 * Mock image provider. Produces a deterministic, recognizable-enough placeholder
 * "bird" blob on a solid removable background so the full processing pipeline
 * (background removal, trim, canvas, thumbnail) can be exercised with zero cost.
 * @module provider/mock
 */

import {hashToInt} from '../util/hash.js';

/** @typedef {import('../types.js').BirdImageProvider} BirdImageProvider */
/** @typedef {import('../types.js').BirdImageGenerationRequest} BirdImageGenerationRequest */

/** Pick a stable hue for a species so the same bird always looks the same. */
function speciesColor(name) {
  const hue = hashToInt(name) % 360;
  return {body: `hsl(${hue} 45% 52%)`, wing: `hsl(${hue} 45% 40%)`, belly: `hsl(${hue} 30% 78%)`};
}

/**
 * @param {{logger?: import('../logger.js').Logger}} [deps]
 * @returns {BirdImageProvider}
 */
export function createMockProvider(deps = {}) {
  const log = deps.logger;
  return {
    name: 'mock',
    async generateBirdImage(request) {
      const c = speciesColor(request.commonName);
      // A plain side-profile bird silhouette on the same magenta key the real
      // provider is asked for, with the feet joined so the leg gap is enclosed.
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">
        <rect width="1024" height="1024" fill="#ff00ff"/>
        <g transform="translate(512,540)">
          <ellipse cx="0" cy="0" rx="230" ry="150" fill="${c.body}"/>
          <ellipse cx="-40" cy="40" rx="150" ry="90" fill="${c.belly}"/>
          <path d="M60,-30 q170,-40 250,120 q-160,-30 -250,-120 Z" fill="${c.wing}"/>
          <circle cx="-210" cy="-70" r="90" fill="${c.body}"/>
          <polygon points="-300,-70 -230,-95 -230,-45" fill="#e8a33d"/>
          <circle cx="-235" cy="-85" r="12" fill="#1c1c1c"/>
          <path d="M200,60 q120,20 190,120 q-120,-10 -190,-60 Z" fill="${c.wing}"/>
          <line x1="-60" y1="150" x2="-60" y2="230" stroke="#7a5b33" stroke-width="14"/>
          <line x1="40" y1="150" x2="40" y2="230" stroke="#7a5b33" stroke-width="14"/>
          <line x1="-80" y1="230" x2="60" y2="230" stroke="#7a5b33" stroke-width="12"/>
        </g>
      </svg>`;
      const {default: sharp} = await import('sharp');
      const imageBuffer = await sharp(Buffer.from(svg)).png().toBuffer();
      log?.debug('mock provider generated image', {
        requestId: request.requestId,
        bytes: imageBuffer.length,
      });
      return {provider: 'mock', model: 'mock', imageBuffer, revisedPrompt: request.prompt};
    },
  };
}
