/**
 * Find where a bird's feet touch the ground, so the websites can stand every
 * bird on a common ground line.
 *
 * The lowest opaque pixel is the wrong answer surprisingly often: a perched
 * flycatcher's or hummingbird's tail hangs well below its toes, and older
 * images carry a soft painted shadow under the feet. Measured on the 84 live
 * flat-geometric birds, "lowest pixel" put the line up to 32 px (of 512) below
 * the feet.
 *
 * What works instead:
 *  - ignore semi-transparent pixels (alpha < 128) — shadows and soft edges;
 *  - feet sit under the body, so only look at columns near the bird's
 *    horizontal centre of mass (± 22% of its width) — that skips tails, which
 *    stream off behind;
 *  - toes are a short flat run, a tail tip is a point: take the bottom edge
 *    reached by at least ~2.5% of the bird's width worth of columns, not the
 *    single lowest one.
 * @module assets/feet
 */

const OPAQUE = 128;
const WINDOW = 0.22;
const RUN = 0.025;

/**
 * @param {Buffer | Uint8Array} data  RGBA pixels
 * @param {number} width
 * @param {number} height
 * @returns {{feetY: number, lowestY: number} | null}  pixel rows (0 = top); null if empty
 */
export function detectFeetLine(data, width, height) {
  let minX = width, maxX = -1, lowestY = -1, sumX = 0, count = 0;
  const bottom = new Int32Array(width).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < OPAQUE) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y > lowestY) lowestY = y;
      sumX += x;
      count++;
      bottom[x] = y;
    }
  }
  if (!count) return null;

  const birdWidth = maxX - minX + 1;
  const cx = sumX / count;
  const x0 = Math.max(minX, Math.round(cx - WINDOW * birdWidth));
  const x1 = Math.min(maxX, Math.round(cx + WINDOW * birdWidth));
  /** @type {number[]} */
  const bottoms = [];
  for (let x = x0; x <= x1; x++) if (bottom[x] >= 0) bottoms.push(bottom[x]);
  if (!bottoms.length) return {feetY: lowestY, lowestY};
  bottoms.sort((a, b) => b - a);
  const k = Math.max(1, Math.round(birdWidth * RUN));
  const feetY = bottoms[Math.min(k, bottoms.length - 1)] ?? lowestY;
  return {feetY, lowestY};
}

/**
 * The feet line as the fraction of the image height the renderer expects
 * (the bottom edge of the feet row).
 * @param {{data: Buffer, info: {width: number, height: number, channels: number}}} raw  RGBA
 * @returns {number | null}
 */
export function feetBaseline(raw) {
  const r = detectFeetLine(raw.data, raw.info.width, raw.info.height);
  if (!r) return null;
  return +((r.feetY + 1) / raw.info.height).toFixed(3);
}

/**
 * Detect the feet line of an encoded image (e.g. a published bird.webp).
 * @param {Buffer} buffer
 */
export async function feetBaselineOf(buffer) {
  const {default: sharp} = await import('sharp');
  const raw = await sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  return feetBaseline(raw);
}
