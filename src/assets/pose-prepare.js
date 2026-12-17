/**
 * Turns a freshly cut-out pose drawing into the file the family site uses.
 *
 * A bird has one perched drawing and, optionally, extra poses of the same bird:
 *   asleep    drawn in the SAME square frame as the perched drawing, so it can
 *             be swapped in place without the bird moving or changing size
 *   flyUp / flyDown   the two ends of a wingbeat. They are trimmed to the bird
 *             and given a "body line", so the site can flip between them while
 *             the body stays put and only the wings move.
 * @module assets/pose-prepare
 */

/** @typedef {'asleep' | 'lookLeft' | 'lookRight' | 'flyUp' | 'flyDown'} PoseName */
export const POSE_NAMES = /** @type {const} */ (['asleep', 'lookLeft', 'lookRight', 'flyUp', 'flyDown']);

const SOLID = 40; // alpha above this counts as bird

/**
 * Clears specks of the magenta key colour the cut-out left behind (usually between
 * toes). Deliberately narrow, so pink and purple plumage is never touched.
 * @param {Buffer} data RGBA
 * @returns {number} pixels cleared
 */
export function clearKeySpecks(data) {
  let cleared = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (r > 170 && b > 170 && g < 90 && Math.abs(r - b) < 50) {
      data[i + 3] = 0;
      cleared++;
    }
  }
  return cleared;
}

/**
 * The bird's bounding box and the height of its body line.
 * The body line is found from the two ends of the bird (head and tail), which the
 * wings never cover, so it is the same line whether the wings are up or down.
 * @param {Buffer} data RGBA
 * @param {number} width
 * @param {number} height
 */
export function measure(data, width, height) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > SOLID) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const end = Math.max(1, Math.round(w * 0.12));
  const centre = (/** @type {number} */ from, /** @type {number} */ to) => {
    let sum = 0, n = 0;
    for (let x = from; x <= to; x++) {
      for (let y = y0; y <= y1; y++) {
        if (data[(y * width + x) * 4 + 3] > SOLID) { sum += y; n++; }
      }
    }
    return n ? sum / n : y0 + h / 2;
  };
  const bodyLine = (centre(x0, x0 + end - 1) + centre(x1 - end + 1, x1)) / 2;
  return {x0, y0, w, h, bodyY: (bodyLine - y0) / h};
}

/**
 * @param {Buffer} input a cut-out (transparent background) pose drawing
 * @param {PoseName} pose
 * @returns {Promise<{buffer: Buffer, ratio?: number, bodyY?: number, specks: number}>}
 *   WebP. For flight poses: ratio is height / width, bodyY the body line as a fraction of the height.
 */
export async function preparePose(input, pose) {
  const {default: sharp} = await import('sharp');
  const {data, info} = await sharp(input).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const specks = clearKeySpecks(data);
  const raw = {raw: {width: info.width, height: info.height, channels: /** @type {4} */ (4)}};
  if (pose === 'asleep' || pose === 'lookLeft' || pose === 'lookRight') {
    const buffer = await sharp(data, raw).resize(512, 512, {fit: 'contain', background: {r: 0, g: 0, b: 0, alpha: 0}}).webp({quality: 90, alphaQuality: 100}).toBuffer();
    return {buffer, specks};
  }
  const box = measure(data, info.width, info.height);
  if (!box) throw new Error('the pose drawing is empty');
  const buffer = await sharp(data, raw)
    .extract({left: box.x0, top: box.y0, width: box.w, height: box.h})
    .resize({width: 512})
    .webp({quality: 90, alphaQuality: 100})
    .toBuffer();
  return {buffer, ratio: +(box.h / box.w).toFixed(4), bodyY: +box.bodyY.toFixed(4), specks};
}
