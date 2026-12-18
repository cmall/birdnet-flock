/**
 * Remove painted ground from a bird drawing: the soft shadow or the flat oval
 * some drawings stand on. The family site perches birds on a branch, and a
 * patch of ground under the feet looks wrong there, or anywhere else a bird
 * might be put.
 *
 * How the ground is found:
 *  1. Its shape. Ground is a flat oval at the very bottom of the drawing, with
 *     the toes standing on its middle line. Its lower half is clear of the bird,
 *     so the oval is measured from there: each row is one long run of pixels,
 *     narrowing smoothly to the bottom. Toes (short runs with gaps), a hanging
 *     tail (a slanted strip) or a duck's belly (not at the bottom) fail that
 *     test, so a drawing with no ground is left alone.
 *  2. Its colour. The two ends of the oval are ground and nothing else; their
 *     colour, and how see-through they are, is the ground's.
 *  3. Inside the oval, every pixel is ground unless it is solid, differs from
 *     the ground colour and is joined to the legs above. Those are the toes.
 * Where a toe crosses the ground, the toe's edge pixels are part toe and part
 * ground; the ground's share is taken back out so no rim is left round the toes.
 * @module assets/ground
 */

const SEEN = 10;      // alpha above this is part of the picture
const SOLID = 150;    // a toe is at least this solid
const DIFFERENT = 40; // ... and at least this far from the ground colour
const GAP = 3;        // gaps this small do not break a run of ground

/**
 * Find the ground without changing anything: a soft shadow first, then a solid oval.
 * @param {Uint8Array | Buffer} data  RGBA, straight alpha
 * @param {number} width
 * @param {number} height
 * @returns {{cx: number, cy: number, rx: number, ry: number, soft: boolean, faint: number, reliable: boolean, colour: number[], bird: {x0: number, y0: number, x1: number, y1: number}} | null}
 */
export function findGround(data, width, height, why = () => {}) {
  return findSoftShadow(data, width, height, why) ?? findOval(data, width, height, why);
}

/**
 * A soft shadow: see-through pixels clear of the bird (not the soft edge of a toe or a
 * feather), lying in a wide, flat patch at the bottom. Found by those pixels alone, so
 * toes reaching below it, or a shadow cast off to one side, do not hide it.
 * @param {Uint8Array | Buffer} data
 * @param {number} width
 * @param {number} height
 * @param {(reason: string, detail?: any) => void} why
 */
function findSoftShadow(data, width, height, why) {
  const A = (x, y) => data[(y * width + x) * 4 + 3];
  let x0 = width, x1 = -1, y0 = height, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (A(x, y) <= SEEN) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  const birdW = x1 - x0 + 1, birdH = y1 - y0 + 1;
  const top = Math.max(y0, Math.round(y1 - birdH * 0.2));
  const solidNear = (x, y) => {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && nx < width && ny >= 0 && ny < height && A(nx, ny) >= 200) return true;
    }
    return false;
  };
  const mask = new Uint8Array(width * height);
  for (let y = top; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const a = A(x, y);
    if (a > SEEN && a < 200 && !solidNear(x, y)) mask[y * width + x] = 1;
  }
  // Pieces of it (toes cut it into several), biggest first.
  const label = new Int32Array(width * height);
  const parts = [];
  for (let y = top; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const s0 = y * width + x;
    if (!mask[s0] || label[s0]) continue;
    const part = {n: 0, x0: x, x1: x, y0: y, y1: y, id: parts.length + 1};
    const q = [s0];
    label[s0] = part.id;
    for (let k = 0; k < q.length; k++) {
      const i = q[k], px = i % width, py = (i - px) / width;
      part.n++;
      if (px < part.x0) part.x0 = px;
      if (px > part.x1) part.x1 = px;
      if (py < part.y0) part.y0 = py;
      if (py > part.y1) part.y1 = py;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = px + dx, ny = py + dy;
        if (nx < x0 || nx > x1 || ny < top || ny > y1) continue;
        const j = ny * width + nx;
        if (mask[j] && !label[j]) { label[j] = part.id; q.push(j); }
      }
    }
    parts.push(part);
  }
  if (!parts.length) return why('no soft pixels'), null;
  parts.sort((p, q) => q.n - p.n);
  const S = {...parts[0]};
  for (const p of parts.slice(1)) {
    if (p.n < 15) continue;
    const overlap = Math.min(S.y1, p.y1) - Math.max(S.y0, p.y0);
    const gap = Math.max(p.x0 - S.x1, S.x0 - p.x1);
    if (overlap >= Math.min(S.y1 - S.y0, p.y1 - p.y0) * 0.5 && gap <= 40) {
      S.n += p.n; S.x0 = Math.min(S.x0, p.x0); S.x1 = Math.max(S.x1, p.x1); S.y0 = Math.min(S.y0, p.y0); S.y1 = Math.max(S.y1, p.y1);
    }
  }
  const w = S.x1 - S.x0 + 1, h = S.y1 - S.y0 + 1;
  if (w < birdW * 0.3 || w < h * 3 || S.n < 300 || S.n < w * h * 0.18 || S.y1 < y1 - birdH * 0.1) {
    return why('no soft shadow', {w, h, n: S.n, birdW, bottom: y1 - S.y1}), null;
  }
  // A see-through belly hangs from the body all along its top edge; a shadow touches
  // the bird only where thin toes (or a tail) lie on it.
  let cols = 0, capped = 0;
  for (let x = S.x0; x <= S.x1; x++) {
    let yTop = -1;
    for (let y = S.y0; y <= S.y1; y++) if (mask[y * width + x]) { yTop = y; break; }
    if (yTop < 0) continue;
    cols++;
    let y = yTop - 1;
    while (y >= Math.max(0, yTop - 6) && A(x, y) < 200) y--;
    if (y < Math.max(0, yTop - 6)) continue;
    let thick = 0;
    while (y >= 0 && A(x, y) >= 200 && thick < 16) { y--; thick++; }
    if (thick >= 16) capped++;
  }
  if (capped > cols * 0.6) return why('see-through part of the bird', {capped, cols}), null;
  const cx = (S.x0 + S.x1) / 2, cy = (S.y0 + S.y1) / 2, rx = w / 2, ry = Math.max(3, h / 2);
  const inS = [];
  for (let y = S.y0; y <= S.y1; y++) for (let x = S.x0; x <= S.x1; x++) if (mask[y * width + x]) inS.push((y * width + x) * 4);
  const alphas = inS.map((i) => data[i + 3]).sort((p, q) => p - q);
  const faint = Math.max(40, alphas[Math.floor(alphas.length * 0.95)] + 10);
  const pool = inS.filter((i) => data[i + 3] >= 60);
  let reliable = pool.length >= 20;
  const median = (c) => { const v = (reliable ? pool : inS).map((i) => data[i + c]).sort((p, q) => p - q); return v[v.length >> 1]; };
  const colour = [median(0), median(1), median(2)];
  if (reliable && legsLike(data, width, height, {cx, cy, rx, ry, y0}, colour)) reliable = false;
  return {cx, cy, rx, ry, soft: true, faint, reliable, colour, bird: {x0, y0, x1, y1}};
}

/** Is the colour that of the legs just above the ground? */
function legsLike(data, width, height, {cx, cy, rx, ry, y0}, colour) {
  const legs = [];
  for (let y = Math.max(y0, Math.round(cy - ry - 24)); y <= Math.round(cy - ry - 4); y++) {
    for (let x = Math.max(0, Math.round(cx - rx * 0.6)); x <= Math.min(width - 1, Math.round(cx + rx * 0.6)); x++) {
      if (data[(y * width + x) * 4 + 3] >= 200) legs.push((y * width + x) * 4);
    }
  }
  if (legs.length < 10) return false;
  const m = (c) => { const v = legs.map((i) => data[i + c]).sort((p, q) => p - q); return v[v.length >> 1]; };
  return Math.hypot(m(0) - colour[0], m(1) - colour[1], m(2) - colour[2]) < 50;
}

/**
 * A solid oval (or a soft one the shadow test missed), measured from its lower half.
 * @param {Uint8Array | Buffer} data
 * @param {number} width
 * @param {number} height
 * @param {(reason: string, detail?: any) => void} why
 */
function findOval(data, width, height, why) {
  const A = (x, y) => data[(y * width + x) * 4 + 3];
  let x0 = width, x1 = -1, y0 = height, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (A(x, y) <= SEEN) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  const birdW = x1 - x0 + 1, birdH = y1 - y0 + 1;

  /** The longest run in a row, bridging small gaps. */
  const runOf = (y) => {
    let best = null, start = -1, last = -1;
    for (let x = x0; x <= x1 + GAP + 1; x++) {
      const on = x <= x1 && A(x, y) > SEEN;
      if (on) { if (start < 0) start = x; last = x; continue; }
      if (start >= 0 && x - last > GAP) {
        if (!best || last - start > best.b - best.a) best = {a: start, b: last};
        start = -1;
      }
    }
    return best;
  };

  // Walk up from the bottom row while the rows widen like the lower half of an oval.
  // A toe or a speck can make one row a little narrower; only a clear narrowing
  // (the top half of the oval, or the legs) ends the walk.
  const rows = [];
  const top = Math.max(y0, Math.round(y1 - birdH * 0.15));
  let widest = 0, narrow = 0;
  for (let y = y1; y >= top; y--) {
    const r = runOf(y);
    if (!r) break;
    const w = r.b - r.a + 1;
    if (widest && w < widest * 0.9) { if (++narrow >= 2) break; continue; }
    narrow = 0;
    rows.push({y, ...r, w});
    widest = Math.max(widest, w);
  }
  // The middle of the oval is its widest row; rows above it are not part of the lower half.
  let best = 0;
  rows.forEach((r, k) => { if (r.w > rows[best].w) best = k; });
  rows.length = best + 1;
  if (rows.length < 3) return why('no widening rows at the bottom', rows), null;
  const mid = rows[rows.length - 1];
  const rx = mid.w / 2, cx = (mid.a + mid.b) / 2, cy = mid.y, ry = y1 - cy + 1;
  if (mid.w < birdW * 0.3 || rx < ry * 2.2 || ry > birdH * 0.09 || ry < 3) return why('not a flat oval', {w: mid.w, birdW, rx, ry, birdH, rows: rows.length}), null;
  // Rounded at the bottom, and every row centred under the widest one. (A soft shadow
  // is more pointed than a true oval, so the widths themselves are not compared.)
  if (rows[0].w > mid.w * 0.85) return why('not rounded at the bottom', {bottom: rows[0].w, widest: mid.w}), null;
  // A painted oval is crisp: its rows follow an oval's widths and stay centred. Feet
  // spread wide at the bottom of a drawing do neither.
  const drift = rows.reduce((t, r) => t + Math.abs((r.a + r.b) / 2 - cx), 0) / rows.length / rx;
  let fit = 0;
  for (const r of rows) { const t = (r.y - cy) / ry; fit += Math.abs(r.w / 2 - rx * Math.sqrt(Math.max(0, 1 - t * t))) / rx; }
  fit /= rows.length;
  if (drift > 0.12 || fit > 0.25) return why('not an oval', {drift, fit}), null;

  // The ground colour, from the two ends of the oval. A tail can cross an end; when
  // the ground there is soft (mostly see-through), its solid pixels are that tail.
  const ends = [];
  for (let y = Math.round(cy - ry); y <= y1; y++) for (let x = Math.round(cx - rx); x <= Math.round(cx + rx); x++) {
    if (x < 0 || x >= width || y < 0) continue;
    const t = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
    if (t > 1 || Math.abs(x - cx) < rx * 0.6 || A(x, y) <= SEEN) continue;
    ends.push((y * width + x) * 4);
  }
  if (ends.length < 20) return why('no ends'), null;
  const solidEnds = ends.filter((i) => data[i + 3] >= 200);
  const soft = solidEnds.length * 2 < ends.length;
  // Soft ground is the shadow test's to find; this one only takes solid ovals.
  if (soft) return why('soft: left to the shadow test'), null;
  // The see-through edge of a toe or a tail is not ground: skip anything within two
  // pixels of something solid when measuring soft ground.
  const nearSolid = (i) => {
    const p = i / 4, x = p % width, y = (p - x) / width;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && nx < width && ny >= 0 && ny < height && A(nx, ny) >= 200) return true;
    }
    return false;
  };
  const open = soft ? ends.filter((i) => data[i + 3] < 200 && !nearSolid(i)) : [];
  // How solid soft ground gets: most of it is far fainter than any toe.
  const alphas = open.map((i) => data[i + 3]).sort((p, q) => p - q);
  const faint = soft ? Math.max(40, (alphas[Math.floor(alphas.length * 0.95)] ?? 40) + 10) : 40;
  // The colour of a nearly see-through pixel is noise: only fairly solid pixels say
  // what colour the ground is. Soft ground that is all faint has no usable colour.
  const pool = soft ? open.filter((i) => data[i + 3] >= 60) : solidEnds;
  let reliable = pool.length >= 20;
  const median = (c) => { const v = (reliable ? pool : ends).map((i) => data[i + c]).sort((p, q) => p - q); return v[v.length >> 1]; };
  const colour = [median(0), median(1), median(2)];

  // Painted ground is pale and plain (sand, snow, a cream oval); orange or dark is feet.
  if (Math.min(...colour) < 130 || Math.max(...colour) - Math.min(...colour) > 120) return why('not a ground colour', {colour}), null;
  // Ground the colour of the legs cannot be told from the toes: leave it.
  if (legsLike(data, width, height, {cx, cy, rx, ry, y0}, colour)) return why('ground the colour of the legs'), null;
  return {cx, cy, rx, ry, soft, faint, reliable, colour, bird: {x0, y0, x1, y1}};
}

/**
 * Remove the ground, if there is any.
 * @param {Uint8Array | Buffer} data  RGBA, straight alpha; changed in place when ground is found
 * @param {number} width
 * @param {number} height
 * @returns {{removed: number, cx: number, cy: number, rx: number, ry: number, soft: boolean, colour: number[]} | null}
 *   null when there is no ground (the pixels are then untouched)
 */
export function removeGround(data, width, height) {
  const found = findGround(data, width, height);
  if (!found) return null;
  const {cx, cy, rx, ry, colour: G, faint, reliable} = found;
  const A = (i) => data[i * 4 + 3];
  const toG = (i) => Math.hypot(data[i * 4] - G[0], data[i * 4 + 1] - G[1], data[i * 4 + 2] - G[2]);

  // A little beyond the measured oval, for soft edges.
  const RX = rx * 1.08 + 4, RY = ry * 1.15 + 3;
  const ox0 = Math.max(0, Math.floor(cx - RX)), ox1 = Math.min(width - 1, Math.ceil(cx + RX));
  const oy0 = Math.max(0, Math.floor(cy - RY)), oy1 = Math.min(height - 1, Math.ceil(cy + RY));
  const inside = (x, y) => ((x - cx) / RX) ** 2 + ((y - cy) / RY) ** 2 <= 1;

  // Toes: solid, not ground-coloured, and joined to the bird above the oval.
  const toe = new Uint8Array(width * height);
  const queue = [];
  // Ground is anything as faint as the ground, or (when its colour can be trusted) its colour.
  const groundColoured = (i) => reliable && toG(i) <= DIFFERENT;
  const isToe = (i) => A(i) > faint && A(i) >= Math.min(SOLID, faint + 40) && !groundColoured(i);
  for (let y = oy0; y <= oy1; y++) for (let x = ox0; x <= ox1; x++) {
    const i = y * width + x;
    if (!inside(x, y) || !isToe(i)) continue;
    // Joined to something solid just outside the oval, above its middle?
    let joined = false;
    for (let dy = -1; dy <= 1 && !joined; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height || inside(nx, ny) || ny > cy) continue;
      if (A(ny * width + nx) >= SOLID) { joined = true; break; }
    }
    if (joined) { toe[i] = 1; queue.push(i); }
  }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q], x = i % width, y = (i - x) / width;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < ox0 || nx > ox1 || ny < oy0 || ny > oy1) continue;
      const j = ny * width + nx;
      if (toe[j] || !inside(nx, ny) || !isToe(j)) continue;
      toe[j] = 1;
      queue.push(j);
    }
  }

  const ground = new Uint8Array(width * height);
  let removed = 0;
  for (let y = oy0; y <= oy1; y++) for (let x = ox0; x <= ox1; x++) {
    const i = y * width + x;
    if (!inside(x, y) || toe[i] || A(i) <= SEEN) continue;
    // Keep what is neither faint nor ground-coloured: the edges of toes, a tail tip.
    if (A(i) > faint && !groundColoured(i)) continue;
    ground[i] = 1;
    removed++;
  }
  if (!removed) return null;

  // Soft ground fades out past the oval it was measured by: follow it while it stays
  // faint or ground-coloured, along the band the oval sits in.
  const {y0: by0, y1: by1} = found.bird;
  const bandTop = Math.max(0, Math.round(Math.min(cy - ry * 2 - 4, by1 - (by1 - by0) * 0.1))), bandBottom = Math.min(height - 1, found.bird.y1 + 1);
  const bx0 = Math.max(0, Math.round(cx - RX * 1.6)), bx1 = Math.min(width - 1, Math.round(cx + RX * 1.6));
  const groundLike = (j) => A(j) <= faint || groundColoured(j);
  const spread = [];
  for (let i = 0; i < ground.length; i++) if (ground[i]) spread.push(i);
  for (let q = 0; q < spread.length; q++) {
    const i = spread[q], x = i % width, y = (i - x) / width;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < bx0 || nx > bx1 || ny < bandTop || ny > bandBottom) continue;
      const j = ny * width + nx;
      if (ground[j] || toe[j] || A(j) <= SEEN || !groundLike(j)) continue;
      if (ny < cy - ry && A(j) > faint) continue; // above the oval only the faint edge goes
      ground[j] = 1;
      removed++;
      spread.push(j);
    }
  }
  // Specks of ground left on their own in the band (a dotted texture, a broken rim).
  const seen = new Uint8Array(width * height);
  for (let y = bandTop; y <= bandBottom; y++) for (let x = bx0; x <= bx1; x++) {
    const s0 = y * width + x;
    if (seen[s0] || ground[s0] || A(s0) <= SEEN) continue;
    const part = [s0];
    seen[s0] = 1;
    let attached = false, like = 0;
    for (let q = 0; q < part.length; q++) {
      const i = part[q], px = i % width, py = (i - px) / width;
      if (groundLike(i) || (reliable && toG(i) <= DIFFERENT * 2)) like++;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = px + dx, ny = py + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const j = ny * width + nx;
        if (seen[j] || ground[j] || A(j) <= SEEN) continue;
        if (ny < bandTop) { attached = true; continue; }
        seen[j] = 1;
        part.push(j);
      }
    }
    if (!attached && (part.length < 40 || (part.length < 4000 && like >= part.length * 0.6))) for (const i of part) { ground[i] = 1; removed++; }
  }

  // Last, any faint pixel low down that is clear of the bird: what is left of a shadow's
  // soft edge. (The soft edge of the bird itself always touches something solid.)
  const sweepTop = Math.max(0, Math.round(Math.min(bandTop, by1 - (by1 - by0) * 0.14)));
  const sweepFaint = Math.max(faint, 40);
  for (let y = sweepTop; y <= bandBottom; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (ground[i] || A(i) === 0 || A(i) > sweepFaint) continue;
    let clear = true;
    for (let dy = -2; dy <= 2 && clear; dy++) for (let dx = -2; dx <= 2; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && nx < width && ny >= 0 && ny < height && A(ny * width + nx) >= 200) { clear = false; break; }
    }
    if (clear) { ground[i] = 1; removed++; }
  }

  // Take the ground's share out of the toe pixels that border it.
  const nextToGround = (x, y) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && nx < width && ny >= 0 && ny < height && ground[ny * width + nx]) return true;
    }
    return false;
  };
  const border = new Uint8Array(width * height);
  const edge = [];
  for (let y = Math.max(0, oy0 - 1); y <= Math.min(height - 1, oy1 + 1); y++) for (let x = Math.max(0, ox0 - 1); x <= Math.min(width - 1, ox1 + 1); x++) {
    const i = y * width + x;
    if (!ground[i] && A(i) > SEEN && nextToGround(x, y)) { border[i] = 1; edge.push(i); }
  }
  const fixes = edge.map((i) => {
    const x = i % width, y = (i - x) / width;
    let r = 0, g = 0, b = 0, k = 0;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const j = ny * width + nx;
      if (ground[j] || border[j] || A(j) < 200) continue;
      r += data[j * 4]; g += data[j * 4 + 1]; b += data[j * 4 + 2]; k++;
    }
    if (!k) return {i, T: null, share: 0.6};
    const T = [r / k, g / k, b / k];
    if (!reliable) {
      // No ground colour to take out; take out the ground's own faint cover instead.
      const s = Math.min(0.9, faint / 255 * 0.5);
      return {i, T: null, share: Math.max(0, (A(i) / 255 - s) / (1 - s)) / (A(i) / 255)};
    }
    const tg = [T[0] - G[0], T[1] - G[1], T[2] - G[2]];
    const len2 = tg[0] ** 2 + tg[1] ** 2 + tg[2] ** 2;
    const share = len2 < 400 ? 1 : Math.max(0, Math.min(1,
      ((data[i * 4] - G[0]) * tg[0] + (data[i * 4 + 1] - G[1]) * tg[1] + (data[i * 4 + 2] - G[2]) * tg[2]) / len2));
    return {i, T, share};
  });
  for (const {i, T, share} of fixes) {
    if (T) { data[i * 4] = Math.round(T[0]); data[i * 4 + 1] = Math.round(T[1]); data[i * 4 + 2] = Math.round(T[2]); }
    data[i * 4 + 3] = Math.round(data[i * 4 + 3] * share);
  }
  for (let i = 0; i < ground.length; i++) if (ground[i]) data[i * 4 + 3] = 0;
  return {removed, cx, cy, rx, ry, soft: found.soft, colour: G};
}

/**
 * The same, on an encoded image.
 * @param {Buffer} buffer
 * @returns {Promise<{buffer: Buffer, found: ReturnType<typeof removeGround>}>}
 *   a PNG when ground was found; otherwise the input, unchanged
 */
export async function removeGroundFrom(buffer) {
  const {default: sharp} = await import('sharp');
  const {data, info} = await sharp(buffer).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const found = removeGround(data, info.width, info.height);
  if (!found) return {buffer, found};
  return {buffer: await sharp(data, {raw: {width: info.width, height: info.height, channels: 4}}).png().toBuffer(), found};
}
