/**
 * Background removal behind a small interface. Three strategies ship:
 *
 *  - "chroma-key": the provider painted the bird on a flat magenta key colour
 *    (what the OpenAI provider now asks for). Every key-coloured region is
 *    removed — including ones the bird encloses, like the gap between two legs
 *    joined at the feet — with soft edges and the magenta fringe unmixed. This
 *    is the preferred path; see chromaKey() for why.
 *  - "passthrough": the provider already returned real transparency — we keep
 *    the alpha as-is, sealing any holes it punched inside the bird.
 *  - "flood-fill": for solid/near-uniform backgrounds, flood-fill inward from the
 *    borders with a colour tolerance. This only removes background *connected to
 *    the edge*, so a background-coloured patch inside the bird is preserved
 *    (avoids the "white box inside the bird" failure).
 *
 * The flood fill has one dangerous failure mode: a pale bird on a pale
 * background. A white gull's body sits ~30 units from white in sum-of-channels
 * terms, well inside the default tolerance of 42, so the fill walks straight
 * through the silhouette and dissolves the bird — measured at 96.5% of the
 * subject destroyed on a white-on-white test case. Nothing downstream noticed,
 * because a mostly-erased bird is still a valid PNG.
 *
 * So the fill is now: build a candidate mask, score it, and only accept it if
 * the subject survived. Tolerance steps down until a mask passes; if none does,
 * the image is returned untouched with strategy "flood-fill-failed" so the
 * caller can flag it for review rather than publish a hole-ridden asset.
 *
 * Upgrade path (documented in README): swap in a segmentation API or a local
 * model by implementing removeBackground() with the same signature.
 * @module assets/background-removal
 */

/** @param {number} r @param {number} g @param {number} b @param {number} r2 @param {number} g2 @param {number} b2 */
function colorDist(r, g, b, r2, g2, b2) {
  return Math.abs(r - r2) + Math.abs(g - g2) + Math.abs(b - b2);
}

/**
 * Decide whether the image already carries usable transparency.
 * @param {{data: Buffer, info: import('sharp').OutputInfo}} raw
 */
function hasMeaningfulAlpha(raw) {
  const {data, info} = raw;
  if (info.channels < 4) return false;
  let transparent = 0;
  const total = info.width * info.height;
  // sample every ~50th pixel for speed
  for (let i = 3; i < data.length; i += 4 * 50) {
    if (data[i] < 16) transparent++;
  }
  // if a meaningful fraction of sampled pixels are transparent, trust it
  return transparent / (total / 50) > 0.05;
}

/**
 * Build the set of pixels reachable from the border within `tolerance` of the
 * estimated background colour. Returns a mask rather than mutating alpha, so a
 * candidate can be scored and rejected before it is applied.
 *
 * @param {{data: Buffer, info: import('sharp').OutputInfo}} raw
 * @param {number} tolerance  sum-of-abs-channel-diff threshold (0..765)
 * @returns {{mask: Uint8Array, clearedFraction: number}}
 */
function borderMask(raw, tolerance) {
  const {data, info} = raw;
  const {width, height} = info;
  const idx = (x, y) => (y * width + x) * 4;

  // Estimate background colour from the four corners (median-ish average).
  const corners = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  let br = 0, bg = 0, bb = 0;
  for (const [x, y] of corners) {
    const p = idx(x, y);
    br += data[p]; bg += data[p + 1]; bb += data[p + 2];
  }
  br = Math.round(br / 4); bg = Math.round(bg / 4); bb = Math.round(bb / 4);

  const visited = new Uint8Array(width * height);
  const mask = new Uint8Array(width * height);
  /** @type {number[]} */
  const stack = [];
  const push = (x, y) => {
    const flat = y * width + x;
    if (!visited[flat]) {
      visited[flat] = 1;
      stack.push(x, y);
    }
  };
  for (let x = 0; x < width; x++) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    push(0, y);
    push(width - 1, y);
  }

  let cleared = 0;
  while (stack.length) {
    const y = stack.pop();
    const x = stack.pop();
    const p = idx(x, y);
    if (colorDist(data[p], data[p + 1], data[p + 2], br, bg, bb) > tolerance) continue;
    mask[y * width + x] = 1;
    cleared++;
    if (x > 0) push(x - 1, y);
    if (x < width - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < height - 1) push(x, y + 1);
  }

  return {mask, clearedFraction: cleared / (width * height)};
}

/**
 * Would this mask destroy the subject?
 *
 * Generated bird images always frame the bird centrally, so the middle of the
 * canvas is the cheapest reliable proxy for "the subject". If the fill has eaten
 * most of the central box, or has cleared nearly the whole canvas, it has run
 * away through a pale silhouette and the mask must be rejected.
 *
 * @param {Uint8Array} mask
 * @param {number} width
 * @param {number} height
 * @param {number} clearedFraction
 */
function maskKeepsSubject(mask, width, height, clearedFraction) {
  if (clearedFraction > 0.95) return false; // essentially nothing left

  const x0 = Math.floor(width * 0.3), x1 = Math.ceil(width * 0.7);
  const y0 = Math.floor(height * 0.3), y1 = Math.ceil(height * 0.7);
  let centre = 0, centreCleared = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      centre++;
      if (mask[y * width + x]) centreCleared++;
    }
  }
  // Some background legitimately shows through the middle (between a wing and a
  // leg, say), so allow a good deal of it — we're only catching wholesale loss.
  if (centreCleared / centre >= 0.7) return false;

  // Catch the subtler case: the fill reaching in through a same-colour part of
  // the bird — a white belly against a white background — and hollowing it out
  // while leaving the silhouette. That shows up as cleared pixels bracketed by
  // kept pixels on their row AND on their column. Requiring both keeps genuine
  // gaps (between two legs, say) from registering, since those are open below.
  const rowFirst = new Int32Array(height).fill(-1);
  const rowLast = new Int32Array(height).fill(-1);
  const colFirst = new Int32Array(width).fill(-1);
  const colLast = new Int32Array(width).fill(-1);
  let kept = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x]) continue;
      kept++;
      if (rowFirst[y] < 0) rowFirst[y] = x;
      rowLast[y] = x;
      if (colFirst[x] < 0) colFirst[x] = y;
      colLast[x] = y;
    }
  }
  if (!kept) return false;

  let enclosed = 0;
  for (let y = 0; y < height; y++) {
    if (rowFirst[y] < 0) continue;
    for (let x = rowFirst[y] + 1; x < rowLast[y]; x++) {
      if (!mask[y * width + x]) continue;
      if (colFirst[x] < 0) continue;
      if (y > colFirst[x] && y < colLast[x]) enclosed++;
    }
  }
  // Anything past this is a hollowed-out subject, not background showing through.
  return enclosed / kept < 0.15;
}

/**
 * Seal transparency that is *inside* the subject.
 *
 * When the provider is asked for a transparent background it will sometimes
 * also punch alpha through pale parts of the bird itself — a white belly, a
 * grey wing — because those read as background to the model. The result is a
 * bird you can see the page through. Flood-fill output can carry the same
 * artefact from the source image, since passthrough never touched it.
 *
 * Interior transparency is exactly the transparency NOT reachable from the
 * border, so: walk the transparent region inward from the edges, then make any
 * remaining non-opaque pixel solid — except those bordering the reachable
 * region, which are the silhouette's antialiased rim and must stay soft.
 *
 * @param {{data: Buffer, info: import('sharp').OutputInfo}} raw
 * @returns {{sealed: number}}
 */
function sealInteriorHoles(raw) {
  const {data, info} = raw;
  const {width, height} = info;
  const TRANSPARENT = 128;

  const reachable = new Uint8Array(width * height);
  /** @type {number[]} */
  const stack = [];
  const push = (x, y) => {
    const flat = y * width + x;
    if (reachable[flat]) return;
    if (data[flat * 4 + 3] >= TRANSPARENT) return; // opaque: the fill stops here
    reachable[flat] = 1;
    stack.push(x, y);
  };
  for (let x = 0; x < width; x++) { push(x, 0); push(x, height - 1); }
  for (let y = 0; y < height; y++) { push(0, y); push(width - 1, y); }
  while (stack.length) {
    const y = stack.pop();
    const x = stack.pop();
    if (x > 0) push(x - 1, y);
    if (x < width - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < height - 1) push(x, y + 1);
  }

  const touchesOutside = (x, y) => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (reachable[ny * width + nx]) return true;
      }
    }
    return false;
  };

  let sealed = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const flat = y * width + x;
      if (reachable[flat]) continue;              // real background
      const a = flat * 4 + 3;
      if (data[a] === 255) continue;              // already solid
      if (touchesOutside(x, y)) continue;         // silhouette rim — keep it soft
      data[a] = 255;
      sealed++;
    }
  }
  return {sealed};
}

/*
 * ── Chroma key ──────────────────────────────────────────────────────────────
 *
 * Why not let the provider cut the bird out? gpt-image-1's background:
 * "transparent" is a matting guess made by the model, and it guesses wrong on
 * exactly the birds we see most: it reads a gull's white head and belly as
 * background and erases them, leaving the eye and bill floating. Those holes
 * open onto the outside, so no "seal enclosed holes" pass can find them, and the
 * seal pass that does exist can't tell a punched-through belly from the real gap
 * between two legs — it fills both.
 *
 * Painting on a known, saturated key colour turns this into arithmetic. Magenta
 * is the key because almost no plumage is pure magenta, and white, grey, black,
 * brown and green birds all sit as far from it as a colour can.
 *
 * "Keyness" = min(R, B) − G. Pure magenta scores 255; white, greys, blacks,
 * browns, yellows, reds and greens all score ≤ 0; even pink plumage scores well
 * under the threshold. Because it is linear in the blend, an antialiased pixel
 * that is 40% magenta scores ~40% of the key's own keyness — so it doubles as the
 * edge alpha, and lets the fringe be unmixed back to the bird's true colour.
 */

/** @param {Buffer} d @param {number} p */
const keyness = (d, p) => Math.min(d[p], d[p + 2]) - d[p + 1];

/**
 * Is this canvas painted on a magenta key? Looks at the whole border, since
 * that is all background in a correctly framed image.
 * @param {{data: Buffer, info: import('sharp').OutputInfo}} raw
 * @returns {{r:number,g:number,b:number,k:number} | null} the measured key colour
 */
function detectKey(raw) {
  const {data, info} = raw;
  const {width, height} = info;
  const rs = [], gs = [], bs = [];
  let total = 0;
  const sample = (x, y) => {
    total++;
    const p = (y * width + x) * 4;
    if (keyness(data, p) < 120) return;
    rs.push(data[p]); gs.push(data[p + 1]); bs.push(data[p + 2]);
  };
  for (let x = 0; x < width; x++) { sample(x, 0); sample(x, height - 1); }
  for (let y = 1; y < height - 1; y++) { sample(0, y); sample(width - 1, y); }
  if (rs.length / total < 0.6) return null;
  const median = a => a.sort((m, n) => m - n)[a.length >> 1];
  const r = median(rs), g = median(gs), b = median(bs);
  return {r, g, b, k: Math.min(r, b) - g};
}

/**
 * Remove a magenta key in place. Returns the fraction of fully cleared pixels.
 *
 * A region is treated as key if it is connected to the border, or if it holds
 * a solid core of near-pure key colour — that is the leg gap, or the space under
 * a raised wing. A pink patch of plumage has no such core, so it is left alone
 * wherever it sits.
 *
 * @param {{data: Buffer, info: import('sharp').OutputInfo}} raw
 * @param {{r:number,g:number,b:number,k:number}} key
 */
function chromaKey(raw, key) {
  const {data, info} = raw;
  const {width, height} = info;
  const n = width * height;
  const LO = 64;                       // below this a pixel is bird, full stop
  const HI = Math.max(LO + 32, key.k - 32); // above this, pure background
  const CORE_MIN = 24;                 // pixels of pure key that make an enclosed region a gap

  const kn = new Int16Array(n);
  for (let i = 0; i < n; i++) kn[i] = keyness(data, i * 4);

  const keyed = new Uint8Array(n);
  const seen = new Uint8Array(n);
  /** @type {number[]} */
  const stack = [];
  /** @type {number[]} */
  const region = [];

  // Flood one candidate region from `start`; key it if it touches the border
  // or carries a core of pure key colour.
  const flood = start => {
    region.length = 0;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    let border = false, core = 0;
    while (stack.length) {
      const i = stack.pop();
      region.push(i);
      const x = i % width, y = (i - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) border = true;
      if (kn[i] >= HI) core++;
      const nb = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1];
      for (const j of nb) {
        if (j < 0 || seen[j] || kn[j] < LO) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    if (border || core >= CORE_MIN) for (const i of region) keyed[i] = 1;
  };
  for (let i = 0; i < n; i++) if (!seen[i] && kn[i] >= LO) flood(i);

  // The outermost antialiased rim of the bird is mostly bird and scores under
  // LO, so it was never a candidate — but it still carries a magenta tint. Pull
  // it in: any slightly-keyed pixel touching keyed background joins the ramp.
  const rim = [];
  for (let i = 0; i < n; i++) {
    if (keyed[i] || kn[i] <= 0) continue;
    const x = i % width, y = (i - x) / width;
    let touches = false;
    for (let dy = -1; dy <= 1 && !touches; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (keyed[ny * width + nx]) { touches = true; break; }
      }
    }
    if (touches) rim.push(i);
  }
  for (const i of rim) keyed[i] = 1;

  let cleared = 0;
  for (let i = 0; i < n; i++) {
    if (!keyed[i]) continue;
    const p = i * 4;
    // t = how much of this pixel is key colour (0 = all bird, 1 = all key).
    const t = Math.min(1, Math.max(0, kn[i] / HI));
    if (t >= 1) {
      data[p + 3] = 0;
      cleared++;
      continue;
    }
    const a = 1 - t;
    // Unmix: observed = a·bird + t·key  ⇒  bird = (observed − t·key) / a
    data[p] = Math.max(0, Math.min(255, Math.round((data[p] - t * key.r) / a)));
    data[p + 1] = Math.max(0, Math.min(255, Math.round((data[p + 1] - t * key.g) / a)));
    data[p + 2] = Math.max(0, Math.min(255, Math.round((data[p + 2] - t * key.b) / a)));
    data[p + 3] = Math.round(data[p + 3] * a);
  }
  return cleared / n;
}

/**
 * Remove the background, returning a PNG buffer with a proper alpha channel.
 * @param {Buffer} inputBuffer
 * @param {Object} [opts]
 * @param {"auto"|"chroma-key"|"passthrough"|"flood-fill"} [opts.strategy="auto"]
 * @param {number} [opts.tolerance=42]
 * @param {import('../logger.js').Logger} [opts.logger]
 * @returns {Promise<{buffer: Buffer, strategy: string}>}
 */
export async function removeBackground(inputBuffer, opts = {}) {
  const tolerance = opts.tolerance ?? 42;
  const {default: sharp} = await import('sharp');
  const raw = await sharp(inputBuffer).ensureAlpha().raw().toBuffer({resolveWithObject: true});

  let strategy = opts.strategy ?? 'auto';
  const key = strategy === 'auto' || strategy === 'chroma-key' ? detectKey(raw) : null;
  if (strategy === 'auto') {
    strategy = key ? 'chroma-key' : hasMeaningfulAlpha(raw) ? 'passthrough' : 'flood-fill';
  }

  if (strategy === 'chroma-key') {
    if (!key) {
      // Asked for a key the image doesn't have (the model ignored the colour).
      strategy = 'flood-fill-failed';
      opts.logger?.warn('chroma key requested but the border is not key-coloured', {});
    } else {
      const cleared = chromaKey(raw, key);
      if (cleared > 0.95) strategy = 'flood-fill-failed';
      opts.logger?.debug('background chroma key complete', {
        key: `rgb(${key.r},${key.g},${key.b})`,
        clearedFraction: +cleared.toFixed(3),
      });
    }
  } else if (strategy === 'flood-fill') {
    const {width, height} = raw.info;
    // Highest tolerance first — it removes the most background. Step down only
    // as far as needed to stop the fill devouring a pale subject.
    const ladder = [tolerance, Math.round(tolerance / 2), Math.round(tolerance / 4), 8, 2];
    let applied = null;

    for (const t of ladder) {
      const {mask, clearedFraction} = borderMask(raw, t);
      if (maskKeepsSubject(mask, width, height, clearedFraction)) {
        applied = {mask, clearedFraction, tolerance: t};
        break;
      }
      opts.logger?.debug('background mask rejected — subject would be destroyed', {
        tolerance: t,
        clearedFraction: +clearedFraction.toFixed(3),
      });
    }

    if (applied) {
      for (let i = 0; i < applied.mask.length; i++) {
        if (applied.mask[i]) raw.data[i * 4 + 3] = 0;
      }
      strategy = 'flood-fill';
      opts.logger?.debug('background flood-fill complete', {
        tolerance: applied.tolerance,
        steppedDown: applied.tolerance !== tolerance,
        clearedFraction: +applied.clearedFraction.toFixed(3),
      });
    } else {
      // Every tolerance ate the bird. Publishing a half-erased asset is worse
      // than publishing an opaque one, and worse again than not publishing:
      // the caller can gate on this strategy and queue the species for review.
      strategy = 'flood-fill-failed';
      opts.logger?.warn('background removal failed — subject and background are too similar', {});
    }
  } else {
    opts.logger?.debug('background passthrough (native transparency)');
  }

  // Passthrough inherits the provider's holes, and flood-fill output can carry
  // them in from the source image. Not for chroma-key: the transparency it
  // leaves inside the silhouette is the real gaps it found on purpose.
  const {sealed} = strategy === 'chroma-key' ? {sealed: 0} : sealInteriorHoles(raw);
  if (sealed) {
    opts.logger?.debug('sealed interior transparency', {
      pixels: sealed,
      fraction: +(sealed / (raw.info.width * raw.info.height)).toFixed(4),
    });
  }

  const buffer = await sharp(raw.data, {
    raw: {width: raw.info.width, height: raw.info.height, channels: 4},
  })
    .png()
    .toBuffer();

  return {buffer, strategy};
}
