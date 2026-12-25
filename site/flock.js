/* birdnet-flock — reads the collector's static feeds and draws the pages.
   No framework, no build step. Routes:
     /                       all the houses
     /<house>                today at one house
     /<house>/<yyyy-mm-dd>   an earlier day
     /<house>/bird/<slug>    one bird
*/
(() => {
  'use strict';

  const FEEDS = (document.querySelector('meta[name="flock-feeds"]')?.content || '/bird-feeds').replace(/\/+$/, '');
  const app = document.getElementById('app');
  const HOUSE_COLOURS = ['#b8336a', '#2e7d4f', '#1f6fb2', '#b5541a', '#6b4fa0'];
  const REFRESH_MS = 10 * 60 * 1000;

  // Kitchen screen: a view for a tablet left on a counter. Big, nothing to press but
  // "Hear it", refreshed often, and the screen is asked to stay awake. ?kitchen=1 turns
  // it on for this tab (it survives moving between pages); ?kitchen=0 turns it off.
  const KITCHEN_KEY = 'flock-kitchen';
  {
    const k = new URLSearchParams(location.search).get('kitchen');
    try {
      if (k === '0') sessionStorage.removeItem(KITCHEN_KEY);
      else if (k !== null) sessionStorage.setItem(KITCHEN_KEY, '1');
    } catch { /* no storage: the address decides, one page at a time */ }
  }
  const kitchen = () => {
    const k = new URLSearchParams(location.search).get('kitchen');
    if (k !== null) return k !== '0';
    try { return sessionStorage.getItem(KITCHEN_KEY) === '1'; } catch { return false; }
  };
  document.documentElement.classList.toggle('is-kitchen', kitchen());
  let wakeLock = null;
  async function stayAwake() {
    if (!kitchen() || wakeLock || !('wakeLock' in navigator) || document.hidden) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { /* the device said no (low battery, or not allowed): carry on without */ }
  }
  document.addEventListener('visibilitychange', stayAwake);
  document.addEventListener('pointerdown', stayAwake, {passive: true});
  stayAwake();

  // Movement can be switched off three ways: by the reader (the switch at the foot of the
  // page, remembered on this device), by whoever runs the site (BIRD_SITE_ANIMATIONS=off),
  // and for one visit with ?still=1. The reader's own choice wins over the site's.
  const MOTION_KEY = 'flock-motion';
  let siteAnimations = true;
  const motionChoice = () => { try { return localStorage.getItem(MOTION_KEY); } catch { return null; } };
  const motionOn = () => !new URLSearchParams(location.search).has('still') && (motionChoice() === 'on' || (motionChoice() !== 'off' && siteAnimations));
  const applyMotion = () => document.documentElement.classList.toggle('is-still', !motionOn());
  applyMotion();

  let stations = [];
  let art = {};
  let audio = null;
  let playingButton = null;
  let refreshTimer = null;
  let references = null;

  // ---- small helpers ---------------------------------------------------------

  /** Build an element. Text is always set as text, never as HTML. */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.setAttribute('style', v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  async function feed(path) {
    const res = await fetch(`${FEEDS}/${path}`, {cache: 'no-cache'});
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
  }

  const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen', 'Twenty'];
  const word = (n) => WORDS[n] ?? String(n);

  /** "08:48" → "8:48 am" */
  function clock(hhmm) {
    const [hRaw, m] = String(hhmm).split(':').map(Number);
    const hour = hRaw % 12 === 0 ? 12 : hRaw % 12;
    return `${hour}:${String(m).padStart(2, '0')} ${hRaw < 12 ? 'am' : 'pm'}`;
  }

  /** "08:48" → "8:48 in the morning" */
  function clockInWords(hhmm) {
    const [hRaw, m] = String(hhmm).split(':').map(Number);
    const hour = hRaw % 12 === 0 ? 12 : hRaw % 12;
    const part = hRaw < 5 ? 'at night' : hRaw < 12 ? 'in the morning' : hRaw < 17 ? 'in the afternoon' : hRaw < 21 ? 'in the evening' : 'at night';
    return `${hour}:${String(m).padStart(2, '0')} ${part}`;
  }

  const parseDate = (ymd) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d);
  };
  const longDate = (ymd) => parseDate(ymd).toLocaleDateString('en-CA', {weekday: 'long', month: 'long', day: 'numeric'});
  const dayDiff = (a, b) => Math.round((parseDate(a) - parseDate(b)) / 86400000);

  /** "today", "yesterday", or "Saturday, December 12" — relative to the house's own today. */
  function dayName(ymd, today) {
    const diff = dayDiff(today, ymd);
    return diff === 0 ? 'today' : diff === 1 ? 'yesterday' : `on ${longDate(ymd)}`;
  }

  function visitSentence(b) {
    if (b.visitCount <= 1 || b.firstHeardLocal === b.lastHeardLocal) {
      return `Came by ${b.visitCount > 1 ? `${word(b.visitCount).toLowerCase()} times` : 'once'}, at ${clockInWords(b.firstHeardLocal)}.`;
    }
    const times = b.visitCount === 2 ? 'twice' : `${word(b.visitCount).toLowerCase()} times`;
    return `Came by ${times}, first at ${clockInWords(b.firstHeardLocal)} and last at ${clockInWords(b.lastHeardLocal)}.`;
  }

  const houseColour = (s) => s.color || HOUSE_COLOURS[stations.indexOf(s) % HOUSE_COLOURS.length];

  // The browser-tab and home-screen icon: a bird to go with the house's colour. Made by
  // tools/icons/build.js, one file per colour; any other colour gets the shared one.
  const ICON_COLOURS = [...HOUSE_COLOURS, '#c2571a'];
  /** Dress the page for a house, or for the shared front page (null): colour, icon and home-screen name. */
  function dressFor(house) {
    const colour = house ? houseColour(house).toLowerCase() : null;
    if (colour) document.body.style.setProperty('--house', colour);
    const name = colour && ICON_COLOURS.includes(colour) ? colour.slice(1) : 'flock';
    for (const link of document.querySelectorAll('link[data-icon]')) {
      const href = `/icon-${name}-${link.dataset.icon}.png`;
      if (link.getAttribute('href') !== href) link.setAttribute('href', href);
    }
    document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', house ? house.label : 'The flock');
  }
  /**
   * The address of a bird's page: taken from its feed entry, or, for an entry that only
   * carries names, made from the scientific name the same way the collector makes it.
   */
  const slugOf = (b) => String(b.speciesUrl || '').split('/').pop().replace(/\.json$/, '')
    || String(b.scientificName || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['‘’ʼ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  /** A steady tile colour per species, so a bird keeps its colour from day to day. */
  function tileClass(key) {
    let n = 0;
    for (const ch of key) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
    return `tile tile-${n % 7}`;
  }

  function tile(speciesKey, commonName, size) {
    const pic = art[speciesKey];
    if (!pic) return h('div', {class: `${tileClass(speciesKey)} blank`, 'aria-hidden': 'true'}, commonName.slice(0, 1));
    // A photograph fills its tile; a cut-out drawing sits inside it.
    if (pic.kind === 'photo') {
      return h('div', {class: `${tileClass(speciesKey)} photo`},
        h('img', {src: pic.thumbnailUrl, alt: `${commonName}, photograph`, loading: 'lazy', decoding: 'async'}));
    }
    return h('div', {class: tileClass(speciesKey)},
      h('img', {src: size === 'large' ? pic.url : pic.thumbnailUrl, alt: `${commonName}, illustration`, loading: 'lazy', decoding: 'async', width: 512, height: 512}));
  }
  /** Only cut-out drawings can stand on the branch; photographs stay in their tiles. */
  const perches = (b) => art[b.speciesKey] && art[b.speciesKey].kind !== 'photo';

  const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>';
  // Four bars that dance while a recording plays.
  const ICON_BARS = '<span class="bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';

  function setButton(button, state) {
    button.setAttribute('aria-pressed', state === 'playing' ? 'true' : 'false');
    button.style.removeProperty('--played');
    button.innerHTML = state === 'playing' ? `${ICON_BARS}<span>Stop</span>`
      : state === 'failed' ? '<span>No sound just now</span>'
      : `${ICON_PLAY}<span>${button.dataset.label || 'Hear it'}</span>`;
    button.closest('.bird')?.classList.toggle('is-singing', state === 'playing');
  }

  function stopAudio(state) {
    if (audio) { audio.pause(); audio.removeAttribute('src'); }
    const button = playingButton;
    audio = null;
    playingButton = null;
    if (!button) return;
    setButton(button, state === 'failed' ? 'failed' : 'idle');
    if (state === 'failed') setTimeout(() => { if (playingButton !== button) setButton(button, 'idle'); }, 4000);
  }

  /** @param {{clip?: {audioUrl?: string}, commonName: string}} b @param {{label?: string, plain?: boolean}} [opts] */
  function hearButton(b, opts = {}) {
    if (!b.clip?.audioUrl) return null;
    const button = h('button', {class: `button ${opts.plain ? '' : 'primary '}hear`, type: 'button', 'aria-label': opts.label ? `${opts.label}: ${b.commonName}` : `Hear the ${b.commonName}`, 'data-label': opts.label || null});
    setButton(button, 'idle');
    button.addEventListener('click', () => {
      const wasPlaying = playingButton === button;
      stopAudio();
      if (wasPlaying) return;
      const clip = new Audio(b.clip.audioUrl);
      audio = clip;
      playingButton = button;
      setButton(button, 'playing');
      // The button fills up as the recording plays, so it is clear when it will end.
      clip.addEventListener('timeupdate', () => {
        if (audio === clip && clip.duration) button.style.setProperty('--played', `${Math.min(100, (clip.currentTime / clip.duration) * 100)}%`);
      });
      clip.addEventListener('ended', () => { if (audio === clip) stopAudio(); });
      clip.addEventListener('error', () => { if (audio === clip) stopAudio('failed'); });
      clip.play().catch(() => { if (audio === clip) stopAudio('failed'); });
    });
    return button;
  }

  // ---- the sky --------------------------------------------------------------

  const SVG = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, ...children) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
    return el;
  }

  const TWILIGHT_MS = 35 * 60 * 1000;
  const LOW_SUN_MS = 50 * 60 * 1000;
  const WEATHER_STALE_MS = 3 * 3600 * 1000;
  const CONDITIONS = ['fair', 'clear', 'partly-cloudy', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'thunder'];
  const tempBand = (c) => (c <= 0 ? 'freezing' : c <= 8 ? 'cold' : c >= 27 ? 'hot' : 'mild');

  /**
   * What the sky over a house should look like right now.
   *   phase      dawn | day | dusk | night — from the real sunrise and sunset when the
   *              weather feed has them, otherwise from the house's clock
   *   sun        how far the sun is through its day, 0 (sunrise) to 1 (sunset), or null
   *   condition  clear, cloudy, rain, snow… ('fair' when there is no weather reading)
   *   temp       freezing | cold | mild | hot
   * Earlier days are always a fair day. Add ?sky=, ?sun=, ?weather= or ?temp= to the
   * address to try a sky out.
   */
  function skyState(house, status, isToday) {
    const state = {phase: 'day', sun: null, condition: 'fair', temp: 'mild', weather: null,
      windKph: 0, windDir: 1, smoke: null, aurora: 0, rainbow: false, meteors: false,
      moon: moonPhase(new Date()), southern: Boolean(status?.southern)};
    if (isToday) {
      const hour = Number(new Date().toLocaleTimeString('en-GB', {timeZone: house.timezone, hour: '2-digit', hourCycle: 'h23'}).slice(0, 2));
      state.phase = hour < 5 ? 'night' : hour < 9 ? 'dawn' : hour < 17 ? 'day' : hour < 21 ? 'dusk' : 'night';
      const w = status?.weather;
      const now = Date.now();
      if (w && now - Date.parse(w.observedAt) < WEATHER_STALE_MS) {
        state.weather = w;
        state.windKph = w.windKph ?? 0;
        // Wind from the west blows the clouds to the right.
        if (Number.isFinite(w.windFromDeg)) state.windDir = Math.sin((w.windFromDeg * Math.PI) / 180) > 0 ? -1 : 1;
        state.smoke = w.smoke ?? null;
        state.aurora = w.aurora ?? 0;
        state.rainbow = Boolean(w.rainEndedAt) && now - Date.parse(w.rainEndedAt) < 45 * 60 * 1000;
        state.condition = CONDITIONS.includes(w.condition) ? w.condition : 'cloudy';
        state.temp = tempBand(w.temperatureC);
        state.phase = 'night';
        const rises = (w.sunrise || []).map(Date.parse);
        const sets = (w.sunset || []).map(Date.parse);
        for (let i = 0; i < Math.min(rises.length, sets.length); i++) {
          if (now >= rises[i] - TWILIGHT_MS && now <= sets[i] + TWILIGHT_MS) {
            state.sun = (now - rises[i]) / (sets[i] - rises[i]);
            state.phase = now < rises[i] + LOW_SUN_MS ? 'dawn' : now > sets[i] - LOW_SUN_MS ? 'dusk' : 'day';
            break;
          }
        }
      }
    }
    const q = new URLSearchParams(location.search);
    if (['dawn', 'day', 'dusk', 'night'].includes(q.get('sky'))) { state.phase = q.get('sky'); state.sun = null; }
    if (q.get('sun') !== null && !Number.isNaN(Number(q.get('sun')))) state.sun = Number(q.get('sun'));
    if (CONDITIONS.includes(q.get('weather'))) state.condition = q.get('weather');
    if (q.get('temp') !== null && !Number.isNaN(Number(q.get('temp')))) state.temp = tempBand(Number(q.get('temp')));
    if (isToday) {
      const monthDay = new Date().toLocaleDateString('en-CA', {timeZone: house.timezone}).slice(5);
      state.meteors = METEOR_NIGHTS.includes(monthDay);
    }
    // More switches for trying a sky out: ?wind=40 ?smoke=haze|smoke ?aurora=1 ?rainbow=1 ?meteors=1 ?moon=0.5
    const num = (name) => (q.get(name) !== null && q.get(name) !== '' && !Number.isNaN(Number(q.get(name))) ? Number(q.get(name)) : null);
    if (num('wind') !== null) state.windKph = num('wind');
    if (['haze', 'smoke'].includes(q.get('smoke'))) state.smoke = q.get('smoke');
    if (num('aurora') !== null) state.aurora = Math.min(1, Math.max(0, num('aurora')));
    if (q.has('rainbow')) state.rainbow = true;
    if (q.has('meteors')) state.meteors = true;
    if (num('moon') !== null) state.moon = ((num('moon') % 1) + 1) % 1;
    // What can actually be seen: nothing in the night sky shows through a blanket of cloud.
    const clearNight = state.phase === 'night' && !OVERCAST.includes(state.condition);
    state.aurora = clearNight ? state.aurora : 0;
    state.meteors = clearNight && state.meteors;
    state.rainbow = state.rainbow && state.phase !== 'night' && !['rain', 'thunder', 'snow', 'fog'].includes(state.condition);
    return state;
  }

  const skyClass = (state) => `sky sky-${state.phase} wx-${state.condition} temp-${state.temp}${state.sun !== null && state.phase !== 'night' ? ' has-sun' : ''}${state.smoke ? ` air-${state.smoke}` : ''}`;

  // The nights around the peak of the two big meteor showers of the year: the Perseids and the Geminids.
  const METEOR_NIGHTS = ['08-11', '08-12', '08-13', '12-13', '12-14'];

  /** How far the moon is through its month: 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. */
  function moonPhase(date) {
    const NEW_MOON_2000 = 2451550.1; // Julian date of the new moon of 6 January 2000
    const days = date.getTime() / 86400000 + 2440587.5 - NEW_MOON_2000;
    return (((days / 29.530588853) % 1) + 1) % 1;
  }

  /**
   * The dark part of the moon, drawn over the bright disc: bounded by the dark edge of
   * the moon and the curved line between light and dark. In the north a growing moon
   * is lit on the right; in the south, on the left.
   */
  function moonShadow(phase, southern) {
    const waning = phase > 0.5;
    const p = waning ? 1 - phase : phase;
    const rx = (50 * Math.abs(Math.cos(2 * Math.PI * p))).toFixed(1);
    const d = `M50 0 A50 50 0 0 0 50 100 A${rx} 50 0 0 ${p < 0.25 ? 0 : 1} 50 0 Z`;
    return svg('svg', {class: `moon-shadow${waning !== southern ? ' is-flipped' : ''}`, viewBox: '0 0 100 100'}, svg('path', {d}));
  }

  /** Where the sun sits: it rises on the left, is highest at midday and sets on the right. */
  function sunStyle(state) {
    if (state.sun === null || state.phase === 'night') return null;
    const t = Math.min(1.06, Math.max(-0.06, state.sun));
    const below = t < 0 || t > 1;
    return `--orb-x:${(8 + 84 * t).toFixed(1)}%;--orb-y:${(below ? 66 : 60 - 48 * Math.sin(Math.PI * t)).toFixed(1)}%`;
  }

  /** "Light rain, 4°C right now" */
  function weatherLine(w) {
    if (!w) return null;
    const t = w.temperatureC < 0 ? `−${Math.abs(w.temperatureC)}` : String(w.temperatureC);
    const air = w.smoke === 'smoke' ? ', smoky air' : w.smoke === 'haze' ? ', hazy air' : '';
    return h('p', {class: 'weather-now'}, `${w.summary}${air}, ${t}°C right now`);
  }

  const cloud = (cls) => svg('svg', {class: `cloud ${cls}`, viewBox: '0 0 200 80'},
    svg('ellipse', {cx: 62, cy: 52, rx: 46, ry: 24}), svg('ellipse', {cx: 104, cy: 38, rx: 44, ry: 32}),
    svg('ellipse', {cx: 146, cy: 54, rx: 40, ry: 22}), svg('rect', {x: 40, y: 52, width: 126, height: 24, rx: 12}));

  const OVERCAST = ['cloudy', 'fog', 'drizzle', 'rain', 'snow', 'thunder'];
  const BANK = [[-8, -3, 1.15], [12, 2, 1], [31, -4, 1.25], [52, 1, 1.05], [70, -3, 1.2], [88, 3, 1]];

  /** The picture behind the title: sun or moon, weather, and two hills. Decoration only. */
  function scene(state) {
    const stars = [[8, 18], [17, 44], [29, 12], [41, 30], [52, 9], [63, 38], [71, 16], [84, 28], [93, 10], [36, 55], [58, 58], [88, 52],
      [4, 36], [13, 7], [23, 27], [33, 40], [47, 20], [56, 33], [67, 6], [76, 44], [81, 5], [96, 34], [44, 48], [26, 52]];
    const c = state.condition;
    const night = state.phase === 'night';
    const cloudSet = () => h('div', {class: 'cloud-set'}, OVERCAST.includes(c)
      ? [...BANK.map(([x, y, size], i) => { const el = cloud('cloud-bank'); el.setAttribute('style', `left:${x}%;top:${y}%;--size:${size};--i:${i}`); return el; }), cloud('cloud-b'), cloud('cloud-c')]
      : c === 'clear' ? (night ? [] : [cloud('cloud-c')])
      : c === 'partly-cloudy' ? [cloud('cloud-a'), cloud('cloud-b'), cloud('cloud-c'), cloud('cloud-d')]
      : night ? [] : [cloud('cloud-a'), cloud('cloud-b'), cloud('cloud-c')]);
    // In a real wind the clouds stop idling and cross the sky, faster the harder it blows.
    // Two identical sets follow each other, so the sky never empties.
    const blowing = state.windKph >= 20;
    const clouds = h('div', {class: `clouds${blowing ? ' is-blowing' : ''}`, style: blowing ? `--blow:${Math.max(22, Math.round(2600 / state.windKph))}s;--dir:${state.windDir}` : null},
      h('div', {class: 'cloud-track'}, cloudSet(), blowing ? cloudSet() : null));
    const full = Math.abs(state.moon - 0.5) < 0.03;
    return h('div', {class: 'scene', 'aria-hidden': 'true'},
      h('div', {class: `orb${night ? ' has-moon' : ''}`, style: night ? `--lit:${((1 - Math.cos(2 * Math.PI * state.moon)) / 2).toFixed(2)}` : null}, night && !full ? moonShadow(state.moon, state.southern) : null),
      night ? stars.map(([x, y], i) => h('span', {class: 'star', style: `left:${x}%;top:${y}%;--i:${i}`})) : null,
      state.aurora ? h('div', {class: 'aurora', style: `--a:${(0.45 + state.aurora * 0.55).toFixed(2)}`}, h('i'), h('i'), h('i')) : null,
      state.meteors ? [[18, 8, 0], [46, 4, 4.3], [70, 12, 8.1]].map(([x, y, delay]) => h('span', {class: 'meteor', style: `left:${x}%;top:${y}%;--delay:${delay}s`})) : null,
      state.rainbow ? svg('svg', {class: `rainbow${(state.sun ?? 0.7) > 0.5 ? '' : ' on-right'}`, viewBox: '0 0 200 100'},
        ['#e2574c', '#f0913a', '#f4d03f', '#5cb85c', '#4a90d9', '#8e6bbf'].map((colour, i) => svg('path', {d: `M${10 + i * 4} 100 A${90 - i * 4} ${90 - i * 4} 0 0 1 ${190 - i * 4} 100`, stroke: colour}))) : null,
      h('div', {class: 'veil'}),
      clouds,
      state.smoke ? h('div', {class: 'smoke'}) : null,
      c === 'rain' || c === 'thunder' ? h('div', {class: 'rain'}) : null,
      c === 'drizzle' ? h('div', {class: 'rain rain-light'}) : null,
      c === 'snow' ? [h('div', {class: 'snow'}), h('div', {class: 'snow snow-far'})] : null,
      c === 'fog' ? h('div', {class: 'fog'}) : null,
      svg('svg', {class: 'hills', viewBox: '0 0 1200 220', preserveAspectRatio: 'none'},
        svg('path', {class: 'hill-far', d: 'M0 120 C 180 40, 380 50, 560 110 S 960 170, 1200 70 V220 H0 Z'}),
        svg('path', {class: 'hill-near', d: 'M0 170 C 220 110, 420 190, 640 160 S 1010 100, 1200 150 V220 H0 Z'})));
  }

  const leaf = (cls) => svg('svg', {class: `leaf ${cls}`, viewBox: '0 0 44 28'},
    svg('path', {d: 'M2 14 C 12 -2, 32 -2, 42 14 C 32 30, 12 30, 2 14 Z'}));

  // ---- addresses ------------------------------------------------------------
  // A house can have its own address (siteUrl in the station list, for example
  // https://garden.example.org). On that address the house is the front page, and
  // links to the other houses go to theirs. Without one, a house lives at /<id>.

  const IS_LOCAL = /^(localhost|127\.|\[::1\])/.test(location.host);
  const hostOf = (url) => { try { return new URL(url).host; } catch { return null; } };
  /** The house this address belongs to, if any. */
  const ownHouse = () => stations.find((s) => s.siteUrl && hostOf(s.siteUrl) === location.host) || null;
  /** Link to a page of a house: rest is '' (today), '/2026-12-12' or '/bird/<slug>'. */
  function to(house, rest = '') {
    if (house.siteUrl && !IS_LOCAL) {
      if (ownHouse()?.id === house.id) return rest || '/';
      return house.siteUrl.replace(/\/+$/, '') + (rest || '/');
    }
    return `/${house.id}${rest}`;
  }

  // ---- shared pieces ---------------------------------------------------------

  // Links from one house to another at the top of every page. Off: the houses are listed
  // on the shared front page only. Set to true to bring them back.
  const SHOW_HOUSE_TABS = false;

  function houseTabs(currentId) {
    if (!SHOW_HOUSE_TABS || stations.length < 2) return null;
    return h('nav', {class: 'houses wrap', 'aria-label': 'Houses'},
      stations.map((s) => h('a', {class: 'house-tab', href: to(s), style: `--c:${houseColour(s)}`, 'aria-current': s.id === currentId ? 'page' : null}, s.label)));
  }

  /**
   * How large to draw a bird next to the others. It follows real body length, softened
   * (square root) so an eagle doesn't dwarf a hummingbird: a robin is 1, a hummingbird
   * about 0.6, a gull about 1.6. A longer bird is never drawn smaller than a shorter one.
   * Every illustration fills its square to the same extent, so this is the bird's real
   * on-screen size. A species with no known length is drawn robin-sized.
   */
  const sizeOf = (pic) => (pic?.lengthCm > 0 ? Math.sqrt(pic.lengthCm / 25) : 1);
  /** Totals the stylesheet needs to fit a row of birds into its space: the first `n` birds' sizes. */
  function rowVars(pics, n, tag) {
    const sizes = pics.slice(0, n).map(sizeOf);
    return `--n${tag}:${sizes.length};--sum${tag}:${sizes.reduce((t, x) => t + x, 0).toFixed(3)};--max${tag}:${Math.max(1, ...sizes).toFixed(3)}`;
  }

  /** A sunny "New!" sticker with a couple of sparkles, for a bird on its first visit. Decoration: the card says it in words too. */
  function newSticker(extra) {
    const points = Array.from({length: 28}, (_, i) => {
      const r = i % 2 ? 41 : 50;
      const a = (Math.PI * 2 * i) / 28;
      return `${(50 + r * Math.cos(a)).toFixed(1)},${(50 + r * Math.sin(a)).toFixed(1)}`;
    }).join(' ');
    return h('span', {class: `sticker${extra ? ` ${extra}` : ''}`, 'aria-hidden': 'true'},
      svg('svg', {viewBox: '0 0 100 100'}, svg('polygon', {points})),
      h('span', {class: 'sticker-word'}, 'New!'),
      h('i', {class: 'sparkle sparkle-a'}), h('i', {class: 'sparkle sparkle-b'}));
  }

  /**
   * Birds in the distance. A skein of geese crosses when geese were heard today; a
   * cloud of starlings wheels about on a day full of starlings.
   */
  function flocks(birds, sky) {
    if (!sky) return null;
    const want = new URLSearchParams(location.search).get('flock');
    const geese = want === 'geese' || birds.some((b) => /\bgoose\b/i.test(b.commonName));
    const starlings = want === 'starlings' || birds.some((b) => /starling/i.test(b.commonName) && b.detectionCount >= 25);
    if (!geese && !(starlings && sky.phase !== 'night')) return null;
    const goose = (x, y, i) => svg('svg', {class: 'goose', viewBox: '0 0 40 16', style: `left:${x}rem;top:${y}rem;--i:${i}`},
      svg('path', {d: 'M1 9 Q10 0 19 8 Q21 9.5 23 8 Q31 1 39 6 Q31 4 24 11 Q21 13.5 18 11 Q10 5 1 9 Z'}));
    // A lopsided V, as real skeins are: five down one arm, three down the other.
    const skein = [[0, 0], [-1.5, 0.75], [-3, 1.5], [-4.5, 2.25], [-6, 3], [-1.6, -0.7], [-3.2, -1.4], [-4.8, -2.1]];
    // Pseudo-random but the same on every visit, so the flock does not jump on a refresh.
    const rnd = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
    return h('div', {class: 'flocks', 'aria-hidden': 'true'},
      geese ? h('div', {class: 'skein'}, skein.map(([x, y], i) => goose(x, y, i))) : null,
      starlings && sky.phase !== 'night' ? h('div', {class: 'murmuration'}, Array.from({length: 46}, (_, i) => {
        // Denser in the middle, like the real thing.
        const r = Math.pow(rnd(i + 1), 0.7), a = rnd(i + 50) * Math.PI * 2;
        return h('i', {style: `left:${(50 + Math.cos(a) * r * 46).toFixed(1)}%;top:${(50 + Math.sin(a) * r * 40).toFixed(1)}%;--dx:${((rnd(i + 9) - 0.5) * 2.4).toFixed(2)}rem;--dy:${((rnd(i + 21) - 0.5) * 1.3).toFixed(2)}rem;--t:${(2.2 + rnd(i + 33) * 2.4).toFixed(2)}s`});
      })) : null);
  }

  /** A bird that keeps night hours stays awake after dark while the others sleep. */
  const nightBird = (b) => /\b(owl|nighthawk|nightjar|poorwill|night heron)\b/i.test(b.commonName);
  const restless = (b) => /hummingbird/i.test(b.commonName);

  /**
   * The birds on the branch.
   * @param {any[]} birds
   * @param {{phase: string, condition: string, temp: string, weather: any}} [sky] today's sky, so the birds
   *   can sleep after dark and react to cold, rain and wind
   */
  /**
   * What time of year it is at a house on a date: the season (flipped south of the
   * equator) and any holiday being marked. ?season= and ?holiday= try one out.
   */
  function timeOfYear(date, southern) {
    const q = new URLSearchParams(location.search);
    const month = (Number(date.slice(5, 7)) - 1 + (southern ? 6 : 0)) % 12; // 0 = January, in northern terms
    const md = date.slice(5);
    const season = ['winter', 'winter', 'buds', 'blossom', 'blossom', 'summer', 'summer', 'summer', 'autumn', 'autumn', 'late-autumn', 'winter'][month];
    const holiday = md >= '12-01' || md === '01-01' ? 'lights' : md >= '10-24' && md <= '10-31' ? 'pumpkins' : null;
    return {
      date,
      season: ['winter', 'buds', 'blossom', 'summer', 'autumn', 'late-autumn'].includes(q.get('season')) ? q.get('season') : season,
      holiday: ['lights', 'pumpkins', 'none'].includes(q.get('holiday')) ? (q.get('holiday') === 'none' ? null : q.get('holiday')) : holiday,
      // Red hats are for Christmas Eve and Christmas Day only. ?hats=1 tries them on.
      hats: q.has('hats') || md === '12-24' || md === '12-25',
    };
  }

  /** The branch through the year: bare, in bud, in blossom, in leaf, turning, nearly bare again. */
  function branchDress(season) {
    const rnd = (n) => { const x = Math.sin(n * 53.3) * 43758.5453; return x - Math.floor(x); };
    const spots = [3, 13, 24, 36, 47, 59, 70, 81, 92];
    const leafAt = (x, i, colour, size = 1) => {
      const up = i % 2 === 0;
      const el = leaf('');
      el.setAttribute('class', 'leaf leaf-season');
      el.setAttribute('style', `left:${x}%;${up ? 'bottom:55%' : 'top:55%'};width:${(2.1 * size).toFixed(2)}rem;fill:${colour};transform:rotate(${up ? -(22 + rnd(i) * 26) : 20 + rnd(i) * 26}deg)`);
      return el;
    };
    const greens = ['#4da35a', '#3f9150', '#57ad62'];
    const autumn = ['#d9772b', '#c9432e', '#e5a823', '#b8562a', '#e08a2f'];
    if (season === 'winter') return [];
    if (season === 'buds') return spots.map((x, i) => h('i', {class: 'bud', style: `left:${x + 1}%;${i % 2 ? 'top:60%' : 'bottom:70%'}`}));
    if (season === 'blossom') {
      return [...spots.filter((_, i) => i % 2 === 0).map((x, i) => leafAt(x, i * 2, greens[i % 3], 0.75)),
        ...spots.map((x, i) => svg('svg', {class: 'blossom', viewBox: '0 0 20 20', style: `left:${x + 3 + rnd(i + 7) * 3}%;${i % 2 ? 'top:25%' : 'bottom:55%'}`},
          [0, 72, 144, 216, 288].map((a) => svg('ellipse', {cx: 10, cy: 5, rx: 3.2, ry: 4.6, transform: `rotate(${a} 10 10)`})), svg('circle', {cx: 10, cy: 10, r: 2.2})))];
    }
    if (season === 'summer') return spots.map((x, i) => leafAt(x, i, greens[i % 3], 1 + rnd(i + 3) * 0.2));
    if (season === 'autumn') return [...spots.filter((_, i) => i !== 4).map((x, i) => leafAt(x, i, autumn[i % 5])), h('i', {class: 'falling-leaf', style: `left:38%;--leaf:${autumn[1]}`}), h('i', {class: 'falling-leaf', style: `left:74%;--leaf:${autumn[2]};--late:3.5s`})];
    return [leafAt(13, 1, autumn[0], 0.9), leafAt(59, 5, autumn[3], 0.9), leafAt(92, 8, autumn[2], 0.85), h('i', {class: 'falling-leaf', style: `left:52%;--leaf:${autumn[4]}`})];
  }

  /** A string of coloured lights under the branch in December; pumpkins on it for Halloween. */
  function branchHoliday(holiday) {
    if (holiday === 'lights') {
      const colours = ['#e2574c', '#f4d03f', '#5cb85c', '#4a90d9', '#e86aa6'];
      return h('div', {class: 'fairy-lights'}, Array.from({length: 18}, (_, i) => h('i', {style: `--c:${colours[i % colours.length]};--i:${i}`})));
    }
    if (holiday === 'pumpkins') {
      const pumpkin = (cls) => svg('svg', {class: `pumpkin ${cls}`, viewBox: '0 0 60 50'},
        svg('path', {class: 'stalk', d: 'M27 8 q2 -8 9 -6 l-2 5 q-3 0 -3 4 z'}),
        svg('ellipse', {cx: 30, cy: 30, rx: 27, ry: 19}), svg('ellipse', {class: 'rib', cx: 30, cy: 30, rx: 13, ry: 19}),
        svg('path', {class: 'face', d: 'M16 24 l6 -6 l3 7 z M44 24 l-6 -6 l-3 7 z M14 34 q16 14 32 0 l-5 1 l-3 -3 l-4 4 l-4 -4 l-4 4 l-4 -4 l-3 3 z'}));
      return [pumpkin('pumpkin-a'), pumpkin('pumpkin-b')];
    }
    return null;
  }

  /**
   * Where a hat would sit on a drawing, and whether a hat would sit well there at all.
   * Read from the picture itself, in a small copy: the crown is the top of the bird, and
   * a head that suits a hat is a plain dome, with nothing (a crest, a raised bill) pulling
   * its middle to one side.
   * Pictures from another site can only be read when that site allows it; when it does
   * not, there is simply no hat.
   * @returns {Promise<{x: number, y: number, w: number, fits: number} | null>} fits: 0 (no) to 1 (a perfect dome)
   */
  const headCache = new Map();
  function headOf(url) {
    if (!headCache.has(url)) {
      headCache.set(url, new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          try {
            const N = 128;
            const c = document.createElement('canvas');
            c.width = c.height = N;
            const g = c.getContext('2d', {willReadFrequently: true});
            g.drawImage(img, 0, 0, N, N);
            const a = g.getImageData(0, 0, N, N).data;
            const span = (y) => { let x0 = -1, x1 = -1; for (let x = 0; x < N; x++) if (a[(y * N + x) * 4 + 3] > 60) { if (x0 < 0) x0 = x; x1 = x; } return x0 < 0 ? null : {mid: (x0 + x1) / 2, w: x1 - x0 + 1}; };
            let top = 0;
            while (top < N && !span(top)) top++;
            let bottom = N - 1;
            while (bottom > top && !span(bottom)) bottom--;
            const tall = bottom - top;
            // Two rows through the crown: just under the top, and 4% of the bird's height further down.
            const hi = span(Math.min(N - 1, top + 2)), mid = span(Math.min(N - 1, top + Math.round(tall * 0.04) + 2));
            if (!hi || !mid || tall < N * 0.3) return resolve(null);
            // A dome keeps its middle as it widens (a crest or a raised bill pulls it to one side),
            // and is a head-sized part of the picture, not the bird's whole back.
            // Measured on real drawings: gulls, ducks, crows, chickadees and robins drift under 0.1;
            // a flicker's raised bill 0.23, a waxwing's crest 0.19, a jay's 0.47.
            const drift = Math.abs(hi.mid - mid.mid) / mid.w;
            const share = mid.w / N;
            const fits = share < 0.08 || share > 0.3 ? 0 : Math.max(0, 1 - drift * 5);
            resolve({x: mid.mid / N, y: top / N, w: mid.w / N, fits});
          } catch { resolve(null); }
        };
        img.onerror = () => resolve(null);
        img.src = url;
      }));
    }
    return headCache.get(url);
  }

  /**
   * On Christmas Eve and Christmas Day a few birds on the branch wear a red hat: only the
   * ones whose heads suit one, the best three, each hat sized and placed for its own head.
   */
  function dressBirds(root) {
    const birds = [...root.querySelectorAll('.perch-bird')].filter((b) => b.offsetParent && !b.classList.contains('is-asleep'));
    Promise.all(birds.map((bird) => {
      const shown = bird.querySelector('.pose-perched');
      return shown ? headOf(shown.currentSrc || shown.src).then((head) => ({bird, head})) : null;
    }).filter(Boolean)).then((found) => {
      // The three best heads; between equals, the bigger bird, whose hat shows better.
      const wearers = found.filter((f) => f.head && f.head.fits >= 0.45).sort((a, b) => Math.round((b.head.fits - a.head.fits) * 5) || b.bird.offsetHeight - a.bird.offsetHeight).slice(0, 3);
      for (const {bird, head} of wearers) {
        const rig = bird.querySelector('.rig');
        if (!rig?.isConnected || rig.querySelector('.hat')) continue;
        const left = bird.classList.contains('faces-left');
        const x = left ? 1 - head.x : head.x;
        rig.append(svg('svg', {class: `hat${left ? ' faces-left' : ''}`, viewBox: '0 0 60 50', style: `left:${(x * 100).toFixed(1)}%;top:${(head.y * 100).toFixed(1)}%;width:${(Math.min(0.24, Math.max(0.09, head.w * 1.55)) * 100).toFixed(1)}%`},
          svg('path', {class: 'hat-red', d: 'M8 38 Q18 6 40 8 Q54 10 56 26 Q48 16 40 20 Q46 28 48 38 Z'}),
          svg('rect', {class: 'hat-white', x: 4, y: 34, width: 48, height: 11, rx: 5.5}),
          svg('circle', {class: 'hat-white', cx: 55, cy: 28, r: 5})));
      }
    });
  }

  function perch(birds, sky, when) {
    // Who gets a place on the branch: any bird that is new or rare at this house first
    // (new before rare, rarest first), then the day's most frequent visitors.
    const special = birds.filter((b) => b.firstEver || b.rare)
      .sort((a, b) => Number(b.firstEver) - Number(a.firstEver) || (a.daysHeard ?? 0) - (b.daysHeard ?? 0));
    const regulars = birds.filter((b) => !b.firstEver && !b.rare)
      .sort((a, b) => b.visitCount - a.visitCount || b.detectionCount - a.detectionCount);
    const shown = [...special, ...regulars].filter(perches).slice(0, 6);
    if (shown.length === 0) return null;
    const pics = shown.map((b) => art[b.speciesKey]);
    const night = sky?.phase === 'night';
    const egg = new URLSearchParams(location.search).get('egg');
    const aprilFool = egg === 'penguin' || (Boolean(sky) && when?.date?.slice(5) === '04-01');
    const penguinAt = Math.min(shown.length - 1, 2);
    const windKph = sky?.windKph ?? 0;
    // A breeze under 10 km/h moves nothing; a gale tops out at a gentle rock.
    const sway = windKph < 10 ? 0 : Math.min(1.5, windKph / 32);
    const mood = `${night ? ' is-night' : ''}${sky?.temp === 'freezing' ? ' is-freezing' : ''}${['rain', 'drizzle', 'thunder'].includes(sky?.condition) ? ' is-wet' : ''}${sway ? ' is-windy' : ''}${sky?.condition === 'snow' ? ' is-snowy' : ''}`;
    return h('div', {class: `perch wrap${mood}${when?.holiday ? ` holiday-${when.holiday}` : ''}${when?.hats ? ' holiday-hats' : ''}`, 'aria-hidden': 'true', 'data-today': sky ? '1' : null, 'data-weather': sky?.weather?.summary ?? null, style: sway ? `--sway:${sway.toFixed(2)}deg;--gust:${(5.2 - sway * 1.6).toFixed(2)}s` : null},
      // Four birds fit on a phone and six on a wider screen; each gets its own totals.
      h('div', {class: 'perch-birds', style: `${rowVars(pics, 4, '4')};${rowVars(pics, 6, '6')}`}, shown.map((b, i) => {
        const pic = art[b.speciesKey];
        const size = sizeOf(pic).toFixed(3);
        // Every third bird faces the other way, so the row looks like a real gathering.
        const asleep = night && !nightBird(b);
        // On the first of April one bird on the branch is, without comment, a penguin.
        const penguin = aprilFool && i === penguinAt;
        const state = `${asleep ? ' is-asleep' : ''}${night && !asleep ? ' is-night-bird' : ''}${restless(b) ? ' is-restless' : ''}`;
        return h('a', {class: `perch-bird${i % 3 === 1 ? ' faces-left' : ''}${b.firstEver ? ' is-new' : ''}${state}`, href: `#${b.speciesKey}`, tabindex: '-1', 'data-key': b.speciesKey, 'data-name': `${b.commonName}${b.firstEver ? ', first visit' : b.rare ? ', a rare visitor' : ''}${asleep ? ', asleep' : ''}`, style: `--i:${i};--s:${size};--b:${pic.baseline ?? 0.9}`},
          // The rig is what moves; its bottom edge is the bird's feet.
          h('span', {class: 'rig'},
            h('img', {class: 'pose pose-perched', src: penguin ? '/penguin.webp' : pic.url, alt: '', decoding: 'async', width: 512, height: 512}),
            // The same bird, drawn asleep in the same frame, swapped in after dark.
            asleep && pic.poses?.asleep && !penguin ? h('img', {class: 'pose pose-asleep', src: pic.poses.asleep.url, alt: '', decoding: 'async', width: 512, height: 512}) : null,
            // An owl also has its head drawn turned each way, to watch whoever is watching it.
            !asleep && pic.poses?.lookLeft && !penguin ? [h('img', {class: 'pose pose-look pose-look-left', src: pic.poses.lookLeft.url, alt: '', decoding: 'async', loading: 'lazy', width: 512, height: 512}),
              h('img', {class: 'pose pose-look pose-look-right', src: pic.poses.lookRight.url, alt: '', decoding: 'async', loading: 'lazy', width: 512, height: 512})] : null,
            asleep ? h('span', {class: 'zzz'}, h('i', null, 'z'), h('i', null, 'z'), h('i', null, 'z')) : null),
          b.firstEver ? newSticker('sticker-perch') : null);
      })),
      h('div', {class: `branch season-${when?.season ?? 'summer'}`}, when ? branchDress(when.season) : [leaf('leaf-a'), leaf('leaf-b'), leaf('leaf-c')], branchHoliday(when?.holiday)),
      // Says how many are not on the branch, at each screen size (4 fit on a phone, 6 on a tablet).
      birds.length > 4 ? h('p', {class: `perch-more${birds.length > 6 ? '' : ' phone-only'}`},
        h('span', {class: 'phone-only'}, `and ${word(birds.length - 4).toLowerCase()} more below`),
        birds.length > 6 ? h('span', {class: 'wide-only'}, `and ${word(birds.length - 6).toLowerCase()} more below`) : null) : null);
  }

  function birdList(house, birds) {
    return h('ul', {class: 'birds'}, birds.map((b) =>
      h('li', {class: 'bird', id: b.speciesKey},
        h('a', {class: 'bird-pic', href: to(house, `/bird/${slugOf(b)}`), tabindex: '-1', 'aria-hidden': 'true'},
          tile(b.speciesKey, b.commonName), b.firstEver ? newSticker() : null),
        h('div', {class: 'bird-name'},
          b.firstEver ? h('p', {class: 'first-ever'}, `First visit ever to ${house.label}`)
            : b.returned ? h('p', {class: 'first-ever'}, 'Welcome back')
            : b.rare ? h('p', {class: 'first-ever'}, `A rare visitor to ${house.label}`) : null,
          h('h3', null, h('a', {href: to(house, `/bird/${slugOf(b)}`)}, b.commonName))),
        h('p', {class: 'visits'}, visitSentence(b), storyLine(b) ? h('span', {class: 'story'}, storyLine(b)) : null),
        h('div', {class: 'actions'},
          hearButton(b),
          h('a', {class: 'button', href: to(house, `/bird/${slugOf(b)}`)}, 'About this bird')))));
  }

  const monthDay = (ymd) => parseDate(ymd).toLocaleDateString('en-CA', {month: 'long', day: 'numeric'});
  /** "five months", "seven weeks" */
  function spanWords(days) {
    if (days >= 345) { const y = Math.round(days / 365); return y === 1 ? 'a year' : `${word(y).toLowerCase()} years`; }
    if (days >= 56) { const m = Math.round(days / 30.4); return `${word(m).toLowerCase()} months`; }
    const w = Math.round(days / 7);
    return `${word(w).toLowerCase()} weeks`;
  }
  /** The one extra thing worth saying about a bird today: it is back, or it is on a long run. */
  function storyLine(b) {
    if (b.returned) {
      return ` Back after ${spanWords(b.returned.awayDays)} away.${b.returned.lastYear ? ` Last year it arrived on ${monthDay(b.returned.lastYear)}.` : ''}`;
    }
    if (b.streak >= 3) return ` Here ${b.streak <= 20 ? word(b.streak).toLowerCase() : b.streak} days running.`;
    return null;
  }

  /** "That makes 100 different birds", with a burst of confetti the first time it is seen on this device. */
  function milestoneNote(house, day, isToday) {
    if (!day.milestone) return null;
    const key = `flock-milestone-${house.id}-${day.milestone}`;
    let fresh = false;
    try { fresh = isToday && !localStorage.getItem(key); if (fresh) localStorage.setItem(key, day.date); } catch { /* no storage: no confetti */ }
    if (new URLSearchParams(location.search).get('demo') === 'milestone') fresh = true;
    const colours = ['#e2574c', '#f0913a', '#f4d03f', '#5cb85c', '#4a90d9', '#8e6bbf', '#e86aa6'];
    const rnd = (n) => { const x = Math.sin(n * 91.7) * 43758.5453; return x - Math.floor(x); };
    return h('div', {class: 'milestone'},
      h('p', null, h('strong', null, `That makes ${day.milestone} different birds at ${house.label}!`)),
      fresh && motionOn() ? h('div', {class: 'confetti', 'aria-hidden': 'true'}, Array.from({length: 70}, (_, i) =>
        h('i', {style: `left:${(rnd(i + 1) * 100).toFixed(1)}%;background:${colours[i % colours.length]};--fall:${(2.6 + rnd(i + 30) * 2.2).toFixed(2)}s;--delay:${(rnd(i + 60) * 1.2).toFixed(2)}s;--drift:${((rnd(i + 90) - 0.5) * 12).toFixed(1)}rem;--spin:${Math.round(rnd(i + 120) * 900 - 450)}deg`}))) : null);
  }

  /**
   * The shape of the day: a bar for each hour showing how busy the garden was, and
   * who came in the dark. Hours are on the house's own clock.
   */
  function dayRhythm(house, day) {
    const visits = day.birds.flatMap((b) => b.visits.map((v) => ({bird: b, at: v.startLocal})));
    if (visits.length < 4) return null;
    const perHour = Array.from({length: 24}, () => 0);
    for (const v of visits) perHour[Number(v.at.slice(0, 2))]++;
    const peak = Math.max(...perHour);
    const busiest = perHour.indexOf(peak);
    const hourName = (hr) => (hr === 0 ? 'midnight' : hr === 12 ? 'noon' : `${hr % 12} ${hr < 12 ? 'in the morning' : hr < 18 ? 'in the afternoon' : 'in the evening'}`);
    const shortHour = (hr) => (hr === 0 ? '12 am' : hr === 12 ? 'noon' : `${hr % 12} ${hr < 12 ? 'am' : 'pm'}`);
    const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const rise = day.sun ? mins(day.sun.riseLocal) : null;
    const set = day.sun ? mins(day.sun.setLocal) : null;
    // In the dark: more than half an hour before sunrise or after sunset.
    const dark = (t) => rise !== null && set !== null && (mins(t) < rise - 30 || mins(t) > set + 30);
    const night = [];
    for (const v of visits.filter((x) => dark(x.at)).sort((a, b) => a.at.localeCompare(b.at))) {
      if (!night.some((n) => n.bird === v.bird)) night.push(v);
    }
    const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
    return h('section', {class: 'rhythm'},
      h('h2', {class: 'section-title'}, 'When they came'),
      h('p', null, `The garden was liveliest around ${hourName(busiest)}.`),
      h('div', {class: 'hours', 'aria-hidden': 'true'},
        perHour.map((n, hr) => h('span', {class: `hour${hr === busiest ? ' is-peak' : ''}${rise !== null && (hr * 60 + 30 < rise || hr * 60 + 30 > set) ? ' is-dark' : ''}`},
          h('i', {style: `height:${n ? Math.max(8, Math.round((n / peak) * 100)) : 0}%`}),
          hr % 6 === 0 ? h('b', null, shortHour(hr)) : null))),
      night.length ? h('p', {class: 'in-the-dark'}, h('strong', null, 'While it was dark: '),
        `${list(night.slice(0, 5).map((n) => `${n.bird.commonName} at ${clock(n.at)}`))}${night.length > 5 ? `, and ${word(night.length - 5).toLowerCase()} more` : ''}.`) : null);
  }

  function offlineNote(house, status) {
    if (!status || status.online || !status.lastReachedAt) return null;
    const at = new Date(status.lastReachedAt);
    const weekday = at.toLocaleDateString('en-CA', {timeZone: house.timezone, weekday: 'long'});
    const time = clock(at.toLocaleTimeString('en-GB', {timeZone: house.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}));
    return h('p', {class: 'note'}, `The listener at ${house.label} is not answering right now. We last heard from it on ${weekday} at ${time}. These are the birds it had heard up to then.`);
  }

  /** When the page was last refreshed, and a plain word on how the birds are named. */
  function footer(house, generatedAt, weather) {
    const time = generatedAt
      ? clock(new Date(generatedAt).toLocaleTimeString('en-GB', {timeZone: house.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}))
      : null;
    return h('footer', {class: 'foot'}, h('div', {class: 'wrap'},
      time ? h('p', null, h('strong', null, `Last checked at ${time}.`), ' This page looks for new birds every few minutes.') : null,
      h('p', null, 'A small listener in the garden names each bird by its song. Now and then it gets one wrong.'),
      // The birds and the sky move. Anyone who would rather they kept still can say so here.
      matchMedia('(prefers-reduced-motion: reduce)').matches
        ? h('p', null, 'The birds and the sky are keeping still, because this device asks for less movement.')
        : h('p', {class: 'motion-switch'},
            motionOn() ? 'The birds and the sky move. ' : 'The birds and the sky are keeping still. ',
            h('button', {type: 'button', class: 'text-button', onclick: () => {
              try { localStorage.setItem(MOTION_KEY, motionOn() ? 'off' : 'on'); } catch { /* private browsing: the choice lasts for this page only */ }
              applyMotion();
              render(true);
            }}, motionOn() ? 'Keep them still' : 'Let them move')),
      h('p', null, kitchen()
        ? h('a', {href: `${to(house)}?kitchen=0`}, 'Leave the kitchen screen')
        : h('a', {href: `${to(house)}?kitchen=1`}, 'Open as a kitchen screen'), kitchen() ? '' : ' (big, for a tablet left on the counter).'),
      weather ? h('p', null, h('a', {href: 'https://open-meteo.com/', rel: 'noopener'}, weather.credit || 'Weather data by Open-Meteo.com'), '.') : null,
      Object.values(art).some((a) => a.kind === 'photo') ? h('p', null, 'Bird photographs are from ', h('a', {href: 'https://www.wikipedia.org/', rel: 'noopener'}, 'Wikipedia'), '; each bird\'s page links to its source.') : null));
  }

  // ---- pages -----------------------------------------------------------------

  // House names are free text the family chooses: "Hillcrest", "Grandma's garden".
  const possessive = (name) => `${name}${/s$/i.test(name) ? '’' : '’s'}`;
  /** Letters that must fit on one line of a house card: the whole name, or its longest word once it is long enough to wrap. */
  const nameLength = (name) => (name.length <= 14 ? name.length : Math.max(12, ...name.split(/\s+/).map((w) => w.length)));

  async function housesPage() {
    document.title = 'The flock';
    if (stations.length === 1) return dayPage(stations[0], null);
    dressFor(null);
    const [todays, status] = await Promise.all([
      Promise.all(stations.map((s) => feed(`${s.id}/today.json`).catch(() => null))),
      feed('stations.json').then((s) => s.stations).catch(() => []),
    ]);
    const sky = skyState(stations[0], status.find((x) => x.id === stations[0].id), true);
    return [
      h('header', {class: `${skyClass(sky)} sky-short`, style: sunStyle(sky)},
        scene(sky),
        h('div', {class: 'day-title wrap'},
          h('p', {class: 'date'}, new Date().toLocaleDateString('en-CA', {weekday: 'long', month: 'long', day: 'numeric'})),
          h('h1', null, 'Who came to the garden today?'))),
      h('div', {class: `house-cards wrap has-${stations.length}`, style: `--len:${Math.max(...stations.map((s) => nameLength(s.label)))}`}, stations.map((s, i) => {
        const birds = todays[i]?.birds ?? [];
        const here = status.find((x) => x.id === s.id);
        const offline = here?.online === false;
        const w = here?.weather && Date.now() - Date.parse(here.weather.observedAt) < WEATHER_STALE_MS ? here.weather : null;
        const fresh = birds.filter((b) => b.firstEver);
        const count = birds.length === 0 ? 'No birds yet today' : `${word(birds.length)} ${birds.length === 1 ? 'bird' : 'birds'} today`;
        const latest = birds[0] ? `Latest: ${birds[0].commonName}, at ${clock(birds[0].lastHeardLocal)}` : offline ? 'The listener is not answering right now' : 'Listening for the first visitor';
        return h('a', {class: 'house-card', href: to(s), style: `--c:${houseColour(s)}`},
          h('div', {class: 'house-perch', 'aria-hidden': 'true', style: rowVars(birds.filter(perches).map((b) => art[b.speciesKey]), 4, '')},
            birds.filter(perches).slice(0, 4).map((b, n) => {
              const pic = art[b.speciesKey];
              const size = sizeOf(pic).toFixed(3);
              return h('img', {class: n % 3 === 1 ? 'faces-left' : null, src: pic.thumbnailUrl, alt: '', style: `--s:${size};--b:${pic.baseline ?? 0.9}`});
            })),
          h('div', {class: 'house-body'},
            h('h2', null, h('span', null, s.label)),
            h('p', {class: 'house-count'}, count),
            h('p', {class: 'house-latest'}, latest),
            w ? h('p', {class: 'house-weather'}, `${w.summary}, ${w.temperatureC < 0 ? `−${Math.abs(w.temperatureC)}` : w.temperatureC}°C`) : null,
            fresh.length ? h('p', {class: 'first-ever'}, `New today: ${fresh.map((b) => b.commonName).join(', ')}`) : null,
            h('span', {class: 'button primary'}, 'See the birds')));
      })),
    ];
  }

  async function dayPage(house, date) {
    const [index, status] = await Promise.all([
      feed(`${house.id}/days/index.json`).catch(() => ({days: []})),
      feed('stations.json').then((s) => s.stations.find((x) => x.id === house.id)).catch(() => null),
    ]);
    const isToday = !date;
    const day = await feed(isToday ? `${house.id}/today.json` : `${house.id}/days/${date}.json`);
    const today = status?.today ?? (isToday ? day.date : date);
    const n = day.birds.length;
    document.title = `${house.label} — the flock`;
    dressFor(house);

    // A quiet morning shows the last day that had visitors, under a plain line.
    let shown = day;
    let quiet = false;
    if (isToday && n === 0 && day.previousDay) {
      shown = await feed(`${house.id}/days/${day.previousDay.date}.json`).catch(() => day);
      quiet = shown !== day;
    }

    const sky = skyState(house, status, isToday);
    const where = h('span', {class: 'where'}, house.label);
    // On a quiet morning the title is about the last day with visitors; a note says none yet today.
    const m = shown.birds.length;
    const title = quiet
      ? h('h1', null, `${word(m)} ${m === 1 ? 'bird' : 'birds'} visited `, where, ` ${dayName(shown.date, today)}`)
      : n === 0
        ? h('h1', null, 'No birds were heard at ', where)
        : h('h1', null, `${word(n)} ${n === 1 ? 'bird' : 'birds'} visited `, where, isToday ? ' today' : '');

    // Other days: the week before the one on screen, each with its bird count.
    const earlier = index.days.filter((d) => d.date < day.date && d.date !== shown.date).slice(0, 7);
    const newer = index.days.filter((d) => d.date > day.date && d.date < today).pop();
    const dayCard = (d) => {
      const diff = dayDiff(today, d.date);
      const name = diff === 1 ? 'Yesterday' : parseDate(d.date).toLocaleDateString('en-CA', {weekday: 'long'});
      const small = parseDate(d.date).toLocaleDateString('en-CA', {month: 'long', day: 'numeric'});
      return h('a', {class: 'day-card', href: to(house, `/${d.date}`)},
        h('span', {class: 'day-name'}, name),
        h('span', {class: 'day-date'}, small),
        h('span', {class: 'day-count'}, `${d.species} ${d.species === 1 ? 'bird' : 'birds'}`));
    };

    return [
      h('header', {class: skyClass(sky), style: sunStyle(sky)},
        scene(sky),
        flocks(shown.birds, isToday ? sky : null),
        houseTabs(house.id),
        h('div', {class: 'day-title wrap'},
          h('p', {class: 'date'}, longDate(day.date)),
          title,
          quiet ? h('p', {class: 'weather-now not-yet'}, 'None yet today') : null,
          weatherLine(sky.weather)),
        perch(shown.birds, isToday ? sky : null, timeOfYear(shown.date, Boolean(status?.southern)))),
      h('div', {class: 'wrap'},
        offlineNote(house, status),
        quiet ? h('h2', {class: 'section-title'}, `Here is who came by ${dayName(shown.date, today)}`) : null,
        milestoneNote(house, shown, isToday),
        yearBanner(house, today),
        shown.birds.length ? birdList(house, shown.birds) : null,
        dayRhythm(house, shown),
        h('nav', {class: 'days', 'aria-label': 'Other days'},
          h('h2', {class: 'section-title'}, isToday ? 'Look back' : 'Other days'),
          !isToday ? h('div', {class: 'actions'},
            h('a', {class: 'button primary', href: to(house)}, 'Back to today'),
            newer ? h('a', {class: 'button', href: to(house, `/${newer.date}`)}, 'The day after') : null) : null,
          earlier.length ? h('div', {class: 'day-cards'}, earlier.map(dayCard)) : null,
          h('p', {class: 'all-birds'}, h('a', {class: 'button', href: to(house, '/birds')},
            status?.speciesEver ? `See all ${status.speciesEver} birds that have visited ${house.label}` : `See every bird that has visited ${house.label}`)))),
      footer(house, day.generatedAt, sky.weather),
    ];
  }

  /** "today", "yesterday", "on Tuesday", "on March 3" (with the year once it is a different one). */
  function whenWords(ymd, today) {
    const diff = dayDiff(today, ymd);
    if (diff <= 0) return 'today';
    if (diff === 1) return 'yesterday';
    if (diff < 7) return `on ${parseDate(ymd).toLocaleDateString('en-CA', {weekday: 'long'})}`;
    const sameYear = ymd.slice(0, 4) === today.slice(0, 4);
    return `on ${parseDate(ymd).toLocaleDateString('en-CA', sameYear ? {month: 'long', day: 'numeric'} : {month: 'long', day: 'numeric', year: 'numeric'})}`;
  }

  /** Every bird a house has ever heard, in a list that can be put in three orders. */
  /** Around the new year, today's page points at the year that has just ended (or is ending). */
  function yearBanner(house, today) {
    const md = today.slice(5);
    const year = md >= '12-26' ? Number(today.slice(0, 4)) : md <= '01-14' ? Number(today.slice(0, 4)) - 1 : null;
    if (!year) return null;
    return h('p', {class: 'year-banner'}, h('a', {class: 'button primary', href: to(house, `/year/${year}`)}, `See ${possessive(house.label)} ${year} in birds`));
  }

  async function yearPage(house, year) {
    const [review, status] = await Promise.all([
      feed(`${house.id}/years/${year}.json`),
      feed('stations.json').then((s) => s.stations.find((x) => x.id === house.id)).catch(() => null),
    ]);
    const sky = skyState(house, status, true);
    document.title = `${possessive(house.label)} ${year} in birds — the flock`;
    dressFor(house);
    const where = h('span', {class: 'where'}, house.label);
    const n = (x) => x.toLocaleString('en-CA');
    const star = (label, bird, words) => bird ? h(slugOf(bird) ? 'a' : 'div', {class: 'year-star', href: slugOf(bird) ? to(house, `/bird/${slugOf(bird)}`) : null},
      tile(bird.speciesKey, bird.commonName),
      h('span', {class: 'roll-words'}, h('span', {class: 'year-label'}, label), h('span', {class: 'roll-name'}, bird.commonName), h('span', {class: 'roll-line'}, words))) : null;
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const top = Math.max(1, ...review.months.map((m) => m.species));
    const best = review.months.reduce((a, b) => (b.species > a.species ? b : a));
    const allNew = review.newSpecies === review.species;
    return [
      h('header', {class: `${skyClass(sky)} sky-short`, style: sunStyle(sky)},
        scene(sky),
        houseTabs(house.id),
        h('div', {class: 'day-title wrap'},
          h('p', {class: 'date'}, `The year ${year}`),
          h('h1', null, `${n(review.species)} different birds visited `, where))),
      h('div', {class: 'wrap year-page'},
        h('p', null, h('a', {class: 'button primary', href: to(house)}, 'Back to today')),
        h('ul', {class: 'year-numbers'},
          h('li', null, h('strong', null, n(review.daysWithBirds)), ' days with birds'),
          h('li', null, h('strong', null, n(review.detections)), ' times a bird was heard'),
          allNew ? null : h('li', null, h('strong', null, n(review.newSpecies)), review.newSpecies === 1 ? ' bird never heard here before' : ' birds never heard here before')),
        h('h2', {class: 'section-title'}, 'The stars of the year'),
        h('div', {class: 'year-stars'},
          star('Most loyal', review.mostLoyal, `Here on ${n(review.mostLoyal?.days ?? 0)} days`),
          review.longestStreak && review.longestStreak.speciesKey !== review.mostLoyal?.speciesKey ? star('Longest run', review.longestStreak, `${n(review.longestStreak.streak)} days in a row`) : null,
          star('Rarest visitor', review.rarest, review.rarest?.days === 1 ? `Just once, on ${monthDay(review.rarest.date)}` : `Only ${word(review.rarest?.days ?? 0).toLowerCase()} days all year`)),
        h('p', {class: 'year-busiest'}, 'The busiest day was ',
          h('a', {href: to(house, `/${review.busiestDay.date}`)}, monthDay(review.busiestDay.date)), `, with ${word(review.busiestDay.species).toLowerCase()} different birds.`),
        h('h2', {class: 'section-title'}, 'Month by month'),
        h('p', null, `${parseDate(`${year}-${String(best.month).padStart(2, '0')}-01`).toLocaleDateString('en-CA', {month: 'long'})} brought the most kinds of bird: ${best.species}.`),
        h('div', {class: 'months', 'aria-hidden': 'true'}, review.months.map((m) => h('span', {class: `hour${m === best ? ' is-peak' : ''}`},
          h('i', {style: `height:${m.species ? Math.max(8, Math.round((m.species / top) * 100)) : 0}%`}), h('b', null, MONTHS[m.month - 1])))),
        !allNew && review.newcomers.length ? [
          h('h2', {class: 'section-title'}, 'New faces'),
          h('ul', {class: 'roll'}, review.newcomers.map((b) => h('li', null, h('a', {class: 'roll-bird', href: to(house, `/bird/${slugOf(b)}`)},
            tile(b.speciesKey, b.commonName),
            h('span', {class: 'roll-words'}, h('span', {class: 'roll-name'}, b.commonName), h('span', {class: 'roll-line'}, `First heard on ${monthDay(b.date)}`))))))] : null,
        h('p', {class: 'all-birds'}, h('a', {class: 'button', href: to(house, '/birds')}, `See every bird that has visited ${house.label}`))),
      footer(house, null, null),
    ];
  }

  async function allBirdsPage(house) {
    const [list, status] = await Promise.all([
      feed(`${house.id}/birds.json`),
      feed('stations.json').then((s) => s.stations.find((x) => x.id === house.id)).catch(() => null),
    ]);
    const today = list.today || status?.today;
    const sky = skyState(house, status, true);
    document.title = `Every bird at ${house.label} — the flock`;
    dressFor(house);

    const orders = {
      often: {label: 'Most often', sort: (a, b) => b.daysHeard - a.daysHeard || b.detections - a.detections},
      recent: {label: 'Most recent', sort: (a, b) => b.lastHeardDate.localeCompare(a.lastHeardDate) || b.daysHeard - a.daysHeard},
      name: {label: 'A to Z', sort: (a, b) => a.commonName.localeCompare(b.commonName)},
    };
    const days = (n) => (n === 1 ? 'one day' : `${n <= 20 ? word(n).toLowerCase() : n} days`);
    const row = (b) => h('li', null,
      h('a', {class: 'roll-bird', href: to(house, `/bird/${slugOf(b)}`)},
        tile(b.speciesKey, b.commonName),
        h('span', {class: 'roll-words'},
          h('span', {class: 'roll-name'}, b.commonName),
          h('span', {class: 'roll-line'}, `Heard on ${days(b.daysHeard)}`),
          h('span', {class: 'roll-line'}, `Last heard ${whenWords(b.lastHeardDate, today)}`))));

    const roll = h('ul', {class: 'roll'});
    const buttons = Object.entries(orders).map(([key, o]) => h('button', {class: 'button', type: 'button', 'data-order': key}, o.label));
    const show = (key) => {
      roll.replaceChildren(...[...list.birds].sort(orders[key].sort).map(row));
      for (const b of buttons) b.setAttribute('aria-pressed', b.dataset.order === key ? 'true' : 'false');
    };
    for (const b of buttons) b.addEventListener('click', () => show(b.dataset.order));
    show('often');

    const first = list.birds.reduce((min, b) => (b.firstHeardDate < min ? b.firstHeardDate : min), today);
    const where = h('span', {class: 'where'}, house.label);
    return [
      h('header', {class: `${skyClass(sky)} sky-short`, style: sunStyle(sky)},
        scene(sky),
        houseTabs(house.id),
        h('div', {class: 'day-title wrap'},
          h('p', {class: 'date'}, `Listening since ${parseDate(first).toLocaleDateString('en-CA', {month: 'long', day: 'numeric', year: 'numeric'})}`),
          h('h1', null, `${list.count} ${list.count === 1 ? 'bird has' : 'birds have'} visited `, where))),
      h('div', {class: 'wrap roll-page'},
        h('p', {class: 'actions'}, h('a', {class: 'button primary', href: to(house)}, 'Back to today'),
          (list.years ?? []).slice(0, 3).map((y) => h('a', {class: 'button', href: to(house, `/year/${y.year}`)}, `The year ${y.year}`))),
        h('div', {class: 'sort', role: 'group', 'aria-label': 'Put the list in order'},
          h('span', {class: 'sort-label'}, 'Show'), buttons),
        roll),
      footer(house, null, null),
    ];
  }

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const hourWords = (hr) => (hr === 0 ? 'midnight' : hr === 12 ? 'noon' : `${hr % 12} ${hr < 12 ? 'in the morning' : hr < 18 ? 'in the afternoon' : 'in the evening'}`);

  /** The map of a bird's year: now first, then the whole year at a touch. */
  function migrationMap(house, species, here, today) {
    const map = species.atlas?.map;
    if (!map || !globalThis.BirdMap) return null;
    const M = globalThis.BirdMap;
    const name = species.commonName;
    const now = M.weekOf(today);
    const pic = art[species.speciesKey];
    const holder = h('div', {class: 'range-map', role: 'img', 'aria-label': `Map of where ${M.many(name)} are found`});
    const title = h('h2', {class: 'section-title'}, 'Where they are now');
    const text = h('p', {class: 'range-story'});
    const chip = h('p', {class: 'range-stage'});
    const line = h('p', {class: 'range-line', 'aria-live': 'off'});
    const when = h('p', {class: 'range-when'});
    const slider = h('input', {type: 'range', min: 0, max: 47, step: 1, value: now, 'aria-label': 'Time of year', oninput: () => { stop(); show(Number(slider.value)); }});
    const play = h('button', {class: 'button', type: 'button', onclick: () => (timer ? stop() : start())}, 'Watch the year');
    const back = h('button', {class: 'button', type: 'button', hidden: true, onclick: () => { stop(); show(now); }}, 'Back to today');
    const section = h('section', {class: 'range'},
      title,
      h('div', {class: 'range-cols'},
        h('div', {class: 'range-words'}, chip, text),
        h('div', {class: 'range-sheet'}, holder,
          h('div', {class: 'range-year'}, slider,
            h('div', {class: 'range-months', 'aria-hidden': 'true'}, 'JFMAMJJASOND'.split('').map((m, i) => h('span', {class: i === Math.floor(now / 4) ? 'is-now' : null}, m)))),
          h('div', {class: 'range-week'}, h('div', null, when, line), h('div', {class: 'range-buttons'}, play, back))),
        h('div', {class: 'range-notes'},
          h('ul', {class: 'range-key', 'aria-label': 'What the colours mean'},
            h('li', {class: 'key-3'}, 'Often met'), h('li', {class: 'key-2'}, 'Sometimes'), h('li', {class: 'key-1'}, 'Now and then')),
          h('p', {class: 'credit'}, 'This shows where people are likely to meet the bird, not the path it flies.'))));

    let view = null, week = now, timer = null, flying = null, resting = null, curve = null;
    const travels = M.journey(map.track) >= 7;
    function show(w) {
      week = w;
      const near = Math.round(w) % 48;
      view?.draw(w);
      slider.value = near;
      slider.setAttribute('aria-valuetext', cap(M.weekName(near)));
      when.textContent = near === now ? 'Today' : cap(M.weekName(near));
      line.textContent = near === now ? (travels ? 'Slide along the months to see where they go.' : 'These birds stay close to home, so little changes.') : M.weekLine({name, map, week: near});
      back.hidden = near === now || Boolean(timer);
      // The bird itself marks the middle of where they all are: flying while they move, standing when they settle.
      if (flying && view) {
        const a = map.track[Math.floor(w) % 48], b = map.track[(Math.floor(w) + 1) % 48];
        const spot = a && b ? view.place([a[0] + (b[0] - a[0]) * (w % 1), a[1] + (b[1] - a[1]) * (w % 1)]) : null;
        const s = M.stage(map.track, near);
        const moving = s && (s.key === 'north' || s.key === 'south');
        for (const [el, on] of [[flying, moving], [resting, !moving]]) {
          el.hidden = !spot || !on;
          if (spot) { el.style.left = `${spot.left * 100}%`; el.style.top = `${spot.top * 100}%`; }
        }
        const ahead = map.track[(near + 3) % 48];
        if (a && ahead && Math.abs(ahead[0] - a[0]) > 60) flying.firstChild.classList.toggle('faces-left', ahead[0] < a[0]);
      }
    }
    function stop() {
      if (timer) cancelAnimationFrame(timer);
      timer = null;
      play.textContent = 'Watch the year';
      if (week % 1) show(Math.round(week) % 48);
      else back.hidden = week === now;
    }
    function start() {
      const from = Math.round(week) % 48, began = performance.now();
      play.textContent = 'Stop';
      const step = (t) => {
        if (!holder.isConnected) { timer = null; return; }
        const gone = (t - began) / 300; // a year in about fifteen seconds
        if (gone >= 48) { timer = null; stop(); show(from); return; }
        timer = requestAnimationFrame(step);
        show((from + Math.max(0, gone)) % 48);
      };
      timer = requestAnimationFrame(step);
    }

    const tell = () => {
      const s = M.story({name, house: house.label, map, curve, week: now});
      title.textContent = s.title;
      text.textContent = s.text;
      chip.textContent = s.stage ? s.stage.text : '';
      chip.hidden = !s.stage;
    };
    tell();
    show(now);
    M.read(map).then((grids) => {
      curve = M.curveAt(map, grids, here?.square ?? null);
      tell();
      const aspect = matchMedia('(max-width: 39.99rem)').matches ? 0.92 : 1;
      view = M.view({map, grids, square: here?.square ?? null, landUrl: '/map-land.json', aspect});
      holder.style.aspectRatio = String(aspect);
      holder.append(view.canvas);
      if (view.square) {
        holder.append(h('span', {class: `range-house${view.square.left > 0.6 ? ' is-left' : ''}`, style: `left:${view.square.left * 100}%;top:${view.square.top * 100}%`}, h('i'), h('b', null, house.label)));
      }
      if (travels && pic?.kind === 'generated' && pic.poses?.flyUp && pic.poses?.flyDown) {
        const size = matchMedia('(max-width: 39.99rem)').matches ? 58 : 74;
        flying = h('span', {class: 'range-bird', hidden: true}, flyer(pic.poses, size, false, 420));
        resting = h('span', {class: 'range-bird is-resting', hidden: true}, h('img', {src: pic.thumbnailUrl || pic.url, alt: '', width: 60, height: 60}));
        holder.append(flying, resting);
      }
      view.ready.then(() => {
        for (const p of view.names()) holder.append(h('span', {class: 'range-name', style: `left:${p.left * 100}%;top:${p.top * 100}%`}, p.name));
        show(week);
      }).catch(() => {});
      new ResizeObserver(() => view.draw(week)).observe(holder);
      section.dispatchEvent(new CustomEvent('curve', {detail: curve}));
    }).catch(() => section.classList.add('is-plain'));
    return section;
  }

  /** What this house knows of the bird: the hours and months it comes, its arrivals and its company. */
  function gardenHabits(house, species, here, today, range) {
    if (!here?.hours) return null;
    const total = here.hours.reduce((a, b) => a + b, 0);
    const parts = [];
    if (total >= 15) {
      const peak = Math.max(...here.hours);
      // The liveliest two hours together, so one lucky hour does not decide it.
      const pair = here.hours.map((n, i) => n + here.hours[(i + 1) % 24] * 0.99);
      const best = pair.indexOf(Math.max(...pair));
      const top = here.hours[best] >= here.hours[(best + 1) % 24] ? best : (best + 1) % 24;
      parts.push(h('div', {class: 'habit'},
        h('h3', null, 'Time of day'),
        h('p', null, `Most often heard around ${hourWords(top)}.`),
        h('div', {class: 'hours', 'aria-hidden': 'true'}, here.hours.map((n, hr) => h('span', {class: `hour${hr === top ? ' is-peak' : ''}`},
          h('i', {style: `height:${n ? Math.max(6, Math.round((n / peak) * 100)) : 0}%`}),
          hr % 6 === 0 ? h('b', null, hr === 0 ? '12 am' : hr === 12 ? 'noon' : `${hr % 12} ${hr < 12 ? 'am' : 'pm'}`) : null)))));
    }
    const heardMonths = here.months.filter(Boolean).length;
    if (heardMonths) {
      const share = here.months.map((n, i) => (here.listening[i] ? n / here.listening[i] : 0));
      const most = Math.max(...share);
      const deaf = here.listening.some((n) => !n);
      const bars = here.months.map((n, i) => h('span', {class: `hour${here.listening[i] ? '' : ' is-deaf'}`},
        h('em'), h('i', {style: `height:${n ? Math.max(6, Math.round((share[i] / most) * 100)) : 0}%`}), h('b', null, 'JFMAMJJASOND'[i])));
      const key = h('p', {class: 'credit'}, `Solid: heard at ${house.label}.${deaf ? ' Striped: not listening yet.' : ''}`);
      // Once the map has loaded, a pale bar behind each month shows when the bird is expected.
      range?.addEventListener('curve', (e) => {
        if (!e.detail) return;
        const mean = Array.from({length: 12}, (_, m) => e.detail.slice(m * 4, m * 4 + 4).reduce((a, b) => a + b, 0) / 4);
        const top = Math.max(...mean);
        if (top < 0.1) return;
        bars.forEach((bar, i) => { bar.firstChild.style.height = `${Math.round((mean[i] / top) * 100)}%`; });
        key.textContent = `Solid: heard at ${house.label}. Pale: when these birds are expected in the area.${deaf ? ' Striped: not listening yet.' : ''}`;
      });
      parts.push(h('div', {class: 'habit'}, h('h3', null, 'Time of year'),
        h('p', null, `Heard on ${here.daysHeard === 1 ? 'one day' : `${here.daysHeard} days`}${heardMonths === 1 ? ` in ${new Date(2026, here.months.findIndex(Boolean), 1).toLocaleDateString('en-CA', {month: 'long'})}` : ` in ${word(heardMonths).toLowerCase()} different months`}.`),
        h('div', {class: 'months has-expected', 'aria-hidden': 'true'}, bars), key));
    }
    const arrivals = here.arrivals ?? [];
    const cameBack = h('p', {class: 'arrivals'});
    const tellArrivals = (dates) => {
      cameBack.hidden = !dates.length;
      cameBack.replaceChildren(h('strong', null, 'Came back: '), `${dates.map((d) => parseDate(d).toLocaleDateString('en-CA', {month: 'long', day: 'numeric', year: 'numeric'})).join('; ')}.`);
    };
    tellArrivals(range ? [] : arrivals);
    // Not when hardly any are about, which is when a different bird is mistaken for this one.
    range?.addEventListener('curve', (e) => {
      const M = globalThis.BirdMap;
      tellArrivals(!e.detail ? arrivals : M.seasons(e.detail)[0]?.all ? [] : arrivals.filter((d) => e.detail[M.weekOf(d)] >= 0.15));
    });
    const company = here.companions ?? [];
    if (!parts.length && !arrivals.length && !company.length) return null;
    return h('section', {class: 'habits'},
      h('h2', {class: 'section-title'}, `Its habits at ${house.label}`),
      h('div', {class: 'habit-cols'}, parts),
      cameBack,
      company.length ? h('div', {class: 'company'},
        h('h3', null, 'Often heard with'),
        h('div', {class: 'company-row'}, company.map((c) => h('a', {class: 'company-bird', href: to(house, `/bird/${slugOf(c)}`)}, tile(c.speciesKey, c.commonName, 120), h('span', null, c.commonName))))) : null);
  }

  async function birdPage(house, slug) {
    const [species, status, todayFeed] = await Promise.all([
      feed(`species/${slug}.json`),
      feed('stations.json').then((s) => s.stations.find((x) => x.id === house.id)).catch(() => null),
      feed(`${house.id}/today.json`).catch(() => null),
    ]);
    // A clean recording from xeno-canto, when the site has them.
    references ??= await feed('references.json').then((r) => r.references || {}).catch(() => ({}));
    const reference = references[slug];
    const here = species.houses?.[house.id];
    const today = status?.today ?? here?.days?.[0]?.date;
    const wiki = species.wikipedia;
    const pic = art[species.speciesKey];
    const heardToday = todayFeed?.birds?.find((b) => b.speciesKey === species.speciesKey);
    document.title = `${species.commonName} — the flock`;
    dressFor(house);
    const elsewhere = stations.filter((s) => s.id !== house.id && species.houses?.[s.id]);
    const monthDay = (iso) => new Date(iso).toLocaleDateString('en-CA', {timeZone: house.timezone, month: 'long', day: 'numeric', year: 'numeric'});

    const range = migrationMap(house, species, here, today);
    const quick = globalThis.BirdMap?.facts(species.atlas, pic?.lengthCm) ?? [];
    // Heard at a time of year when hardly any are about: more likely a mistake than a marvel.
    const doubt = h('p', {class: 'note', hidden: true});
    range?.addEventListener('curve', (e) => {
      const last = here?.days?.[0]?.date;
      const M = globalThis.BirdMap;
      if (!e.detail || !last || Math.max(...e.detail) < 0.35) return;
      const w = M.weekOf(last);
      if (Math.max(...[-1, 0, 1].map((i) => e.detail[(w + i + 48) % 48])) >= 0.07) return;
      doubt.textContent = `It would be unusual to hear this bird around ${house.label} in ${M.weekName(w)}, so the latest visit may have been a different bird.`;
      doubt.hidden = false;
    });
    // The newest recording still kept, when there is none from today.
    const kept = !heardToday && here?.clip ? {commonName: species.commonName, clip: here.clip} : null;

    return [
      h('header', {class: `bird-band ${tileClass(species.speciesKey).replace('tile ', '')}`},
        h('div', {class: 'wrap'},
          h('p', null, h('a', {class: 'button', href: to(house)}, `Back to ${house.label}`)),
          h('div', {class: 'bird-hero'},
            h('div', {class: 'bird-hero-words'},
              h('h1', null, species.commonName),
              h('p', {class: 'latin'}, species.scientificName),
              species.atlas?.fr ? h('p', {class: 'french'}, 'In French, ', h('span', {lang: 'fr'}, cap(species.atlas.fr))) : null,
              wiki?.description && !/^species of (\w+ )?bird$/i.test(wiki.description) ? h('p', {class: 'kind'}, wiki.description) : null,
              heardToday || kept || reference ? h('div', {class: 'actions'},
                kept ? hearButton(kept, {label: `Hear it ${dayName(here.clip.date, today).replace(/^on \w+, /, 'on ')}`}) : null,
                heardToday ? hearButton(heardToday, reference ? {label: 'Hear it in the garden'} : {}) : null,
                reference ? hearButton({commonName: species.commonName, clip: {audioUrl: reference.audioUrl}}, {label: `Hear a clear ${reference.kind}`, plain: Boolean(heardToday || kept)}) : null) : null),
            pic?.kind === 'photo' ? h('img', {class: 'bird-portrait is-photo', src: pic.url, alt: `${species.commonName}, photograph`})
              : pic ? h('img', {class: 'bird-portrait', src: pic.url, alt: `${species.commonName}, illustration`, width: 512, height: 512}) : null))),
      h('article', {class: 'bird-page wrap'},
        wiki
          ? h('section', {class: 'about'},
              h('div', {class: 'about-words'},
                h('h2', {class: 'section-title'}, 'About this bird'),
                h('p', null, wiki.extract),
                h('p', null, h('a', {class: 'button', href: wiki.url, rel: 'noopener'}, 'Read more on Wikipedia'))),
              wiki.photo && pic?.kind !== 'photo' ? h('figure', {class: 'photo-figure'},
                h('img', {src: wiki.photo.url, alt: `${species.commonName}, photograph`, width: wiki.photo.width, height: wiki.photo.height, loading: 'lazy'})) : null)
          : null,
        here
          ? h('ul', {class: 'facts'},
              h('li', null, h('strong', null, `${here.daysHeard} ${here.daysHeard === 1 ? 'day' : 'days'}`), ` heard at ${house.label}`),
              h('li', null, h('strong', null, monthDay(here.firstHeardAt)), ' first visit'),
              h('li', null, h('strong', null, monthDay(here.lastHeardAt)), ' latest visit'))
          : h('p', {class: 'note'}, `This bird has not been heard at ${house.label} yet.`),
        doubt,
        range,
        quick.length
          ? h('section', null,
              h('h2', {class: 'section-title'}, 'At a glance'),
              h('ul', {class: 'facts glance'}, quick.map((q) => h('li', null, h('strong', null, q.value), ` ${q.label}`))))
          : null,
        gardenHabits(house, species, here, today, range),
        here
          ? h('section', null,
              h('h2', {class: 'section-title'}, `Visits to ${house.label}`),
              h('ul', {class: 'visit-days'}, here.days.slice(0, 10).map((d) => {
                const name = dayName(d.date, today).replace(/^on /, '');
                const many = d.visitCount > 1 && d.firstHeardLocal !== d.lastHeardLocal;
                return h('li', null,
                  h('a', {href: to(house, `/${d.date}`)}, name.charAt(0).toUpperCase() + name.slice(1)),
                  h('span', {class: 'visit-when'}, many ? `${clock(d.firstHeardLocal)} to ${clock(d.lastHeardLocal)}` : `at ${clock(d.firstHeardLocal)}`),
                  h('span', {class: 'day-count'}, d.visitCount === 1 ? 'one visit' : `${word(d.visitCount).toLowerCase()} visits`));
              })))
          : null,
        elsewhere.length
          ? h('section', null,
              h('h2', {class: 'section-title'}, 'Also heard at'),
              h('div', {class: 'actions'}, elsewhere.map((s) => h('a', {class: 'button', href: to(s, `/bird/${slug}`)}, s.label))))
          : null,
        // Every credit in one place, out of the way of the reading.
        species.atlas || reference || wiki
          ? h('section', {class: 'sources'},
              species.atlas?.ebird ? h('p', null, h('a', {class: 'button', href: `https://ebird.org/species/${encodeURIComponent(species.atlas.ebird)}`, rel: 'noopener'}, 'Maps and photos on eBird')) : null,
              h('h2', null, 'Where this comes from'),
              h('ul', null,
                wiki ? h('li', null, wiki.photo ? 'Description and photograph: ' : 'Description: ', h('a', {href: wiki.url, rel: 'noopener'}, 'Wikipedia'), '. The text is licensed ',
                  h('a', {href: 'https://creativecommons.org/licenses/by-sa/4.0/', rel: 'noopener license'}, 'CC BY-SA 4.0'), '.') : null,
                reference ? h('li', null, `Clear ${reference.kind}: recorded by `, h('a', {href: reference.pageUrl, rel: 'noopener'}, reference.recordist), ', from xeno-canto (',
                  h('a', {href: reference.licenceUrl, rel: 'noopener license'}, 'licence'), ').') : null,
                range ? h('li', null, 'Map: ', h('a', {href: 'https://github.com/birdnet-team/geomodel', rel: 'noopener'}, 'BirdNET Geomodel'), ', with coastlines from ',
                  h('a', {href: 'https://www.naturalearthdata.com', rel: 'noopener'}, 'Natural Earth'), '.') : null,
                species.atlas ? h('li', null, 'Weight and food: EltonTraits 1.0. French name and world status: Wikidata.') : null,
                species.atlas?.population ? h('li', null, 'Changes in numbers: North American Breeding Bird Survey, counted each year by volunteers. Contains information licensed under the Open Government Licence – Canada.') : null))
          : null),
      footer(house, null),
    ];
  }

  // ---- birds that behave like birds ------------------------------------------------
  //
  // Everything here is decoration: with reduced motion (or ?still=1) none of it runs
  // and the birds simply stand, or sleep, where they are.
  //
  // Each bird is one flat drawing, so the whole bird moves, hinged at its feet. A bird
  // that also has flight drawings (two ends of a wingbeat) can fly in and, if it is a
  // hummingbird, hover.

  const calmNow = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('is-still');
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const between = (lo, hi) => lo + Math.random() * (hi - lo);

  /** One small movement each, as keyframes for the rig. `d` is +1 for a bird facing right, -1 facing left. */
  const MOVES = {
    hop: (d) => ({ms: 520, frames: [
      {transform: 'none'}, {transform: 'scale(1.03, 0.96)', offset: 0.16},
      {transform: 'translateY(-14%) scale(0.98, 1.03)', offset: 0.5, easing: 'ease-in'},
      {transform: 'scale(1.04, 0.95)', offset: 0.84}, {transform: 'none'}]}),
    bob: (d) => ({ms: 520, frames: [{transform: 'none'}, {transform: `rotate(${6 * d}deg)`, offset: 0.4}, {transform: `rotate(${-1 * d}deg)`, offset: 0.75}, {transform: 'none'}]}),
    look: (d) => ({ms: 1500, frames: [{transform: 'none'}, {transform: `rotate(${-6 * d}deg)`, offset: 0.14}, {transform: `rotate(${-6 * d}deg)`, offset: 0.72}, {transform: 'none', offset: 0.86}, {transform: 'none'}]}),
    shuffle: (d) => ({ms: 900, frames: [
      {transform: 'none'}, {transform: `translate(${4 * d}%, -4%)`, offset: 0.15}, {transform: `translate(${8 * d}%, 0)`, offset: 0.3},
      {transform: `translate(${8 * d}%, 0)`, offset: 0.62}, {transform: `translate(${4 * d}%, -4%)`, offset: 0.78}, {transform: 'none'}]}),
    ruffle: () => ({ms: 700, frames: [
      {transform: 'none'}, {transform: 'scale(1.07, 1.03) rotate(-2deg)', offset: 0.2}, {transform: 'scale(1.08, 1.03) rotate(2deg)', offset: 0.4},
      {transform: 'scale(1.07, 1.03) rotate(-2deg)', offset: 0.6}, {transform: 'scale(1.03, 1.01) rotate(1deg)', offset: 0.8}, {transform: 'none'}]}),
    // Shaking the rain off: a quick twist one way and the other.
    shake: () => ({ms: 560, frames: [0, -7, 7, -6, 6, -4, 3, 0].map((r) => ({transform: `rotate(${r}deg)`}))}),
    shiver: () => ({ms: 480, frames: [0, 1.6, -1.6, 1.4, -1.4, 1, -1, 0].map((x) => ({transform: `translateX(${x}%) scale(1.03, 1.01)`}))}),
  };

  /**
   * Two drawings of a bird in flight, stacked so the body stays put while they swap.
   * @param {{flyUp: any, flyDown: any}} poses
   * @param {number} width on-screen width of the bird, bill to tail, in px
   * @param {boolean} faceLeft
   * @param {number} beatMs one whole wingbeat
   */
  function flyer(poses, width, faceLeft, beatMs) {
    const frame = (pose, cls) => h('img', {class: `fly-frame ${cls}`, src: pose.url, alt: '', decoding: 'async',
      style: `width:${width}px;top:${(-pose.bodyY * pose.ratio * width).toFixed(1)}px`});
    return h('span', {class: `flyer${faceLeft ? ' faces-left' : ''}`, style: `--beat:${beatMs}ms;width:${width}px`},
      frame(poses.flyUp, 'fly-up'), frame(poses.flyDown, 'fly-down'));
  }

  const beatFor = (key) => (/hummingbird/.test(key) ? 70 : (art[key]?.lengthCm ?? 20) > 40 ? 300 : (art[key]?.lengthCm ?? 20) > 24 ? 230 : 170);

  /**
   * A bird arrives: it flies in from off the side of the page and lands on its spot.
   * @param {HTMLElement} root the .perch
   * @param {HTMLElement} bird the .perch-bird, already in its place
   * @param {boolean} [brisk] a quicker flight, for when the whole branch arrives at once
   */
  function flyIn(root, bird, brisk) {
    const rig = bird.querySelector('.rig');
    const pic = art[bird.dataset.key];
    if (!rig || !pic || calmNow()) return;
    const faceLeft = bird.classList.contains('faces-left');
    const box = root.getBoundingClientRect();
    const spot = rig.getBoundingClientRect();
    if (!spot.width) return;
    // Arrive from the side the bird has its back to, so it flies the way it faces.
    const fromX = faceLeft ? box.right + spot.width : box.left - spot.width * 1.5;
    const dx = fromX - (spot.left + spot.width / 2);
    const dy = -Math.min(260, Math.max(120, box.width * 0.22));
    const ms = Math.min(2600, 1100 + Math.abs(dx) * 1.4) * (brisk ? 0.6 : 1);
    const land = () => {
      bird.classList.remove('is-arriving');
      const m = MOVES.hop(1);
      rig.animate(m.frames.slice(2), {duration: 340, easing: 'ease-out'});
    };
    bird.classList.add('is-arriving');
    if (!pic.poses?.flyUp) {
      // No flight drawings for this bird: it glides in as it is.
      bird.classList.remove('is-arriving');
      rig.animate([
        {transform: `translate(${dx}px, ${dy}px) rotate(${faceLeft ? 8 : -8}deg)`, opacity: 0},
        {opacity: 1, offset: 0.12},
        {transform: `translate(${dx * 0.25}px, ${dy * 0.12}px) rotate(${faceLeft ? 3 : -3}deg)`, offset: 0.78, easing: 'ease-out'},
        {transform: 'none'}], {duration: ms, easing: 'cubic-bezier(0.3, 0.1, 0.3, 1)'}).finished.then(() => rig.animate(MOVES.hop(1).frames.slice(2), {duration: 340})).catch(() => {});
      return;
    }
    const sprite = flyer(pic.poses, spot.height * 0.95, faceLeft, beatFor(bird.dataset.key));
    sprite.style.left = `${spot.left + spot.width / 2 - box.left}px`;
    sprite.style.top = `${spot.top + spot.height * 0.5 - box.top}px`;
    root.append(sprite);
    sprite.animate([
      {transform: `translate(${dx}px, ${dy}px)`},
      // A last flare upward before the feet go down.
      {transform: `translate(${dx * 0.12}px, ${-spot.height * 0.42}px)`, offset: 0.82, easing: 'ease-in-out'},
      {transform: `translate(0, ${-spot.height * 0.08}px)`}], {duration: ms, easing: 'cubic-bezier(0.25, 0.1, 0.35, 1)'})
      .finished.catch(() => {}).then(() => { sprite.remove(); land(); });
  }

  /** A hummingbird never just sits: it lifts off, hangs in the air with its wings a blur, and settles again. */
  function hover(bird) {
    const rig = bird.querySelector('.rig');
    const pic = art[bird.dataset.key];
    const spot = rig.getBoundingClientRect();
    if (!pic?.poses?.flyUp || !spot.width) return rig.animate(MOVES.hop(1).frames, {duration: 420});
    const faceLeft = bird.classList.contains('faces-left');
    const sprite = flyer(pic.poses, spot.height * 0.95, faceLeft, 70);
    sprite.classList.add('in-rig');
    sprite.style.left = '50%';
    sprite.style.top = '50%';
    rig.append(sprite);
    bird.classList.add('is-hovering');
    const up = spot.height * between(0.35, 0.8);
    const side = spot.width * between(-0.35, 0.35);
    const ms = between(1500, 2600);
    return sprite.animate([
      {transform: 'translate(0, 0)'},
      {transform: `translate(${side * 0.4}px, ${-up}px)`, offset: 0.18, easing: 'ease-in-out'},
      {transform: `translate(${side}px, ${-up * 1.08}px)`, offset: 0.45, easing: 'ease-in-out'},
      {transform: `translate(${side * 0.3}px, ${-up * 0.9}px)`, offset: 0.78, easing: 'ease-in'},
      {transform: 'translate(0, 0)'}], {duration: ms})
      .finished.catch(() => {}).then(() => { sprite.remove(); bird.classList.remove('is-hovering'); });
  }

  let stopBirds = () => {};

  /**
   * Bring a branch to life: every few seconds one awake bird does one small thing. Mostly
   * a look or a bob; a hop or a shuffle is the exception, so the branch reads as calm.
   * Small birds fidget more than big ones; cold makes them shiver, rain makes them shake.
   * @param {HTMLElement | null} root the .perch
   */
  function startBirds(root) {
    stopBirds();
    if (!root || calmNow() || typeof root.animate !== 'function') return;
    const busy = new WeakSet();
    let timer = null;
    let onScreen = true;
    const watcher = 'IntersectionObserver' in window ? new IntersectionObserver((es) => { onScreen = es[es.length - 1].isIntersecting; }) : null;
    watcher?.observe(root);
    const wet = root.classList.contains('is-wet');
    const freezing = root.classList.contains('is-freezing');
    const act = () => {
      timer = setTimeout(act, between(2600, 6200));
      if (document.hidden || !onScreen) return;
      const awake = [...root.querySelectorAll('.perch-bird:not(.is-asleep):not(.is-arriving)')].filter((b) => b.offsetParent && !busy.has(b));
      if (!awake.length) return;
      // A chickadee is picked more often than a heron, but everyone gets a turn.
      const weights = awake.map((b) => (b.classList.contains('is-restless') ? 3 : 1) * Math.max(0.6, Math.sqrt(22 / (art[b.dataset.key]?.lengthCm ?? 22))));
      let roll = Math.random() * weights.reduce((t, w) => t + w, 0);
      const bird = awake.find((_, i) => (roll -= weights[i]) <= 0) ?? awake[0];
      const rig = bird.querySelector('.rig');
      const d = bird.classList.contains('faces-left') ? -1 : 1;
      const big = (art[bird.dataset.key]?.lengthCm ?? 20) > 40;
      let done;
      if (bird.classList.contains('is-restless') && Math.random() < 0.6) done = hover(bird);
      else {
        const options = bird.classList.contains('is-night-bird') ? ['look', 'look', 'bob']
          : wet && Math.random() < 0.5 ? ['shake']
          : freezing && Math.random() < 0.5 ? ['shiver', 'ruffle']
          : big ? ['look', 'look', 'look', 'bob', 'ruffle']
          : ['look', 'look', 'look', 'bob', 'bob', 'ruffle', 'hop', 'shuffle'];
        const m = MOVES[pick(options)](d);
        done = rig.animate(m.frames, {duration: m.ms * (big ? 1.25 : 1), easing: 'ease-in-out'}).finished;
      }
      busy.add(bird);
      Promise.resolve(done).catch(() => {}).then(() => busy.delete(bird));
    };
    timer = setTimeout(act, 3500);
    stopBirds = () => {
      clearTimeout(timer);
      watcher?.disconnect();
      for (const el of root.querySelectorAll('.flyer')) el.remove();
      stopBirds = () => {};
    };
  }

  /** A bird leaves the branch: the reverse of flying in. Its place stays empty until flyIn brings it back. */
  function flyOut(root, bird, carrying) { // carrying: an optional function that adds something to the flying bird
    const rig = bird.querySelector('.rig');
    const pic = art[bird.dataset.key];
    if (!rig || !pic || calmNow() || bird.classList.contains('is-arriving')) return Promise.resolve(false);
    const faceLeft = bird.classList.contains('faces-left');
    const box = root.getBoundingClientRect();
    const spot = rig.getBoundingClientRect();
    const dx = (faceLeft ? box.left - spot.width * 1.5 : box.right + spot.width) - (spot.left + spot.width / 2);
    const dy = -Math.min(300, Math.max(140, box.width * 0.25));
    bird.classList.add('is-arriving');
    if (!pic.poses?.flyUp) return Promise.resolve(true);
    const sprite = flyer(pic.poses, spot.height * 0.95, faceLeft, beatFor(bird.dataset.key));
    carrying?.(sprite, pic.poses, spot.height * 0.95, faceLeft);
    sprite.style.left = `${spot.left + spot.width / 2 - box.left}px`;
    sprite.style.top = `${spot.top + spot.height * 0.5 - box.top}px`;
    root.append(sprite);
    return sprite.animate([{transform: 'translate(0, 0)'}, {transform: `translate(${dx * 0.15}px, ${dy * 0.5}px)`, offset: 0.25, easing: 'ease-in'}, {transform: `translate(${dx}px, ${dy}px)`}],
      {duration: Math.min(2400, 1000 + Math.abs(dx) * 1.3), easing: 'cubic-bezier(0.4, 0, 0.7, 0.6)'}).finished.catch(() => {}).then(() => { sprite.remove(); return true; });
  }

  // ---- Easter eggs ------------------------------------------------------------------
  // Small surprises. None of them carries information, and none runs with movement off.

  /**
   * Where a flying bird's bill ends, read from the drawing itself. Flight drawings are cropped
   * to the bird and face right, so the bill is whatever touches the right-hand edge.
   * @returns {Promise<number | null>} how far down the picture the tip of the bill is, 0 to 1
   */
  const billCache = new Map();
  function billOf(url) {
    if (!billCache.has(url)) {
      billCache.set(url, new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          try {
            const W = 160, H = Math.max(1, Math.round(W * img.naturalHeight / img.naturalWidth));
            const c = document.createElement('canvas');
            c.width = W; c.height = H;
            const g = c.getContext('2d', {willReadFrequently: true});
            g.drawImage(img, 0, 0, W, H);
            const a = g.getImageData(0, 0, W, H).data;
            for (let x = W - 1; x > W * 0.8; x--) {
              let sum = 0, n = 0;
              for (let y = 0; y < H; y++) if (a[(y * W + x) * 4 + 3] > 90) { sum += y; n++; }
              if (n) return resolve((sum / n + 0.5) / H);
            }
            resolve(null);
          } catch { resolve(null); }
        };
        img.onerror = () => resolve(null);
        img.src = url;
      }));
    }
    return billCache.get(url);
  }

  const CORVID = /\b(crow|raven|magpie|jay|nutcracker)\b/i;
  /** Three quick taps on a crow: it takes off with something shiny, and comes back later without it. */
  function crowHeist(root, bird) {
    if (calmNow() || bird.classList.contains('is-arriving') || bird.classList.contains('is-asleep')) return;
    // The star goes in its bill. Each flight drawing holds the bill at a slightly different
    // height, so each gets its own star and they swap with the wingbeat.
    const carry = (sprite, poses, width, faceLeft) => {
      const size = Math.max(15, width * 0.2);
      for (const [name, cls] of [['flyUp', 'fly-up'], ['flyDown', 'fly-down']]) {
        const pose = poses[name];
        const held = h('span', {class: `carried ${cls}`, style: `width:${size.toFixed(1)}px;left:${(faceLeft ? -size * 0.2 : width + size * 0.2).toFixed(1)}px;top:0`},
          svg('svg', {class: 'loot', viewBox: '0 0 24 24'}, svg('path', {d: 'M12 1 l2.6 7.2 l7.4 0.4 l-5.8 4.6 l2 7.3 l-6.2 -4.2 l-6.2 4.2 l2 -7.3 l-5.8 -4.6 l7.4 -0.4 z'})));
        // Behind the drawings, so the tip of the bill closes over it.
        sprite.prepend(held);
        billOf(pose.url).then((y) => { if (y != null) held.style.top = `${((y - pose.bodyY) * pose.ratio * width).toFixed(1)}px`; });
      }
    };
    // The shiny thing is the sun or moon's own glint: it dims while the crow has it.
    const orb = document.querySelector('.sky .orb');
    orb?.classList.add('is-robbed');
    flyOut(root, bird, carry).then((left) => {
      if (!left) return orb?.classList.remove('is-robbed');
      setTimeout(() => { orb?.classList.remove('is-robbed'); if (bird.isConnected) flyIn(root, bird); }, 6500);
    });
  }

  /** Very occasionally a cat's tail comes up behind the hill, and every bird that is awake clears off until it has gone. */
  function catVisit(root) {
    const sky = root.closest('.sky');
    if (!sky || calmNow() || sky.querySelector('.cat-tail')) return;
    // The family's own tabby, drawn like the birds: she sits behind the hill with her tail up.
    const tail = h('img', {class: 'cat-tail', src: '/cat-tail.webp', alt: '', width: 220, height: 542});
    const ears = h('img', {class: 'cat-ears', src: '/cat-head.webp', alt: '', width: 360, height: 554});
    // The tail first, so the cat herself is drawn in front of it.
    sky.append(tail, ears);
    const birds = [...root.querySelectorAll('.perch-bird:not(.is-asleep)')].filter((b) => b.offsetParent);
    birds.forEach((b, i) => setTimeout(() => flyOut(root, b), 500 + i * 140));
    setTimeout(() => { tail.classList.add('is-leaving'); ears.classList.add('is-leaving'); }, 7000);
    setTimeout(() => { tail.remove(); ears.remove(); birds.forEach((b, i) => setTimeout(() => { if (b.isConnected) flyIn(root, b); }, i * 600)); }, 8600);
  }

  /** In heavy rain one bird has had the sense to bring an umbrella. */
  function umbrella(root) {
    const bird = [...root.querySelectorAll('.perch-bird')].filter((b) => b.offsetParent)[1] ?? root.querySelector('.perch-bird');
    const rig = bird?.querySelector('.rig');
    const shown = bird?.querySelector('.pose-asleep') || bird?.querySelector('.pose-perched');
    if (!rig || !shown) return;
    headOf(shown.currentSrc || shown.src).then((head) => {
      if (!rig.isConnected || rig.querySelector('.umbrella')) return;
      const at = head ?? {x: 0.5, y: 0.12, w: 0.25};
      const x = bird.classList.contains('faces-left') ? 1 - at.x : at.x;
      rig.append(svg('svg', {class: 'umbrella', viewBox: '0 0 60 60', style: `left:${(x * 100).toFixed(1)}%;top:${(at.y * 100).toFixed(1)}%;width:${Math.max(34, at.w * 260).toFixed(0)}%`},
        svg('path', {class: 'brolly-top', d: 'M2 30 Q30 -6 58 30 Q51 24 44 30 Q37 24 30 30 Q23 24 16 30 Q9 24 2 30 Z'}),
        svg('path', {class: 'brolly-stick', d: 'M30 28 V52 q0 5 -5 5'})));
    });
  }

  /** Owls turn their head towards the pointer. With no pointer (a tablet) they simply look about now and then. */
  let stopWatching = () => {};
  function watchfulOwls(root) {
    stopWatching();
    const owls = [...root.querySelectorAll('.perch-bird')].filter((b) => b.querySelector('.pose-look'));
    if (!owls.length) return;
    const look = (owl, side) => { owl.classList.toggle('looks-left', side < 0); owl.classList.toggle('looks-right', side > 0); };
    const onMove = (e) => {
      for (const owl of owls) {
        const r = owl.getBoundingClientRect();
        const dx = e.clientX - (r.left + r.width / 2);
        // The drawings are of a bird facing right; a bird flipped to face left has its drawings flipped too.
        const side = Math.abs(dx) < r.width * 0.7 ? 0 : Math.sign(dx) * (owl.classList.contains('faces-left') ? -1 : 1);
        look(owl, side);
      }
    };
    const idle = setInterval(() => {
      if (document.hidden || matchMedia('(hover: hover)').matches) return;
      const owl = pick(owls);
      look(owl, pick([-1, 1]));
      setTimeout(() => look(owl, 0), 2200);
    }, 9000);
    addEventListener('pointermove', onMove, {passive: true});
    stopWatching = () => { removeEventListener('pointermove', onMove); clearInterval(idle); stopWatching = () => {}; };
  }

  /** Which birds were on which branch at the last look, so a newcomer can be flown in. */
  let lastPerch = {page: '', keys: new Set()};
  let flownIn = false;

  /** After each render: start the fidgeting, and fly in any bird that was not there a moment ago. */
  function wakeBirds(pageKey, quiet) {
    const root = app.querySelector('.perch');
    const birds = root ? [...root.querySelectorAll('.perch-bird')] : [];
    const keys = new Set(birds.map((b) => b.dataset.key));
    const demo = new URLSearchParams(location.search).get('demo') === 'arrive' && quiet !== true;
    // Opening today's page: everyone who is awake flies in, quickly, one after another. Once per
    // visit to the site, so moving between pages does not replay it every time.
    const entrance = !demo && quiet !== true && !flownIn && root?.dataset.today === '1' && !calmNow();
    if (entrance) flownIn = true;
    const arrivals = demo ? birds
      : entrance ? birds.filter((b) => !b.classList.contains('is-asleep'))
      : quiet === true && lastPerch.page === pageKey ? birds.filter((b) => !lastPerch.keys.has(b.dataset.key)) : [];
    lastPerch = {page: pageKey, keys};
    startBirds(root);
    stopWatching();
    if (root) watchfulOwls(root);
    if (root?.classList.contains('holiday-hats')) dressBirds(root);
    const egg = new URLSearchParams(location.search).get('egg');
    if (root && (egg === 'umbrella' || (root.classList.contains('is-wet') && /heavy|thunder/i.test(root.dataset.weather || '')))) umbrella(root);
    // The cat: about one visit in forty to today's page, half a minute in. Never at night, when the birds are asleep.
    if (root && quiet !== true && !root.classList.contains('is-night') && root.dataset.today === '1' && (egg === 'cat' || Math.random() < 0.025)) {
      setTimeout(() => { if (root.isConnected) catVisit(root); }, egg === 'cat' ? 2500 : 30000);
    }
    if (!root || calmNow()) return;
    if (demo || entrance) root.classList.add('is-demo');
    arrivals.filter((b) => b.offsetParent).forEach((b, i) => {
      b.classList.add('is-arriving');
      setTimeout(() => { if (b.isConnected) flyIn(root, b, entrance); }, (demo ? 900 : entrance ? 150 : 300) + i * (demo ? 1300 : entrance ? 260 : 700));
    });
  }

  // ---- routing ---------------------------------------------------------------

  // The sky only animates while it is on screen.
  const skyWatcher = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => { for (const e of entries) e.target.classList.toggle('is-offscreen', !e.isIntersecting); })
    : null;

  /** @param {boolean} [quiet] a background refresh: keep the reader's place, skip entrance animations */
  // ---- The browser's own bar ---------------------------------------------------------
  // Browsers that colour their bar to match the page (Safari's "Show color in tab bar",
  // Chrome on Android, the page saved to a home screen) get the colour painted at the very
  // top: the sky, with any cloud or smoke over it, or a bird page's band.

  /** "rgb(1, 2, 3)" or "rgba(1, 2, 3, 0.5)" → [r, g, b, a]; anything else → null. */
  function rgbaOf(text) {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(text || '');
    if (!m) return null;
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return [+m[1], +m[2], +m[3], a];
  }

  /** The colour at the top edge of the page, as #rrggbb. */
  function topColour() {
    const top = app.firstElementChild;
    if (!top) return null;
    const read = (value) => {
      const probe = h('i', {style: `position:absolute;width:0;height:0;background-color:${value}`});
      top.append(probe);
      const c = rgbaOf(getComputedStyle(probe).backgroundColor);
      probe.remove();
      return c;
    };
    let c = top.classList.contains('sky') ? read('var(--sky-top)') : rgbaOf(getComputedStyle(top).backgroundColor);
    if (!c || c[3] === 0) c = rgbaOf(getComputedStyle(document.body).backgroundColor);
    if (!c) return null;
    // Cloud and smoke are see-through layers over the sky: lay them on in order.
    for (const layer of top.matches('.sky') ? top.querySelectorAll('.veil, .smoke') : []) {
      const s = getComputedStyle(layer);
      const over = rgbaOf(s.backgroundImage) ?? rgbaOf(s.backgroundColor);
      if (!over || !over[3]) continue;
      c = c.map((v, i) => (i < 3 ? over[i] * over[3] + v * (1 - over[3]) : 1));
    }
    return '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  }

  // Safari 26 no longer reads theme-color. It takes the colour of a full-width fixed element
  // at the top edge instead, so Safari gets one: almost all of it above the window, leaving a
  // five-pixel strip of the sky's own colour that runs into the tinted bar.
  const newSafari = (() => {
    const ua = navigator.userAgent;
    const v = /Version\/(\d+)[\d.]* (?:Mobile\/\S+ )?Safari\//.exec(ua);
    return Boolean(v) && Number(v[1]) >= 26 && !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome|Chromium|Android/.test(ua);
  })();
  let tintBar = null;

  function tintBrowser() {
    const colour = topColour();
    if (!colour) return;
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) document.head.append(meta = h('meta', {name: 'theme-color'}));
    meta.setAttribute('content', colour);
    if (!newSafari || (tintBar?.isConnected && tintBar.dataset.colour === colour)) return;
    // A new element each time: Safari keeps the colour it first read from an element.
    const bar = h('div', {class: 'browser-tint', 'aria-hidden': 'true', 'data-colour': colour, style: `background-color:${colour}`});
    if (tintBar?.isConnected) tintBar.replaceWith(bar);
    else document.body.append(bar);
    tintBar = bar;
  }

  async function render(quiet) {
    stopAudio();
    clearTimeout(refreshTimer);
    const parts = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    try {
      if (!stations.length) {
        const [s, a] = await Promise.all([feed('stations.json'), feed('illustrations.json').catch(() => ({illustrations: {}}))]);
        stations = s.stations;
        siteAnimations = s.site?.animations !== false;
        applyMotion();
        art = a.illustrations || {};
      }
      // On a house's own address the path starts after the house; elsewhere the first part names it.
      const own = ownHouse();
      const house = own || stations.find((s) => s.id === parts[0]);
      const rest = own ? (parts[0] === own.id ? parts.slice(1) : parts) : parts.slice(1);
      let page;
      let isToday = false;
      if (!house) page = await housesPage();
      else if (rest[0] === 'bird' && /^[a-z0-9-]+$/.test(rest[1] || '')) page = await birdPage(house, rest[1]);
      else if (rest[0] === 'birds') page = await allBirdsPage(house);
      else if (rest[0] === 'year' && /^\d{4}$/.test(rest[1] || '')) page = await yearPage(house, rest[1]);
      else if (/^\d{4}-\d{2}-\d{2}$/.test(rest[0] || '')) page = await dayPage(house, rest[0]);
      else { page = await dayPage(house, null); isToday = true; }
      const keepScroll = quiet === true ? window.scrollY : null;
      app.classList.toggle('is-refresh', quiet === true);
      skyWatcher?.disconnect();
      stopBirds();
      app.replaceChildren(...page.filter(Boolean));
      tintBrowser();
      wakeBirds(location.pathname, quiet);
      for (const sky of app.querySelectorAll('.sky')) skyWatcher?.observe(sky);
      if (keepScroll !== null) window.scrollTo({top: keepScroll, behavior: 'instant'});
      if (!house) isToday = true;
      // A kitchen screen stays on today's page and looks again every five minutes.
      const every = kitchen() ? Math.min(REFRESH_MS, 5 * 60 * 1000) : REFRESH_MS;
      if (isToday) refreshTimer = setTimeout(function again() { if (!audio) render(true); else refreshTimer = setTimeout(again, every); }, every);
      else if (kitchen()) refreshTimer = setTimeout(() => { history.replaceState(null, '', to(house ?? stations[0])); render(); }, 3 * 60 * 1000);
      if (location.hash && quiet !== true) document.getElementById(location.hash.slice(1))?.scrollIntoView();
    } catch (err) {
      console.error(err);
      // Keep whatever is on screen if a background refresh fails; only a first load shows this.
      if (app.querySelector('.sky, .bird-band')) return;
      app.replaceChildren(h('div', {class: 'trouble wrap'},
        h('h1', null, 'The bird pages did not load'),
        h('p', null, 'Check that the internet is working, then try again.'),
        h('p', null, h('button', {class: 'button primary', type: 'button', onclick: () => location.reload()}, 'Try again'))));
    }
  }

  /** Glide to a bird's card and light it up for a moment, so it is clear which one was chosen. */
  function pickBird(id) {
    const card = document.getElementById(id);
    if (!card) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('is-still');
    let lit = false;
    const light = () => {
      if (lit) return;
      lit = true;
      removeEventListener('scrollend', light);
      for (const other of document.querySelectorAll('.bird.is-picked')) other.classList.remove('is-picked');
      void card.offsetWidth; // restart the animation if the same bird is picked twice
      card.classList.add('is-picked');
      setTimeout(() => card.classList.remove('is-picked'), 2600);
    };
    card.scrollIntoView({behavior: calm ? 'auto' : 'smooth', block: 'center'});
    if (calm) return light();
    // Wait for the glide to finish; the timer covers browsers without scrollend and cards already in view.
    addEventListener('scrollend', light);
    setTimeout(light, 900);
  }

  let taps = 0, tapBird = null, tapTimer = null;
  // Same-site links change the page without a full reload.
  document.addEventListener('click', (e) => {
    const perched = e.target.closest?.('.perch-bird');
    if (perched && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      const id = perched.getAttribute('href').slice(1);
      // A crow waits a moment before showing its card, in case it is being tapped three times.
      if (CORVID.test(perched.dataset.name || '') && !calmNow()) {
        taps = tapBird === perched ? taps + 1 : 1;
        tapBird = perched;
        clearTimeout(tapTimer);
        if (taps >= 3) { taps = 0; crowHeist(perched.closest('.perch'), perched); return; }
        tapTimer = setTimeout(() => { taps = 0; pickBird(id); }, 420);
        return;
      }
      pickBird(id);
      return;
    }
    const a = e.target.closest?.('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname === location.pathname && url.hash) return; // in-page jump to a bird
    e.preventDefault();
    history.pushState(null, '', url.pathname + url.search);
    render().then(() => {
      window.scrollTo({top: 0, behavior: 'instant'});
      // Tell screen readers and keyboards that a new page has arrived.
      const title = app.querySelector('h1');
      if (title) { title.setAttribute('tabindex', '-1'); title.focus({preventScroll: true}); }
    });
  });
  window.addEventListener('popstate', () => render());

  render();
})();
