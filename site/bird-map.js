/*
 * Where a bird is through the year: the words, and the map.
 *
 * The map is cut paper: a pale land on the site's sky, with the bird's range laid on it in
 * three flat tints. Each bird's image holds 48 small grids, one per quarter of a month; a
 * brighter square means the bird is met there more often. The edges are worked out here, so
 * they are smooth at any size, and the land's own coastline trims them.
 *
 * Exposes window.BirdMap = {read, story, facts, view}. read() fetches a bird's grids,
 * story() and facts() turn numbers into plain sentences (no page needed, so they are tested
 * in Node), and view() draws.
 */
(() => {
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const WEEKS = 48;
  const wrap = (w) => ((w % WEEKS) + WEEKS) % WEEKS;

  /** "2026-12-23" → 0..47, a quarter of a month each. */
  const weekOf = (ymd) => (Number(ymd.slice(5, 7)) - 1) * 4 + Math.min(3, Math.floor((Number(ymd.slice(8, 10)) - 1) / 7.6));
  const weekName = (w) => `${['early', 'mid', 'mid', 'late'][wrap(w) % 4]} ${MONTHS[Math.floor(wrap(w) / 4)]}`;
  const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

  // ---- the words -----------------------------------------------------------------

  /** Names that already look plural, or that people say in the singular for many. */
  function many(name) {
    if (/(goose)$/i.test(name)) return name.replace(/goose$/i, (g) => (g[0] === 'G' ? 'Geese' : 'geese'));
    if (/(grouse|snipe)$/i.test(name)) return name;
    if (/(s|x|z|ch|sh)$/i.test(name)) return `${name}es`;
    if (/[^aeiou]y$/i.test(name)) return `${name.slice(0, -1)}ies`;
    return `${name}s`;
  }

  /** Runs of weeks (round the end of the year) when the bird is about, short gaps closed. */
  function seasons(curve) {
    const peak = Math.max(...curve);
    const on = curve.map((v) => v >= Math.max(0.2, peak * 0.4));
    if (on.every(Boolean)) return [{from: 0, to: WEEKS - 1, all: true}];
    if (!on.some(Boolean)) return [];
    const first = on.findIndex((v, i) => v && !on[wrap(i - 1)]);
    const runs = [];
    for (let i = 0; i < WEEKS; i++) {
      const w = wrap(first + i);
      if (!on[w]) continue;
      const last = runs[runs.length - 1];
      if (last && first + i - last.end <= 3) last.end = first + i;
      else runs.push({start: first + i, end: first + i});
    }
    // The gap between the last run and the first is short too, sometimes.
    if (runs.length > 1 && runs[0].start + WEEKS - runs[runs.length - 1].end <= 3) runs[0].start = runs.pop().start - WEEKS;
    const kept = runs.filter((r) => r.end - r.start >= 1);
    if (kept.length === 1 && kept[0].end - kept[0].start >= 43) return [{from: 0, to: WEEKS - 1, all: true}];
    return kept.map((r) => ({from: wrap(r.start), to: wrap(r.end), length: r.end - r.start + 1}));
  }

  const inside = (run, w) => run.all || wrap(w - run.from) < run.length;

  /** How far the middle of the birds' range moves in a year, in degrees of latitude. */
  function journey(track) {
    const lats = track.filter(Boolean).map((t) => t[2]);
    return lats.length < WEEKS / 2 ? 0 : Math.max(...lats) - Math.min(...lats);
  }

  /** Where in the year's journey the birds are in a given week, or null for birds that stay put. */
  function stage(track, w) {
    const far = journey(track);
    if (far < 7) return null;
    const lat = (i) => track[wrap(i)]?.[2] ?? null;
    const now = lat(w), before = lat(w - 2), after = lat(w + 2);
    if (now === null || before === null || after === null) return null;
    const lats = track.filter(Boolean).map((t) => t[2]);
    const share = (now - Math.min(...lats)) / far;
    const pace = (after - before) / far;
    if (pace > 0.1) return {key: 'north', text: 'Heading north'};
    if (pace < -0.1) return {key: 'south', text: 'Heading south'};
    if (share > 0.7) return {key: 'summer', text: 'In their summer home'};
    if (share < 0.3) return {key: 'winter', text: 'In their winter home'};
    return null;
  }

  /**
   * @param {{name: string, house: string, map: any, curve: number[] | null, week: number}} o
   *   curve: how likely the bird is in the house's own square, week by week
   */
  function story({name, house, map, curve, week}) {
    const them = many(name);
    const places = (w) => map.where[wrap(w)].map((i) => map.regions[i]);
    const spots = places(week);
    const nowhere = spots.length ? `Right now, look for them in ${list(spots)}.` : '';
    const travels = stageAnywhere(map.track);
    const now = stage(map.track, week);
    if (!curve) return {title: 'Where they are now', text: nowhere, stage: now, travels, here: null};
    const runs = seasons(curve);
    const peak = Math.max(...curve);
    let title, text, here = null;
    if (peak < 0.2 || !runs.length) {
      title = 'A rare visitor';
      text = `${them} are not often found around ${house}. ${nowhere}`;
    } else if (runs[0].all) {
      here = true;
      title = 'Here all year';
      text = travels
        ? `There are ${them} around ${house} in every season, though many others travel. Slide along the months to see them go.`
        : `${them} live around ${house} all year round.`;
    } else if (!travels || /\bowl\b/i.test(name)) {
      // A bird that does not travel has not left: it is only quieter, or harder to find.
      const best = [...runs].sort((a, b) => b.length - a.length)[0];
      here = Boolean(runs.find((r) => inside(r, week)));
      title = here ? 'A good time to find them' : 'Harder to find just now';
      text = `The best time to find ${them} around ${house} is from ${weekName(best.from)} to ${weekName(best.to)}.`;
    } else {
      const current = runs.find((r) => inside(r, week));
      const next = [...runs].sort((a, b) => wrap(a.from - week) - wrap(b.from - week))[0];
      here = Boolean(current);
      if (current) {
        const sofar = wrap(week - current.from), left = wrap(current.to - week);
        title = left <= 2 ? 'Leaving soon' : sofar <= 2 ? 'Just arriving' : 'Here now';
        text = left <= 2 ? `Most ${them} will have left ${house} by ${weekName(current.to + 1)}.`
          : `${sofar <= 2 ? `${them} are just coming back to ${house}` : `This is the season for ${them} around ${house}`}. They usually stay until ${weekName(current.to)}.`;
        if (runs.length > 1 && left > 2) text += ` They pass through again from ${weekName(runs.find((r) => r !== current).from)}.`;
      } else {
        title = wrap(next.from - week) <= 3 ? 'Back very soon' : 'Away for now';
        const few = curve[wrap(week)] >= 0.1;
        text = few ? `Only a few are around ${house} at this time of year. ${nowhere} More arrive in ${weekName(next.from)}.` : `${nowhere} Expect them back around ${house} in ${weekName(next.from)}.`;
        if (few && title === 'Away for now') title = 'Mostly away for now';
      }
    }
    return {title, text: text.trim(), stage: now, travels, here};
  }
  const stageAnywhere = (track) => journey(track) >= 7;

  /** One line for whichever week the reader has moved to. */
  function weekLine({name, map, week}) {
    const spots = map.where[wrap(week)].map((i) => map.regions[i]);
    const s = stage(map.track, week);
    if (!spots.length) return `Few ${many(name)} are reported at this time of year.`;
    return `${s ? `${s.text}: ` : ''}${s ? list(spots) : `${list(spots).charAt(0).toUpperCase()}${list(spots).slice(1)}`}.`;
  }

  const HEAVY = [
    ['a loonie', 6.3], ['two loonies', 12.6], ['three loonies', 18.8], ['an AA battery', 23], ['a golf ball', 46], ['a tennis ball', 58], ['two golf balls', 92], ['a baseball', 145],
    ['a hockey puck', 165], ['two baseballs', 290], ['a can of soup', 350], ['a loaf of bread', 675], ['a litre of milk', 1030], ['two litres of milk', 2060],
    ['three litres of milk', 3090], ['a house cat', 4500], ['a bowling ball', 6400], ['two house cats', 9000], ['a car tire', 11000],
  ];
  /** "About as heavy as a golf ball", when something familiar is close enough. */
  function heavyAs(grams) {
    if (grams < 5) { const n = Math.max(1, Math.round(grams / 2.35)); return n === 1 ? 'about as heavy as a penny' : `about as heavy as ${n === 2 ? 'two' : 'three'} pennies`; }
    const off = (g) => Math.abs(Math.log(g / grams));
    const best = [...HEAVY].sort((a, b) => off(a[1]) - off(b[1]))[0];
    return off(best[1]) < 0.27 ? `about as heavy as ${best[0]}` : null;
  }
  const weight = (g) => (g < 10 ? `${Math.round(g * 10) / 10} grams` : g < 100 ? `${Math.round(g)} grams` : g < 1000 ? `${Math.round(g / 10) * 10} grams` : `${Math.round(g / 100) / 10} ${Math.round(g / 100) === 10 ? 'kilogram' : 'kilograms'}`);

  const FOOD = {insects: 'insects and other tiny creatures', animals: 'small animals', reptiles: 'frogs and reptiles', fish: 'fish', carrion: 'leftovers and carrion', fruit: 'fruit and berries', nectar: 'nectar', seeds: 'seeds', plants: 'leaves and plants'};
  const FOOD_SHORT = {insects: 'Insects', animals: 'Small animals', reptiles: 'Frogs and reptiles', fish: 'Fish', carrion: 'Leftovers', fruit: 'Fruit', nectar: 'Nectar', seeds: 'Seeds', plants: 'Plants'};

  function howMuch(p) {
    const n = Math.abs(p);
    if (p < 0) return `down ${n >= 70 ? 'by more than two thirds' : n >= 57 ? 'by nearly two thirds' : n >= 43 ? 'by about half' : n >= 28 ? 'by about a third' : n >= 18 ? 'by about a fifth' : 'a little'}`;
    return n >= 215 ? 'more than tripled' : n >= 160 ? 'nearly tripled' : n >= 85 ? 'about doubled' : `up ${n >= 35 ? 'by about half' : n >= 18 ? 'by about a quarter' : 'a little'}`;
  }
  const RISK = {'near threatened': 'Close to being at risk worldwide', vulnerable: 'At risk worldwide', endangered: 'Endangered worldwide', 'critically endangered': 'Close to extinction worldwide'};

  /**
   * Short facts, each {label, value, note}.
   * @param {any} atlas @param {number | undefined} lengthCm
   */
  function facts(atlas, lengthCm) {
    const out = [];
    if (lengthCm) out.push({label: 'long, bill to tail', value: `${Math.round(lengthCm)} cm`});
    if (atlas?.grams) out.push({label: heavyAs(atlas.grams) ?? 'in weight', value: weight(atlas.grams)});
    const diet = atlas?.diet ?? [];
    if (diet.length) {
      const [first, second] = diet;
      if (first[1] <= 40 && diet.length >= 4) out.push({value: 'All sorts', label: `to eat, from ${FOOD[first[0]]} to ${FOOD[diet[2][0]]}`});
      else out.push({value: FOOD_SHORT[first[0]], label: first[0] === 'insects' && (first[1] >= 85 || !second) ? 'and other tiny creatures to eat' : first[1] >= 85 || !second ? 'and little else to eat' : first[1] >= second[1] + 20 ? `mostly, with some ${FOOD[second[0]]}` : `and ${FOOD[second[0]]} to eat`});
    }
    const p = atlas?.population;
    if (p && p.direction !== 'unclear') {
      out.push({value: p.direction === 'up' ? 'Growing' : p.direction === 'down' ? 'Fewer now' : 'Holding steady',
label: p.percent >= 2000 ? `hardly any ${p.where} in ${p.since}, now a common sight` : p.direction === 'steady' ? `about as many ${p.where} as in ${p.since}` : `${howMuch(p.percent)} ${p.where} since ${p.since}`});
    }
    if (RISK[atlas?.iucn]) out.push({value: RISK[atlas.iucn].split(' worldwide')[0], label: 'worldwide'});
    return out;
  }

  // ---- the grids -----------------------------------------------------------------

  /** Fetch a bird's image and unpack it: weeks × (width × height) of 0..levels. */
  async function read(map) {
    const img = new Image();
    img.decoding = 'async';
    img.src = map.url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext('2d', {willReadFrequently: true});
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    const size = map.width * map.height;
    const grids = new Uint8Array(size * map.weeks);
    for (let w = 0; w < map.weeks; w++) {
      const ox = (w % map.columns) * map.width, oy = Math.floor(w / map.columns) * map.height;
      for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) grids[w * size + y * map.width + x] = px[((oy + y) * c.width + ox + x) * 4];
    }
    return grids;
  }

  /** How likely the bird is at a house, week by week, 0..1. */
  function curveAt(map, grids, square) {
    if (!square) return null;
    const at = square[1] * map.width + square[0];
    return Array.from({length: map.weeks}, (_, w) => grids[w * map.width * map.height + at] / 255);
  }

  // ---- the drawing ---------------------------------------------------------------

  let landOnce = null;
  const land = (url) => (landOnce ??= fetch(url).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json(); }).catch((e) => { landOnce = null; throw e; }));

  const TINTS = [[255, 214, 138], [255, 176, 74], [240, 128, 38]];
  const STEPS = [0.16, 0.42, 0.7];
  const LAND = '#fdf6e3', LAKE = '#c5e6f8';

  /** The part of the map worth showing: everywhere this bird goes in the year, and the house. */
  function frame(map, grids, square, aspect) {
    let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
    const n = map.width * map.height;
    const take = (x, y) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
    for (let i = 0; i < n; i++) {
      for (let w = 0; w < map.weeks; w += 3) if (grids[w * n + i] >= 90) { take(i % map.width, Math.floor(i / map.width)); break; }
    }
    if (square) take(square[0], square[1]);
    if (x1 < 0) { x0 = 30; x1 = 110; y0 = 20; y1 = 110; }
    let w = Math.max(34, (x1 - x0 + 1) * 1.12 + 4), h = Math.max(34, (y1 - y0 + 1) * 1.08 + 4);
    if (w / h > aspect) h = w / aspect; else w = h * aspect;
    let x = (x0 + x1 + 1 - w) / 2, y = (y0 + y1 + 1 - h) / 2;
    if (w < map.width) x = Math.min(Math.max(x, 0), map.width - w);
    if (h < map.height) y = Math.min(Math.max(y, 0), map.height - h);
    return {x, y, w, h};
  }

  /**
   * @param {{map: any, grids: Uint8Array, square: number[] | null, landUrl: string, aspect: number}} o
   * @returns {{canvas: HTMLCanvasElement, draw: (week: number) => void, place: (km: number[]) => {left: number, top: number}, square: {left: number, top: number} | null, ready: Promise<void>, names: () => {name: string, left: number, top: number}[]}}
   */
  function view({map, grids, square, landUrl, aspect}) {
    const canvas = document.createElement('canvas');
    const box = frame(map, grids, square, aspect);
    const n = map.width * map.height;
    // Work the tints out on a small canvas and enlarge it: the edges stay soft and a phone keeps up.
    const small = document.createElement('canvas');
    small.width = 300;
    small.height = Math.round(300 / aspect);
    const sg = small.getContext('2d');
    const image = sg.createImageData(small.width, small.height);
    const share = (km) => ({left: ((km[0] - map.x0) / map.cell - box.x) / box.w, top: ((map.y0 - km[1]) / map.cell - box.y) / box.h});
    let paths = null, names = [], last = 0;

    const ready = land(landUrl).then((data) => {
      const make = (rings) => {
        const p = new Path2D();
        for (const r of rings) { p.moveTo(r[0], -r[1]); for (let i = 2; i < r.length; i += 2) p.lineTo(r[i], -r[i + 1]); p.closePath(); }
        return p;
      };
      paths = {land: make(data.land), lakes: make(data.lakes)};
      names = data.names;
      draw(last);
    });

    function draw(week) {
      last = week;
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (!width || !paths) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(width * dpr)) { canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr); }
      const g = canvas.getContext('2d');
      const a = Math.floor(week), t = week - a, A = wrap(a) * n, B = wrap(a + 1) * n;
      // Blend the two nearest weeks, then read between the squares.
      const W = map.width, H = map.height, out = image.data;
      const cell = (x, y) => { if (x < 0 || y < 0 || x >= W || y >= H) return 0; const i = y * W + x; return grids[A + i] * (1 - t) + grids[B + i] * t; };
      let k = 0;
      for (let py = 0; py < small.height; py++) {
        const fy = box.y + ((py + 0.5) / small.height) * box.h - 0.5, y = Math.floor(fy), v = fy - y;
        for (let px = 0; px < small.width; px++, k += 4) {
          const fx = box.x + ((px + 0.5) / small.width) * box.w - 0.5, x = Math.floor(fx), u = fx - x;
          const val = ((cell(x, y) * (1 - u) + cell(x + 1, y) * u) * (1 - v) + (cell(x, y + 1) * (1 - u) + cell(x + 1, y + 1) * u) * v) / 255;
          let r = TINTS[0][0], gr = TINTS[0][1], b = TINTS[0][2], alpha = 0;
          for (let s = 0; s < 3; s++) {
            const e = Math.min(1, Math.max(0, (val - STEPS[s]) / 0.035 + 0.5));
            if (!e) break;
            if (s === 0) alpha = e;
            else { r += (TINTS[s][0] - r) * e; gr += (TINTS[s][1] - gr) * e; b += (TINTS[s][2] - b) * e; }
          }
          out[k] = r; out[k + 1] = gr; out[k + 2] = b; out[k + 3] = alpha * 255;
        }
      }
      sg.putImageData(image, 0, 0);

      const sx = canvas.width / (box.w * map.cell);
      const toKm = () => g.setTransform(sx, 0, 0, sx, -(map.x0 + box.x * map.cell) * sx, (map.y0 - box.y * map.cell) * sx);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.save();
      toKm();
      g.shadowColor = 'rgba(22, 35, 58, 0.18)';
      g.shadowBlur = 5 * dpr;
      g.shadowOffsetY = 3 * dpr;
      g.fillStyle = LAND;
      g.fill(paths.land, 'evenodd');
      g.shadowColor = 'transparent';
      g.clip(paths.land, 'evenodd');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.imageSmoothingQuality = 'high';
      g.drawImage(small, 0, 0, canvas.width, canvas.height);
      toKm();
      g.fillStyle = LAKE;
      g.fill(paths.lakes, 'evenodd');
      g.restore();
    }

    return {canvas, draw, ready, place: share,
      square: square ? {left: (square[0] + 0.5 - box.x) / box.w, top: (square[1] + 0.5 - box.y) / box.h} : null,
      names: () => names.map(([name, x, y]) => ({name, ...share([x, y])})).filter((p) => p.left > 0.12 && p.left < 0.88 && p.top > 0.05 && p.top < 0.95)};
  }

  globalThis.BirdMap = {read, curveAt, story, weekLine, facts, stage, journey, seasons, weekOf, weekName, many, view};
})();
