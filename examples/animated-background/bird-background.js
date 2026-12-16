/**
 * BirdActivityBackground — a lightweight, procedural animated background that
 * shows the bird species detected in the yard over the last 24 hours.
 *
 * Design goals (see project spec):
 *  - off by default: nothing is fetched or drawn until the visitor presses the
 *    "put a bird on it" toggle (choice remembered for the browsing session);
 *  - never blocks page render: loaded with `defer`, fetches one small JSON;
 *  - loads only the current birds, lazily; degrades gracefully if the manifest
 *    or an asset is missing (bundled fallback silhouettes);
 *  - CSS-transform / Web Animations only — no per-frame framework state;
 *  - respects prefers-reduced-motion; pauses when the tab/section is hidden;
 *  - no horizontal scroll, no layout shift, pointer-events: none.
 *
 * Vanilla ES, no dependencies. Served as a static file (not inlined) so it stays
 * off the critical path.
 */
(function () {
  'use strict';

  var MANIFEST_URL = '/bird-assets/recent.json';
  var root = document.querySelector('[data-bird-bg]');
  if (!root) return;

  // Subtle info button → "how these birds work" modal. Hidden until birds are on.
  var infoBtn = document.querySelector('[data-bird-info]');
  if (infoBtn) infoBtn.addEventListener('click', openInfoModal);

  // --- opt-in toggle -------------------------------------------------------
  // Birds are off by default. The toggle turns them on, and only then do we
  // fetch the manifest, so a default visit costs nothing beyond this file.
  var toggleBtn = document.querySelector('[data-bird-toggle]');
  var scene = document.querySelector('[data-bird-scene]');
  var TOGGLE_LABEL = (toggleBtn && toggleBtn.getAttribute('data-label')) || 'put a bird on it';
  var STORE_KEY = 'flock:birds-on';
  var birdsOn = false, loaded = false, loading = false, labelTimer = null;

  if (toggleBtn) {
    toggleBtn.addEventListener('click', function () { setBirds(!birdsOn, true); });
  }

  function storedPreference() {
    try { return window.sessionStorage.getItem(STORE_KEY) === '1'; } catch (e) { return false; }
  }
  function storePreference(on) {
    try { window.sessionStorage.setItem(STORE_KEY, on ? '1' : '0'); } catch (e) {}
  }

  /** Turn the flock on or off. `persist` records the choice for this session. */
  function setBirds(on, persist) {
    birdsOn = !!on;
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', birdsOn ? 'true' : 'false');
      if (labelTimer) { clearTimeout(labelTimer); labelTimer = null; }
      toggleBtn.textContent = TOGGLE_LABEL;
    }
    if (infoBtn) infoBtn.hidden = !birdsOn;
    root.classList.toggle('is-on', birdsOn);
    if (scene) {
      var label = scene.getAttribute(birdsOn ? 'data-label-on' : 'data-label-off');
      if (label) scene.setAttribute('aria-label', label);
    }
    if (persist) storePreference(birdsOn);
    if (birdsOn) {
      if (!loaded) load();
      else resumeAll();
    } else {
      closeModal();
      pauseAll();
    }
  }

  /** Fetch the scene manifest once, on first opt-in. */
  function load() {
    if (loading || loaded) return;
    loading = true;
    if (toggleBtn) toggleBtn.classList.add('is-loading');
    fetch(MANIFEST_URL, {cache: 'no-cache'})
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (manifest) {
        loading = false;
        if (toggleBtn) toggleBtn.classList.remove('is-loading');
        if (!manifest || !manifest.scene || !manifest.scene.length) return noBirds();
        loaded = true;
        render(manifest);
        if (!birdsOn) pauseAll();   // toggled back off while loading
      })
      .catch(function () {
        loading = false;
        if (toggleBtn) toggleBtn.classList.remove('is-loading');
        noBirds();  // no manifest yet — leave the page clean
      });
  }

  /** Nothing to show: say so quietly, then put the label back. */
  function noBirds() {
    setBirds(false, true);   // forget the opt-in so the next load stays clean
    if (!toggleBtn) return;
    toggleBtn.textContent = 'no birds about just now';
    labelTimer = setTimeout(function () {
      toggleBtn.textContent = TOGGLE_LABEL;
      labelTimer = null;
    }, 2800);
  }

  var DEBUG = /[?&]birddebug=1/.test(window.location.search);
  var reduceMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function num(attr, dflt) {
    var v = parseFloat(root.getAttribute(attr));
    return isNaN(v) ? dflt : v;
  }
  // Panoramic scene: a horizon line (GROUND) that birds stand on, and a tree
  // region [TREE_X_MIN..MAX] x [TREE_Y_MIN..MAX] where perching birds sit.
  var GROUND = num('data-ground', 82);
  var TREE_X_MIN = num('data-tree-x-min', 33);
  var TREE_X_MAX = num('data-tree-x-max', 67);
  var TREE_Y_MIN = num('data-tree-y-min', 14);
  var TREE_Y_MAX = num('data-tree-y-max', 52);
  var MAX_BIRDS = num('data-max', 40);

  // Only genuinely small birds may perch in the tree; everyone else lines the
  // horizon. Cap how many go in the tree so it never crowds.
  var TREE_PROFILES = {'small-perching-bird': 1, hummingbird: 1};
  var MAX_TREE = num('data-tree-max', 3);
  var SIZE_BASE = num('data-bird-base', 3.8);      // vw for a robin-sized bird
  var HORIZON_SCALE = num('data-horizon-scale', 0.52); // horizon birds shrink; tree birds don't
  var shuffle = function (a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  };
  var avoidGap = function (x) {
    if (x > TRUNK_GAP[0] && x < TRUNK_GAP[1]) return x < TREE_CENTER ? TRUNK_GAP[0] : TRUNK_GAP[1];
    return x;
  };
  var lerp = function (a, b, t) { return a + (b - a) * Math.max(0, Math.min(1, t)); };

  var TREE_CENTER = 50;                // trunk sits at the band centre
  var TRUNK_GAP = [44, 56];            // no horizon bird stands in front of the trunk

  // Relative body size by name (robin = 1.0) so a waxwing is small and a gull
  // out-sizes a crow. Specific rules first; falls back to the animation profile.
  var SIZE_RULES = [
    [/hummingbird/, 0.34], [/kinglet|bushtit|gnatcatcher/, 0.42],
    [/chickadee|nuthatch|\bwren\b|creeper|warbler/, 0.5], [/goldfinch|siskin|redpoll/, 0.5],
    [/sparrow|junco|\bfinch\b|vireo|pipit/, 0.6], [/waxwing/, 0.7],
    [/downy woodpecker|nuttall/, 0.6], [/towhee|grosbeak|tanager|oriole|bluebird/, 0.9],
    [/starling|blackbird|cowbird|meadowlark/, 0.9], [/robin|thrush|mockingbird|thrasher/, 1.0],
    [/pileated/, 1.6], [/flicker|sapsucker|woodpecker/, 1.1],
    [/scrub.?jay|\bjay\b|nutcracker/, 1.05], [/magpie/, 1.4],
    [/raven/, 1.95], [/crow/, 1.5],
    [/mew gull|bonaparte/, 1.35], [/gull/, 1.85], [/tern/, 1.0],
    [/eagle/, 2.5], [/osprey|hawk|falcon|kite|harrier|kestrel|merlin/, 1.7], [/owl/, 1.7],
    [/heron|egret|crane|\bloon\b/, 2.3], [/goose|geese|swan/, 2.4],
    [/duck|mallard|teal|merganser|wigeon|bufflehead|goldeneye|scaup|gadwall|pintail|shoveler/, 1.7],
    [/pigeon|band-tailed/, 1.15], [/\bdove\b/, 0.9], [/quail|grouse|pheasant/, 1.3], [/kingfisher/, 0.9],
  ];
  var PROFILE_SIZE = {
    hummingbird: 0.34, 'small-perching-bird': 0.55, 'medium-perching-bird': 0.9,
    'large-perching-bird': 1.2, 'ground-hopper': 0.75, woodpecker: 1.0,
    'crow-or-jay': 1.3, raptor: 1.9, waterfowl: 1.8, 'generic-bird': 0.85,
  };
  function sizeFor(item) {
    var name = (item.commonName || '').toLowerCase();
    var f;
    for (var r = 0; r < SIZE_RULES.length; r++) {
      if (SIZE_RULES[r][0].test(name)) { f = SIZE_RULES[r][1]; break; }
    }
    if (f === undefined) f = PROFILE_SIZE[item.fallbackProfile] || 0.85;
    return Math.max(1.4, Math.min(7.4, SIZE_BASE * f)); // vw, clamped
  }


  // Small bird perched near the EDGE of the canopy, facing outward (away from the
  // trunk). Alternate left/right edges, stepping inward for extra birds.
  function treePlace(item, i, n) {
    var side = i % 2 === 0 ? -1 : 1;               // -1 left edge, +1 right edge
    var rank = Math.floor(i / 2);
    var x = (side < 0 ? TREE_X_MIN + 1 + rank * 5 : TREE_X_MAX - 1 - rank * 5)
      + (Math.random() - 0.5) * 3;
    var y = lerp(TREE_Y_MIN + 1, TREE_Y_MAX - 3, Math.random()); // random branch height
    return {x: x, y: y, facing: side < 0 ? 'left' : 'right'}; // face away from centre
  }
  // Everyone else stands on the horizon, spread across the width (with jitter, so
  // it's not perfectly even), skipping the trunk gap, facing the tree.
  function horizonPlace(i, n) {
    var left = 6, right = 94, gapLo = TRUNK_GAP[0], gapHi = TRUNK_GAP[1];
    var usable = (gapLo - left) + (right - gapHi);
    var pos = (n > 1 ? i / (n - 1) : 0.5) * usable;
    var x = pos <= gapLo - left ? left + pos : gapHi + (pos - (gapLo - left));
    var step = n > 1 ? (right - left) / n : 20;
    x += (Math.random() - 0.5) * step * 0.75;      // jitter up to ~⅓ of a slot
    x = avoidGap(Math.max(4, Math.min(96, x)));
    return {x: x, y: GROUND, facing: x < TREE_CENTER ? 'right' : 'left'};
  }

  // Keep every bird fully inside the scene band (no cropped heads/tails). Uses the
  // real pixel sizes since bird widths are in vw and the band height is dynamic.
  function clampToBand(placed) {
    var bw = root.clientWidth || window.innerWidth;
    var bh = root.clientHeight || 1;
    var vw = window.innerWidth || bw;
    var margin = 8; // px
    placed.forEach(function (p) {
      var wpx = (p.w / 100) * vw;
      var hpx = wpx * (122 / 156); // bird box aspect
      var halfW = (wpx / 2 + margin) / bw * 100;
      p.x = Math.max(halfW, Math.min(100 - halfW, p.x));
      // Horizon birds keep their exact y so their feet stay on one line.
      if (p.onHorizon) return;
      var topLimit = (hpx + margin) / bh * 100; // feet at least a bird-height down
      var botLimit = 100 - (margin / bh) * 100;
      p.y = Math.max(topLimit, Math.min(botLimit, p.y));
    });
  }

  // Separate any birds that would visually overlap by nudging them apart along x.
  // Widths are in vw (≈ % of the full-width scene band); heights approximated.
  function resolveOverlaps(placed) {
    for (var iter = 0; iter < 14; iter++) {
      var moved = false;
      for (var a = 0; a < placed.length; a++) {
        for (var b = a + 1; b < placed.length; b++) {
          var A = placed[a], B = placed[b];
          var minGap = (A.w + B.w) / 2 + 0.6; // required center distance (%)
          var dx = B.x - A.x;
          var adx = Math.abs(dx);
          // only collide if they're at a similar height
          if (Math.abs(A.y - B.y) < 12 && adx < minGap) {
            var push = (minGap - adx) / 2 + 0.15;
            var dir = dx >= 0 ? 1 : -1;
            A.x = Math.max(3, Math.min(97, A.x - dir * push));
            B.x = Math.max(3, Math.min(97, B.x + dir * push));
            moved = true;
          }
        }
      }
      if (!moved) break;
    }
  }

  /* ---- bundled fallback silhouettes (always available) -------------------- */
  /* Colourful, layered flat-geometric birds — distinct silhouettes per animation
     profile (perching, woodpecker, hummingbird, owl, duck) in the same style the
     generated assets use. Side profile, facing right by default (the container
     handles left-facing via a scaleX flip). viewBox 0 0 156 122; feet near the
     bottom so the item anchors on the ground. */
  var STYLES = {
    'small-perching-bird': {v: 'perch', body: '#f4c430', belly: '#fff7df', wing: '#242424', wing2: '#3f3f3f', head: '#f4c430', nape: '#242424', beak: '#e0862b', beak2: '#c96f1e', leg: '#c98a52'},
    'medium-perching-bird': {v: 'perch', body: '#c0392b', belly: '#dd6a4a', wing: '#8f271b', wing2: '#a83123', head: '#c0392b', crest: '#c0392b', mask: '#221a18', beak: '#f2b705', beak2: '#d99a00', leg: '#b06a4a'},
    'large-perching-bird': {v: 'perch', body: '#9aa7b4', belly: '#ccd5dd', wing: '#6f7d8c', wing2: '#8695a3', head: '#8996a4', beak: '#d98f7a', beak2: '#c07866', leg: '#c96a5a'},
    'ground-hopper': {v: 'perch', body: '#b5793f', belly: '#f0e3cc', wing: '#6f4a28', wing2: '#8a5f38', head: '#6d4a2a', cheek: '#efe0c8', beak: '#333', beak2: '#222', leg: '#b9895a', tailLong: true},
    woodpecker: {v: 'perch', body: '#efe9dc', belly: '#f6f2ea', wing: '#242424', wing2: '#454545', head: '#efe9dc', nape: '#d1462f', mask: '#242424', beak: '#4a4a4a', beak2: '#333', leg: '#8a7a5a', longBeak: true},
    hummingbird: {v: 'hum', body: '#2fa37f', belly: '#d6f0e6', wing: '#1f7d63', wing2: '#2a9377', head: '#2f9f7c', gorget: '#d64d6a', beak: '#242424', leg: '#242424'},
    'crow-or-jay': {v: 'perch', body: '#2f5aa8', belly: '#3f6cc0', wing: '#21407f', wing2: '#2c4f96', head: '#171720', crest: '#171720', beak: '#171720', beak2: '#0f0f16', leg: '#33333d', eyeLight: true, tailLong: true},
    raptor: {v: 'owl', body: '#7c5a3a', belly: '#e4d3b4', wing: '#5f4328', wing2: '#6f4f30', cheek: '#ecdfc6', beak: '#e0a83d', leg: '#d0a24a'},
    waterfowl: {v: 'duck', body: '#9a8f78', belly: '#cabfa8', wing: '#6f6550', wing2: '#857a63', head: '#1f6d53', collar: '#f1efe6', beak: '#e0a83d', leg: '#e0a83d', eyeLight: true},
    'generic-bird': {v: 'perch', body: '#4a86c6', belly: '#f2c14e', wing: '#356aa0', wing2: '#4277b3', head: '#4a86c6', beak: '#e0862b', beak2: '#c96f1e', leg: '#c98a52'},
  };

  function eyeEl(cx, cy, r, light) {
    if (light) {
      return '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r + 1.4) + '" fill="#fff"/>' +
             '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r * 0.7) + '" fill="#20232a"/>';
    }
    return '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="#20232a"/>' +
           '<circle cx="' + (cx + r * 0.35) + '" cy="' + (cy - r * 0.4) + '" r="' + (r * 0.34) + '" fill="#fff"/>';
  }
  function footEl(x, fill, top) {
    top = top || 86;
    return '<g stroke="' + fill + '" stroke-width="3.4" stroke-linecap="round" fill="none">' +
      '<path d="M' + x + ',' + top + ' L' + x + ',' + (top + 19) + '"/>' +
      '<path d="M' + x + ',' + (top + 19) + ' l-6,6 M' + x + ',' + (top + 19) + ' l0,7 M' + x + ',' + (top + 19) + ' l6,6"/></g>';
  }
  function featherRow(x, y, n, step, rx, ry, fill) {
    var s = '';
    for (var i = 0; i < n; i++) s += '<ellipse cx="' + (x + i * step) + '" cy="' + y + '" rx="' + rx + '" ry="' + ry + '" fill="' + fill + '"/>';
    return s;
  }

  function drawPerch(o) {
    var w2 = o.wing2 || o.wing;
    var bl = o.longBeak ? 150 : 142;
    var s = '';
    s += '<polygon points="38,54 4,60 38,66" fill="' + o.wing + '"/>';
    s += '<polygon points="38,60 ' + (o.tailLong ? '2,82' : '10,80') + ' 40,72" fill="' + w2 + '"/>';
    s += '<ellipse cx="64" cy="62" rx="40" ry="33" fill="' + o.body + '"/>';
    s += '<ellipse cx="72" cy="74" rx="25" ry="19" fill="' + o.belly + '"/>';
    s += '<path d="M46,44 q34,-12 52,16 q-22,16 -52,6 Z" fill="' + o.wing + '"/>';
    s += featherRow(58, 60, 4, 11, 7, 8, w2);
    s += '<polygon points="30,66 6,72 34,70" fill="' + o.wing + '"/>';
    s += '<circle cx="96" cy="42" r="24" fill="' + o.head + '"/>';
    if (o.nape) s += '<polygon points="80,30 76,16 92,26" fill="' + o.nape + '"/>';
    if (o.crest) s += '<polygon points="92,22 104,1 116,24" fill="' + o.crest + '"/>';
    if (o.cheek) s += '<ellipse cx="99" cy="50" rx="12" ry="9" fill="' + o.cheek + '"/>';
    if (o.mask) s += '<ellipse cx="110" cy="45" rx="9" ry="6.5" fill="' + o.mask + '"/>';
    if (o.hook) {
      // hooked raptor beak (curves down at the tip)
      s += '<path d="M114,37 L138,40 Q146,42 142,49 Q138,45 132,46 L114,45 Z" fill="' + o.beak + '"/>';
      s += '<path d="M132,46 Q138,47 141,50 Q136,51 130,49 Z" fill="' + (o.beak2 || o.beak) + '"/>';
    } else {
      s += '<polygon points="116,38 ' + bl + ',43 116,45" fill="' + o.beak + '"/>';
      s += '<polygon points="116,45 ' + (bl - 6) + ',46 116,49" fill="' + (o.beak2 || o.beak) + '"/>';
    }
    s += eyeEl(103, 39, 4, o.eyeLight);
    s += footEl(60, o.leg) + footEl(78, o.leg);
    return s;
  }

  function drawHum(o) {
    var w2 = o.wing2 || o.wing, s = '';
    s += '<polygon points="46,58 14,50 46,62" fill="' + o.wing + '"/><polygon points="46,62 16,72 48,68" fill="' + w2 + '"/>';
    s += '<ellipse cx="70" cy="60" rx="24" ry="17" fill="' + o.body + '"/>';
    s += '<ellipse cx="74" cy="68" rx="15" ry="11" fill="' + o.belly + '"/>';
    s += '<path d="M64,50 q-10,-26 -34,-30 q8,26 34,42 Z" fill="' + o.wing + '" opacity="0.9"/>';
    s += '<circle cx="90" cy="50" r="15" fill="' + o.head + '"/>';
    s += '<path d="M96,56 q10,2 10,12 q-12,0 -16,-8 Z" fill="' + (o.gorget || '#d64d6a') + '"/>';
    s += '<polygon points="104,50 150,53 104,52" fill="' + o.beak + '"/>';
    s += eyeEl(94, 47, 3.4, true);
    s += '<path d="M70,76 l0,8 M78,77 l0,8" stroke="' + o.leg + '" stroke-width="2.4" stroke-linecap="round"/>';
    return s;
  }

  function drawOwl(o) {
    var w2 = o.wing2 || o.wing, s = '';
    s += '<path d="M78,116 q-42,-4 -42,-46 q0,-46 42,-46 q42,0 42,46 q0,42 -42,46 Z" fill="' + o.body + '"/>';
    s += '<path d="M40,58 q-10,32 6,50 q12,-4 14,-22 q-14,-12 -20,-28 Z" fill="' + o.wing + '"/>';
    s += '<path d="M116,58 q10,32 -6,50 q-12,-4 -14,-22 q14,-12 20,-28 Z" fill="' + o.wing + '"/>';
    s += featherRow(60, 92, 4, 12, 8, 9, w2) + featherRow(66, 106, 3, 12, 7, 8, w2);
    s += '<ellipse cx="78" cy="48" rx="34" ry="30" fill="' + (o.cheek || o.belly) + '"/>';
    s += '<polygon points="46,26 50,3 64,24" fill="' + o.wing + '"/><polygon points="110,26 106,3 92,24" fill="' + o.wing + '"/>';
    s += '<circle cx="64" cy="48" r="15" fill="#fff"/><circle cx="92" cy="48" r="15" fill="#fff"/>';
    s += '<circle cx="66" cy="49" r="8" fill="#20232a"/><circle cx="90" cy="49" r="8" fill="#20232a"/>';
    s += '<circle cx="69" cy="46" r="2.6" fill="#fff"/><circle cx="93" cy="46" r="2.6" fill="#fff"/>';
    s += '<polygon points="78,54 71,66 85,66" fill="' + o.beak + '"/>';
    s += footEl(68, o.leg, 100) + footEl(88, o.leg, 100);
    return s;
  }

  function drawDuck(o) {
    var w2 = o.wing2 || o.wing, s = '';
    s += '<polygon points="34,62 6,52 38,68" fill="' + o.wing + '"/>';
    s += '<ellipse cx="60" cy="74" rx="46" ry="26" fill="' + o.body + '"/>';
    s += '<ellipse cx="64" cy="82" rx="34" ry="15" fill="' + o.belly + '"/>';
    s += '<path d="M40,62 q34,-8 50,10 q-18,14 -50,6 Z" fill="' + o.wing + '"/>';
    s += featherRow(54, 74, 4, 11, 7, 8, w2);
    s += '<path d="M96,78 q0,-26 16,-34 q12,6 8,24 q-4,16 -20,22 Z" fill="' + o.head + '"/>';
    s += '<circle cx="114" cy="40" r="15" fill="' + o.head + '"/>';
    if (o.collar) s += '<path d="M101,54 q13,7 23,1" stroke="' + o.collar + '" stroke-width="3.5" fill="none"/>';
    s += '<ellipse cx="132" cy="42" rx="12" ry="6" fill="' + o.beak + '"/>';
    s += eyeEl(117, 37, 3.6, o.eyeLight);
    s += footEl(56, o.leg, 90) + footEl(72, o.leg, 90);
    return s;
  }

  /* Curated per-species colour overrides so common backyard species read as
     themselves even before the AI art exists. Anything not listed gets a
     deterministic per-species tint (below), so same-profile birds never look
     identical. Add species here freely. */
  var OVERRIDES = {
    'american-robin': {v: 'perch', body: '#6f5c4a', belly: '#d0552e', wing: '#5a4a3c', wing2: '#6f5c4a', head: '#3d3833', beak: '#f2b705', beak2: '#d99a00', leg: '#c98a52'},
    'dark-eyed-junco': {v: 'perch', body: '#5b5b64', belly: '#f2f1ec', wing: '#4a4a52', wing2: '#55555f', head: '#3f3f47', beak: '#e6b7b0', beak2: '#d3a29b', leg: '#caa06a'},
    'spotted-towhee': {v: 'perch', body: '#26262b', belly: '#a5482c', wing: '#1c1c20', wing2: '#33333a', head: '#202024', cheek: '#efe9dc', beak: '#333', beak2: '#222', leg: '#b9895a', tailLong: true},
    'black-capped-chickadee': {v: 'perch', body: '#cbc4b6', belly: '#f6f2ea', wing: '#3a3a40', wing2: '#55555c', head: '#23232a', cheek: '#f6f2ea', beak: '#20232a', beak2: '#111', leg: '#8a8a8a'},
    'northern-flicker': {v: 'perch', body: '#c2a679', belly: '#e8dcc0', wing: '#7a6a4e', wing2: '#96835f', head: '#a58a63', nape: '#d1462f', mask: '#8a5a4a', beak: '#3a3a3a', beak2: '#222', leg: '#8a7a5a', longBeak: true},
    'annas-hummingbird': {v: 'hum', body: '#2f9f7c', belly: '#e9e4d0', wing: '#1f7d63', wing2: '#2a9377', head: '#b0326a', gorget: '#c23a72', beak: '#242424', leg: '#242424'},
    'bald-eagle': {v: 'perch', body: '#3a2c22', belly: '#3a2c22', wing: '#2e231b', wing2: '#453529', head: '#f4f1ea', hook: true, beak: '#f2b705', beak2: '#d99a00', leg: '#f2b705'},
    'american-crow': {v: 'perch', body: '#1c1c22', belly: '#24242c', wing: '#141419', wing2: '#26262e', head: '#171720', beak: '#0f0f16', beak2: '#0a0a10', leg: '#22222a', eyeLight: true, tailLong: true},
    // Seabirds (v:'gull'). Terns get a black cap + long red bill; gulls a white
    // head + yellow bill. Wingtip shade (wing2) distinguishes species.
    'glaucous-winged-gull': {v: 'gull', body: '#f6f6f2', belly: '#ffffff', wing: '#b8c0c6', wing2: '#8b969e', head: '#f6f6f2', beak: '#e8b23a', beak2: '#d1462f', leg: '#e3a9a0', eyeLight: false},
    'ring-billed-gull': {v: 'gull', body: '#f6f6f2', belly: '#ffffff', wing: '#c2cacf', wing2: '#2b2b30', head: '#f6f6f2', beak: '#e8b23a', beak2: '#20232a', leg: '#e0b23a', eyeLight: false},
    'california-gull': {v: 'gull', body: '#f4f4ef', belly: '#ffffff', wing: '#aab3ba', wing2: '#2b2b30', head: '#f4f4ef', beak: '#e8b23a', beak2: '#d1462f', leg: '#c7c26a', eyeLight: false},
    'caspian-tern': {v: 'gull', body: '#f6f6f2', belly: '#ffffff', wing: '#c8d0d5', wing2: '#9aa4ab', head: '#f6f6f2', cap: '#20232a', beak: '#d34329', beakLong: true, leg: '#20232a', eyeLight: false},
    'common-tern': {v: 'gull', body: '#f6f6f2', belly: '#ffffff', wing: '#ccd4d9', wing2: '#9aa4ab', head: '#f6f6f2', cap: '#20232a', beak: '#e0862b', beak2: '#20232a', beakLong: true, leg: '#d34329', eyeLight: false},
  };

  function hexToHsl(hex) {
    var r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), h = 0, s = 0, l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [h, s * 100, l * 100];
  }
  function hslToHex(h, s, l) {
    s /= 100; l /= 100;
    var c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2, r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; } else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
    var to = function (v) { return ('0' + Math.round((v + m) * 255).toString(16)).slice(-2); };
    return '#' + to(r) + to(g) + to(b);
  }
  function tint(hex, dh, dl) {
    if (typeof hex !== 'string' || hex.charAt(0) !== '#' || hex.length !== 7) return hex;
    var c = hexToHsl(hex);
    return hslToHex((c[0] + dh + 360) % 360, c[1], Math.max(5, Math.min(95, c[2] + dl)));
  }
  function speciesShift(key) {
    var h = 2166136261;
    for (var i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
    h = h >>> 0;
    return {dh: (h % 49) - 24, dl: ((h >> 7) % 11) - 5};
  }

  // Seabird silhouette (gulls + terns): elongated white body, grey folded wing
  // with dark primary tips, longish neck, straight bill. Terns get a dark cap +
  // long red bill; gulls a white head + yellow bill with a red gonys spot.
  function drawGull(o) {
    var w2 = o.wing2 || o.wing, bl = o.beakLong ? 150 : 138, s = '';
    s += '<polygon points="34,56 6,62 34,64" fill="' + w2 + '"/>';
    s += '<ellipse cx="60" cy="62" rx="42" ry="25" fill="' + o.body + '"/>';
    s += '<ellipse cx="66" cy="70" rx="30" ry="15" fill="' + o.belly + '"/>';
    s += '<path d="M40,50 q36,-8 56,10 q-22,14 -56,6 Z" fill="' + o.wing + '"/>';
    s += '<polygon points="30,56 4,60 34,62" fill="' + w2 + '"/>';
    s += '<path d="M92,66 q6,-24 20,-28 q10,8 4,22 q-6,12 -20,16 Z" fill="' + o.head + '"/>';
    s += '<circle cx="108" cy="40" r="15" fill="' + o.head + '"/>';
    if (o.cap) s += '<path d="M94,34 Q108,20 122,36 Q108,30 94,40 Z" fill="' + o.cap + '"/>';
    s += '<polygon points="120,38 ' + bl + ',41 120,45" fill="' + o.beak + '"/>';
    if (o.beak2 && !o.beakLong) s += '<circle cx="' + (bl - 4) + '" cy="43.5" r="2.4" fill="' + o.beak2 + '"/>';
    s += eyeEl(110, 37, 3.3, o.eyeLight);
    s += footEl(62, o.leg, 88) + footEl(76, o.leg, 88);
    return s;
  }

  function fallbackSvg(profile, speciesKey) {
    var base = STYLES[profile] || STYLES['generic-bird'];
    var ov = speciesKey && OVERRIDES[speciesKey];
    var o = {}, k;
    for (k in base) o[k] = base[k];
    if (ov) {
      for (k in ov) o[k] = ov[k]; // curated colours: use as-is
    } else if (speciesKey) {
      var sh = speciesShift(speciesKey); // unknown species: deterministic tint
      for (k in o) o[k] = tint(o[k], sh.dh, sh.dl);
    }
    var inner =
      o.v === 'owl' ? drawOwl(o)
        : o.v === 'hum' ? drawHum(o)
        : o.v === 'duck' ? drawDuck(o)
        : o.v === 'gull' ? drawGull(o)
        : drawPerch(o);
    return (
      '<svg viewBox="0 0 156 122" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">' +
      inner +
      '</svg>'
    );
  }

  /* ---- keyframes per movement style (subtle) ------------------------------ */
  function keyframesFor(style, facing) {
    var flip = facing === 'left' ? -1 : 1;
    switch (style) {
      case 'hop':
        return [
          {transform: 'scaleX(' + flip + ') translateY(0)'},
          {transform: 'scaleX(' + flip + ') translateY(-9%)', offset: 0.25},
          {transform: 'scaleX(' + flip + ') translateY(0)', offset: 0.5},
          {transform: 'scaleX(' + flip + ') translateY(0)'},
        ];
      case 'peck':
        return [
          {transform: 'scaleX(' + flip + ') rotate(0deg)'},
          {transform: 'scaleX(' + flip + ') rotate(9deg)', offset: 0.15},
          {transform: 'scaleX(' + flip + ') rotate(0deg)', offset: 0.3},
          {transform: 'scaleX(' + flip + ') rotate(0deg)'},
        ];
      case 'hover':
        return [
          {transform: 'scaleX(' + flip + ') translateY(0)'},
          {transform: 'scaleX(' + flip + ') translateY(-4%)', offset: 0.5},
          {transform: 'scaleX(' + flip + ') translateY(0)'},
        ];
      case 'cling':
        return [
          {transform: 'scaleX(' + flip + ') rotate(-2deg)'},
          {transform: 'scaleX(' + flip + ') rotate(2deg) translateY(-2%)', offset: 0.5},
          {transform: 'scaleX(' + flip + ') rotate(-2deg)'},
        ];
      case 'glide':
      case 'perch':
      case 'bob':
      default:
        return [
          {transform: 'scaleX(' + flip + ') translateY(0) rotate(0deg)'},
          {transform: 'scaleX(' + flip + ') translateY(-3%) rotate(-1.5deg)', offset: 0.5},
          {transform: 'scaleX(' + flip + ') translateY(0) rotate(0deg)'},
        ];
    }
  }

  /* period (seconds) for the idle motion loop */
  function periodFor(style) {
    if (style === 'hover') return 0.9;
    if (style === 'hop') return 3.4;
    if (style === 'peck') return 5;
    if (style === 'cling') return 4;
    return 4.5; // bob / perch / glide
  }

  var animations = [];

  function buildBird(item, pos) {
    var el = document.createElement('div');
    el.className = 'bird-bg-item';
    el.style.left = pos.x + '%';
    el.style.top = pos.y + '%';
    el.style.width = 'min(' + pos.w.toFixed(2) + 'vw, 11rem)'; // cap on huge screens
    // Anchor by the feet baseline (fraction of image height where the feet are)
    // so every bird's feet land on the same line regardless of image padding.
    var baseline = typeof pos.baseline === 'number' ? pos.baseline : 0.9;
    // +3px sinks the feet slightly INTO the horizon line so birds never float.
    el.style.setProperty('--anchor-y', 'calc(' + (-baseline * 100).toFixed(1) + '% + 3px)');
    // Nearer-the-ground birds render in front; higher/perched ones behind.
    el.style.zIndex = String(Math.round(pos.y));
    el.style.opacity = '0';

    var inner = document.createElement('div');
    inner.className = 'bird-bg-inner';

    // Facing is applied ONCE, here, on a static wrapper. The idle animation lives
    // on .bird-bg-inner and no longer flips, so left-facing birds aren't double-flipped.
    var flip = document.createElement('div');
    flip.className = 'bird-bg-flip';
    if (item.facing === 'left') flip.style.transform = 'scaleX(-1)';

    if (item.assetUrl) {
      var img = document.createElement('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.alt = '';
      img.src = item.assetUrl;
      // If the asset 404s while it's still generating, fall back to a silhouette.
      img.onerror = function () {
        flip.innerHTML = fallbackSvg(item.fallbackProfile, item.speciesKey);
      };
      flip.appendChild(img);
    } else {
      flip.innerHTML = fallbackSvg(item.fallbackProfile, item.speciesKey);
    }

    inner.appendChild(flip);
    el.appendChild(inner);

    // Hover label: common name + scientific name.
    var name = document.createElement('span');
    name.className = 'bird-bg-name';
    var b = document.createElement('b');
    b.textContent = item.commonName;
    name.appendChild(b);
    if (pos.sci) {
      var em = document.createElement('i');
      em.textContent = pos.sci;
      name.appendChild(em);
    }
    el.appendChild(name);

    // Click / keyboard → detail modal.
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-label', item.commonName + ' — open details');
    el.addEventListener('click', function () { openModal(item, pos.sci); });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openModal(item, pos.sci); }
    });

    if (DEBUG) {
      var tag = document.createElement('span');
      tag.className = 'bird-bg-debug';
      tag.textContent = item.commonName + ' · ' + item.zone + ' · ' + item.movementStyle;
      el.appendChild(tag);
      el.style.outline = '1px dashed rgba(0,0,0,0.4)';
    }

    return el;
  }

  /* ---- detail modal (large illustration + Wikipedia summary) ------------- */
  var modalEl = null, lastFocus = null, wikiCache = {};

  function ensureModal() {
    if (modalEl) return modalEl;
    var m = document.createElement('div');
    m.className = 'bird-modal';
    m.hidden = true;
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.innerHTML =
      '<div class="bird-modal-overlay"></div>' +
      '<div class="bird-modal-card">' +
      '<button class="bird-modal-close" aria-label="Close">&times;</button>' +
      '<div class="bird-modal-media"></div>' +
      '<div class="bird-modal-body">' +
      '<h2 class="bird-modal-name"></h2>' +
      '<p class="bird-modal-sci"></p>' +
      '<p class="bird-modal-text"></p>' +
      '<a class="bird-modal-link" target="_blank" rel="noopener" hidden>Read more on Wikipedia →</a>' +
      '<p class="bird-modal-cite">Summary from Wikipedia (CC BY-SA)</p>' +
      '</div></div>';
    document.body.appendChild(m);
    m.querySelector('.bird-modal-overlay').addEventListener('click', closeModal);
    m.querySelector('.bird-modal-close').addEventListener('click', closeModal);
    document.addEventListener('keydown', function (e) {
      if (!m.hidden && e.key === 'Escape') closeModal();
    });
    modalEl = m;
    return m;
  }

  function closeModal() {
    if (!modalEl || modalEl.hidden) return;
    modalEl.hidden = true;
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  function wikiFetch(title) {
    var url = 'https://en.wikipedia.org/api/rest_v1/page/summary/' +
      encodeURIComponent(title.replace(/ /g, '_'));
    return fetch(url, {headers: {accept: 'application/json'}})
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }

  function loadWiki(key, common, sci) {
    if (wikiCache[key]) return Promise.resolve(wikiCache[key]);
    return wikiFetch(common)
      .then(function (d) {
        if (d && d.extract && d.type !== 'disambiguation') return d;
        return sci ? wikiFetch(sci) : null;
      })
      .then(function (d) {
        var res = d && d.extract
          ? {extract: d.extract, url: d.content_urls && d.content_urls.desktop && d.content_urls.desktop.page}
          : null;
        wikiCache[key] = res;
        return res;
      });
  }

  var INFO_HTML =
    '<p>A microphone in the garden listens around the clock. Every call it hears is ' +
    'identified by species using <a href="https://github.com/Nachtzuster/BirdNET-Pi" target="_blank" ' +
    'rel="noopener">BirdNET-Pi</a>, an open-source acoustic bird classifier.</p>' +
    '<p>So the birds on this page aren’t decoration — they’re a live representation of what has ' +
    'actually been heard nearby over the last 24 hours. The more often a species is detected, the more of ' +
    'them appear. Click any bird for a larger illustration and a short description.</p>';

  function openInfoModal() {
    var m = ensureModal();
    lastFocus = document.activeElement;
    m.querySelector('.bird-modal-card').classList.add('bird-modal-card--info');
    var media = m.querySelector('.bird-modal-media');
    media.hidden = false;
    media.innerHTML = '';
    var img = document.createElement('img');
    img.src = '/images/background.jpg';
    img.alt = 'The garden where the microphone listens for birds';
    img.onerror = function () { media.hidden = true; }; // graceful if not added yet
    media.appendChild(img);
    m.querySelector('.bird-modal-name').textContent = 'These birds are real';
    m.querySelector('.bird-modal-sci').textContent = '';
    m.querySelector('.bird-modal-text').innerHTML = INFO_HTML;
    m.querySelector('.bird-modal-link').hidden = true;
    m.querySelector('.bird-modal-cite').hidden = true;
    m.hidden = false;
    document.body.style.overflow = 'hidden';
    m.querySelector('.bird-modal-close').focus();
  }

  function openModal(item, sci) {
    var m = ensureModal();
    lastFocus = document.activeElement;
    // reset from any previous info-modal state
    m.querySelector('.bird-modal-card').classList.remove('bird-modal-card--info');
    m.querySelector('.bird-modal-cite').hidden = false;
    var media = m.querySelector('.bird-modal-media');
    media.hidden = false;
    media.innerHTML = '';
    if (item.assetUrl) {
      var img = document.createElement('img');
      img.src = item.assetUrl;
      img.alt = item.commonName;
      media.appendChild(img);
    } else {
      media.innerHTML = fallbackSvg(item.fallbackProfile, item.speciesKey);
    }
    m.querySelector('.bird-modal-name').textContent = item.commonName;
    m.querySelector('.bird-modal-sci').textContent = sci || '';
    var textEl = m.querySelector('.bird-modal-text');
    var linkEl = m.querySelector('.bird-modal-link');
    textEl.textContent = 'Loading…';
    linkEl.hidden = true;
    m.hidden = false;
    document.body.style.overflow = 'hidden';
    m.querySelector('.bird-modal-close').focus();

    loadWiki(item.speciesKey, item.commonName, sci).then(function (data) {
      if (m.hidden) return; // closed before it loaded
      if (!data) { textEl.textContent = 'No description available.'; return; }
      textEl.textContent = data.extract;
      if (data.url) { linkEl.href = data.url; linkEl.hidden = false; }
    });
  }

  function animateBird(el, item) {
    var delayMs = reduceMotion ? 0 : (el._delay || 0);
    // Fade / enter. NOT added to the pausable list, and opacity is written as an
    // inline style on finish — so tab switches / scrolling can never re-hide a bird.
    var enter = el.animate([{opacity: 0}, {opacity: item.opacity}], {
      duration: reduceMotion ? 900 : 450,
      delay: delayMs,
      fill: 'forwards',
      easing: 'ease-out',
    });
    enter.onfinish = function () { el.style.opacity = item.opacity; };
    if (reduceMotion) return; // static composition beyond the gentle fade-in

    var inner = el.querySelector('.bird-bg-inner');
    // No facing here — the wrapper handles flipping; the animation is pure motion.
    // Only these infinite transform loops are pausable (pure motion, never opacity).
    var idle = inner.animate(keyframesFor(item.movementStyle), {
      duration: periodFor(item.movementStyle) * 1000,
      delay: delayMs,
      iterations: Infinity,
      easing: 'ease-in-out',
    });
    animations.push(idle);
  }

  function pauseAll() {
    animations.forEach(function (a) {
      try { a.pause(); } catch (e) {}
    });
  }
  function resumeAll() {
    animations.forEach(function (a) {
      try { if (a.playState !== 'finished') a.play(); } catch (e) {}
    });
  }

  function render(manifest) {
    if (!manifest || !manifest.scene || !manifest.scene.length) return;
    var items = manifest.scene.slice(0, MAX_BIRDS); // hard visible cap (data-max)

    // Scientific names and feet baselines live on manifest.birds.
    var sciByKey = {}, baseByKey = {};
    (manifest.birds || []).forEach(function (b) {
      if (b.scientificName) sciByKey[b.speciesKey] = b.scientificName;
      if (typeof b.baseline === 'number') baseByKey[b.speciesKey] = b.baseline;
    });

    // One bird per species (deduplicate defensively — older manifests may carry
    // several scene items for one species). Shuffle so the order differs on
    // every render, then cap.
    var seen = {};
    var expanded = [];
    items.forEach(function (it) {
      if (seen[it.speciesKey]) return;
      seen[it.speciesKey] = 1;
      expanded.push(it);
    });
    shuffle(expanded);
    expanded = expanded.slice(0, MAX_BIRDS);

    // Split: only small birds perch in the tree (capped); everyone else lines
    // the horizon, evenly spread.
    var treeItems = [], horizonItems = [];
    expanded.forEach(function (it) {
      if (TREE_PROFILES[it.fallbackProfile] && treeItems.length < MAX_TREE) treeItems.push(it);
      else horizonItems.push(it);
    });

    var placed = [];
    treeItems.forEach(function (it, i) {
      var p = treePlace(it, i, treeItems.length);
      it.facing = p.facing;
      placed.push({item: it, x: p.x, y: p.y, w: sizeFor(it), onHorizon: false});
    });
    horizonItems.forEach(function (it, i) {
      var p = horizonPlace(i, horizonItems.length);
      it.facing = p.facing;
      placed.push({item: it, x: p.x, y: p.y, w: sizeFor(it) * HORIZON_SCALE, onHorizon: true});
    });

    resolveOverlaps(placed);
    clampToBand(placed);   // keep whole birds inside the band (x always; y off the horizon)
    resolveOverlaps(placed); // re-separate anything the clamp pushed together
    // Re-flatten the horizon after overlap resolution so feet stay on one line.
    placed.forEach(function (p) { if (p.onHorizon) p.y = GROUND; });

    var frag = document.createDocumentFragment();
    placed.forEach(function (p) {
      var el = buildBird(p.item, {
        x: Math.round(p.x * 100) / 100,
        y: Math.round(p.y * 100) / 100,
        w: p.w,
        sci: sciByKey[p.item.speciesKey],
        baseline: baseByKey[p.item.speciesKey],
      });
      el._item = p.item;
      frag.appendChild(el);
    });
    // Quick one-at-a-time entrance: the whole flock lands within ~1.5s.
    var els = frag.querySelectorAll('.bird-bg-item');
    var step = Math.min(150, 1500 / Math.max(1, els.length));
    els.forEach(function (el, i) { el._delay = Math.round(i * step); });
    root.appendChild(frag);
    // Animate after paint to avoid competing with critical rendering.
    (window.requestIdleCallback || window.requestAnimationFrame)(function () {
      root.querySelectorAll('.bird-bg-item').forEach(function (el) {
        animateBird(el, el._item);
      });
    });

    // Pause the idle motion loops when the tab is hidden (saves work; never
    // affects visibility — entrance fades aren't in the pausable list).
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) pauseAll();
      else if (birdsOn) resumeAll();
    });
  }

  // Restore an opt-in made earlier in this browsing session (and honour the
  // debug flag), once the browser is idle so it never competes with first paint.
  function start() {
    if (DEBUG || storedPreference()) setBirds(true, false);
  }
  if (window.requestIdleCallback) window.requestIdleCallback(start, {timeout: 2500});
  else window.addEventListener('load', start);
})();
