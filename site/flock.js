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

  if (new URLSearchParams(location.search).has('still')) document.documentElement.classList.add('is-still');

  let stations = [];
  let art = {};
  let audio = null;
  let playingButton = null;
  let refreshTimer = null;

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
  const slugOf = (b) => String(b.speciesUrl || '').split('/').pop().replace(/\.json$/, '');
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
      : `${ICON_PLAY}<span>Hear it</span>`;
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

  function hearButton(b) {
    if (!b.clip?.audioUrl) return null;
    const button = h('button', {class: 'button primary hear', type: 'button', 'aria-label': `Hear the ${b.commonName}`});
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
    el.append(...children);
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
    const state = {phase: 'day', sun: null, condition: 'fair', temp: 'mild', weather: null};
    if (isToday) {
      const hour = Number(new Date().toLocaleTimeString('en-GB', {timeZone: house.timezone, hour: '2-digit', hourCycle: 'h23'}).slice(0, 2));
      state.phase = hour < 5 ? 'night' : hour < 9 ? 'dawn' : hour < 17 ? 'day' : hour < 21 ? 'dusk' : 'night';
      const w = status?.weather;
      const now = Date.now();
      if (w && now - Date.parse(w.observedAt) < WEATHER_STALE_MS) {
        state.weather = w;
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
    return state;
  }

  const skyClass = (state) => `sky sky-${state.phase} wx-${state.condition} temp-${state.temp}${state.sun !== null && state.phase !== 'night' ? ' has-sun' : ''}`;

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
    return h('p', {class: 'weather-now'}, `${w.summary}, ${t}°C right now`);
  }

  const cloud = (cls) => svg('svg', {class: `cloud ${cls}`, viewBox: '0 0 200 80'},
    svg('ellipse', {cx: 62, cy: 52, rx: 46, ry: 24}), svg('ellipse', {cx: 104, cy: 38, rx: 44, ry: 32}),
    svg('ellipse', {cx: 146, cy: 54, rx: 40, ry: 22}), svg('rect', {x: 40, y: 52, width: 126, height: 24, rx: 12}));

  const OVERCAST = ['cloudy', 'fog', 'drizzle', 'rain', 'snow', 'thunder'];
  const BANK = [[-8, -3, 1.15], [12, 2, 1], [31, -4, 1.25], [52, 1, 1.05], [70, -3, 1.2], [88, 3, 1]];

  /** The picture behind the title: sun or moon, weather, and two hills. Decoration only. */
  function scene(state) {
    const stars = [[8, 18], [17, 44], [29, 12], [41, 30], [52, 9], [63, 38], [71, 16], [84, 28], [93, 10], [36, 55], [58, 58], [88, 52]];
    const c = state.condition;
    const night = state.phase === 'night';
    const clouds = OVERCAST.includes(c)
      ? [...BANK.map(([x, y, size], i) => { const el = cloud('cloud-bank'); el.setAttribute('style', `left:${x}%;top:${y}%;--size:${size};--i:${i}`); return el; }), cloud('cloud-b'), cloud('cloud-c')]
      : c === 'clear' ? (night ? [] : [cloud('cloud-c')])
      : c === 'partly-cloudy' ? [cloud('cloud-a'), cloud('cloud-b'), cloud('cloud-c'), cloud('cloud-d')]
      : night ? [] : [cloud('cloud-a'), cloud('cloud-b'), cloud('cloud-c')];
    return h('div', {class: 'scene', 'aria-hidden': 'true'},
      h('div', {class: 'orb'}),
      night ? stars.map(([x, y], i) => h('span', {class: 'star', style: `left:${x}%;top:${y}%;--i:${i}`})) : null,
      h('div', {class: 'veil'}),
      clouds,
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

  function houseTabs(currentId) {
    if (stations.length < 2) return null;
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

  function perch(birds) {
    // Who gets a place on the branch: any bird that is new or rare at this house first
    // (new before rare, rarest first), then the day's most frequent visitors.
    const special = birds.filter((b) => b.firstEver || b.rare)
      .sort((a, b) => Number(b.firstEver) - Number(a.firstEver) || (a.daysHeard ?? 0) - (b.daysHeard ?? 0));
    const regulars = birds.filter((b) => !b.firstEver && !b.rare)
      .sort((a, b) => b.visitCount - a.visitCount || b.detectionCount - a.detectionCount);
    const shown = [...special, ...regulars].filter(perches).slice(0, 6);
    if (shown.length === 0) return null;
    const pics = shown.map((b) => art[b.speciesKey]);
    return h('div', {class: 'perch wrap', 'aria-hidden': 'true'},
      // Four birds fit on a phone and six on a wider screen; each gets its own totals.
      h('div', {class: 'perch-birds', style: `${rowVars(pics, 4, '4')};${rowVars(pics, 6, '6')}`}, shown.map((b, i) => {
        const pic = art[b.speciesKey];
        const size = sizeOf(pic).toFixed(3);
        // Every third bird faces the other way, so the row looks like a real gathering.
        return h('a', {class: `perch-bird${i % 3 === 1 ? ' faces-left' : ''}${b.firstEver ? ' is-new' : ''}`, href: `#${b.speciesKey}`, tabindex: '-1', 'data-name': `${b.commonName}${b.firstEver ? ', first visit' : b.rare ? ', a rare visitor' : ''}`, style: `--i:${i};--s:${size};--b:${pic.baseline ?? 0.9}`},
          h('img', {src: pic.url, alt: '', decoding: 'async', width: 512, height: 512}),
          b.firstEver ? newSticker('sticker-perch') : null);
      })),
      h('div', {class: 'branch'}, leaf('leaf-a'), leaf('leaf-b'), leaf('leaf-c')),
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
            : b.rare ? h('p', {class: 'first-ever'}, `A rare visitor to ${house.label}`) : null,
          h('h3', null, h('a', {href: to(house, `/bird/${slugOf(b)}`)}, b.commonName))),
        h('p', {class: 'visits'}, visitSentence(b)),
        h('div', {class: 'actions'},
          hearButton(b),
          h('a', {class: 'button', href: to(house, `/bird/${slugOf(b)}`)}, 'About this bird')))));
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
      weather ? h('p', null, h('a', {href: 'https://open-meteo.com/', rel: 'noopener'}, weather.credit || 'Weather data by Open-Meteo.com'), '.') : null,
      Object.values(art).some((a) => a.kind === 'photo') ? h('p', null, 'Bird photographs are from ', h('a', {href: 'https://www.wikipedia.org/', rel: 'noopener'}, 'Wikipedia'), '; each bird\'s page links to its source.') : null));
  }

  // ---- pages -----------------------------------------------------------------

  async function housesPage() {
    document.title = 'The flock';
    if (stations.length === 1) return dayPage(stations[0], null);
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
      h('div', {class: 'house-cards wrap'}, stations.map((s, i) => {
        const birds = todays[i]?.birds ?? [];
        const here = status.find((x) => x.id === s.id);
        const offline = here?.online === false;
        const w = here?.weather && Date.now() - Date.parse(here.weather.observedAt) < WEATHER_STALE_MS ? here.weather : null;
        const fresh = birds.filter((b) => b.firstEver);
        const count = birds.length === 0 ? 'No birds heard yet today' : `${word(birds.length)} ${birds.length === 1 ? 'bird' : 'birds'} today`;
        const latest = birds[0] ? `Latest: ${birds[0].commonName}, at ${clock(birds[0].lastHeardLocal)}` : offline ? 'The listener is not answering right now' : 'Listening for the first visitor';
        return h('a', {class: 'house-card', href: to(s), style: `--c:${houseColour(s)}`},
          h('div', {class: `house-perch${birds.length ? '' : ' is-empty'}`, 'aria-hidden': 'true', style: rowVars(birds.filter(perches).map((b) => art[b.speciesKey]), 4, '')},
            birds.filter(perches).slice(0, 4).map((b, n) => {
              const pic = art[b.speciesKey];
              const size = sizeOf(pic).toFixed(3);
              return h('img', {class: n % 3 === 1 ? 'faces-left' : null, src: pic.thumbnailUrl, alt: '', style: `--s:${size};--b:${pic.baseline ?? 0.9}`});
            })),
          h('div', {class: 'house-body'},
            h('h2', null, s.label),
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
    document.body.style.setProperty('--house', houseColour(house));

    // A quiet morning shows the last day that had visitors, under a plain line.
    let shown = day;
    let quiet = false;
    if (isToday && n === 0 && day.previousDay) {
      shown = await feed(`${house.id}/days/${day.previousDay.date}.json`).catch(() => day);
      quiet = shown !== day;
    }

    const sky = skyState(house, status, isToday);
    const where = h('span', {class: 'where'}, house.label);
    const title = quiet
      ? h('h1', null, 'No birds yet today at ', where)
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
        houseTabs(house.id),
        h('div', {class: 'day-title wrap'},
          h('p', {class: 'date'}, longDate(day.date)),
          title,
          weatherLine(sky.weather)),
        perch(shown.birds)),
      h('div', {class: 'wrap'},
        offlineNote(house, status),
        quiet ? h('h2', {class: 'section-title'}, `Here is who came by ${dayName(shown.date, today)}`) : null,
        shown.birds.length ? birdList(house, shown.birds) : null,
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
  async function allBirdsPage(house) {
    const [list, status] = await Promise.all([
      feed(`${house.id}/birds.json`),
      feed('stations.json').then((s) => s.stations.find((x) => x.id === house.id)).catch(() => null),
    ]);
    const today = list.today || status?.today;
    const sky = skyState(house, status, true);
    document.title = `Every bird at ${house.label} — the flock`;
    document.body.style.setProperty('--house', houseColour(house));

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
        h('p', null, h('a', {class: 'button primary', href: to(house)}, 'Back to today')),
        h('div', {class: 'sort', role: 'group', 'aria-label': 'Put the list in order'},
          h('span', {class: 'sort-label'}, 'Show'), buttons),
        roll),
      footer(house, null, null),
    ];
  }

  async function birdPage(house, slug) {
    const [species, status, todayFeed] = await Promise.all([
      feed(`species/${slug}.json`),
      feed('stations.json').then((s) => s.stations.find((x) => x.id === house.id)).catch(() => null),
      feed(`${house.id}/today.json`).catch(() => null),
    ]);
    const here = species.houses?.[house.id];
    const today = status?.today ?? here?.days?.[0]?.date;
    const wiki = species.wikipedia;
    const pic = art[species.speciesKey];
    const heardToday = todayFeed?.birds?.find((b) => b.speciesKey === species.speciesKey);
    document.title = `${species.commonName} — the flock`;
    document.body.style.setProperty('--house', houseColour(house));
    const elsewhere = stations.filter((s) => s.id !== house.id && species.houses?.[s.id]);
    const monthDay = (iso) => new Date(iso).toLocaleDateString('en-CA', {timeZone: house.timezone, month: 'long', day: 'numeric', year: 'numeric'});

    return [
      h('header', {class: `bird-band ${tileClass(species.speciesKey).replace('tile ', '')}`},
        h('div', {class: 'wrap'},
          h('p', null, h('a', {class: 'button', href: to(house)}, `Back to ${house.label}`)),
          h('div', {class: 'bird-hero'},
            h('div', {class: 'bird-hero-words'},
              h('h1', null, species.commonName),
              h('p', {class: 'latin'}, species.scientificName),
              wiki?.description ? h('p', {class: 'kind'}, wiki.description) : null,
              heardToday ? h('div', {class: 'actions'}, hearButton(heardToday)) : null),
            pic?.kind === 'photo' ? h('img', {class: 'bird-portrait is-photo', src: pic.url, alt: `${species.commonName}, photograph`})
              : pic ? h('img', {class: 'bird-portrait', src: pic.url, alt: `${species.commonName}, illustration`, width: 512, height: 512}) : null))),
      h('article', {class: 'bird-page wrap'},
        here
          ? h('ul', {class: 'facts'},
              h('li', null, h('strong', null, `${here.daysHeard} ${here.daysHeard === 1 ? 'day' : 'days'}`), ` heard at ${house.label}`),
              h('li', null, h('strong', null, monthDay(here.firstHeardAt)), ' first visit'),
              h('li', null, h('strong', null, monthDay(here.lastHeardAt)), ' latest visit'))
          : h('p', {class: 'note'}, `This bird has not been heard at ${house.label} yet.`),
        wiki
          ? h('section', {class: 'about'},
              h('div', {class: 'about-words'},
                h('h2', {class: 'section-title'}, 'About this bird'),
                h('p', null, wiki.extract),
                h('p', null, h('a', {class: 'button', href: wiki.url, rel: 'noopener'}, 'Read more on Wikipedia')),
                h('p', {class: 'credit'}, `${wiki.credit}.`)),
              wiki.photo && pic?.kind !== 'photo' ? h('figure', {class: 'photo-figure'},
                h('img', {src: wiki.photo.url, alt: `${species.commonName}, photograph`, width: wiki.photo.width, height: wiki.photo.height, loading: 'lazy'}),
                h('figcaption', null, 'A photograph from Wikipedia')) : null)
          : null,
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
          : null),
      footer(house, null),
    ];
  }

  // ---- routing ---------------------------------------------------------------

  // The sky only animates while it is on screen.
  const skyWatcher = 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => { for (const e of entries) e.target.classList.toggle('is-offscreen', !e.isIntersecting); })
    : null;

  /** @param {boolean} [quiet] a background refresh: keep the reader's place, skip entrance animations */
  async function render(quiet) {
    stopAudio();
    clearTimeout(refreshTimer);
    const parts = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    try {
      if (!stations.length) {
        const [s, a] = await Promise.all([feed('stations.json'), feed('illustrations.json').catch(() => ({illustrations: {}}))]);
        stations = s.stations;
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
      else if (/^\d{4}-\d{2}-\d{2}$/.test(rest[0] || '')) page = await dayPage(house, rest[0]);
      else { page = await dayPage(house, null); isToday = true; }
      const keepScroll = quiet === true ? window.scrollY : null;
      app.classList.toggle('is-refresh', quiet === true);
      skyWatcher?.disconnect();
      app.replaceChildren(...page.filter(Boolean));
      for (const sky of app.querySelectorAll('.sky')) skyWatcher?.observe(sky);
      if (keepScroll !== null) window.scrollTo({top: keepScroll, behavior: 'instant'});
      if (!house) isToday = true;
      if (isToday) refreshTimer = setTimeout(function again() { if (!audio) render(true); else refreshTimer = setTimeout(again, REFRESH_MS); }, REFRESH_MS);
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

  // Same-site links change the page without a full reload.
  document.addEventListener('click', (e) => {
    const perched = e.target.closest?.('.perch-bird');
    if (perched && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      pickBird(perched.getAttribute('href').slice(1));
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
