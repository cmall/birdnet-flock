/**
 * `birds setup`: a short question-and-answer set-up for the family site.
 *
 * It asks for each station's address, checks that the station answers, looks up
 * the time zone and rough position from the name of a nearby town, then writes
 * `.env` and `data/stations.json`, fetches the first birds and says how to keep
 * the site running. It can be run again to add a house or change an answer.
 *
 * All input and output goes through `io`, and all network access through
 * `fetchImpl`, so the whole conversation can be tested.
 * @module setup/wizard
 */

import path from 'node:path';
import {promises as fs} from 'node:fs';
import {parseStations} from '../collector/config.js';
import {isValidTimeZone} from '../collector/time.js';

/** House colours, handed out in order. Each has enough contrast for white text. */
export const COLOURS = ['#b8336a', '#2e7d4f', '#1f6fb2', '#b4530f', '#6b4fa3', '#0f7f86'];

export const ADDON_INSTALL_COMMAND =
  'curl -fsSL https://raw.githubusercontent.com/cmall/birdnet-flock/main/birdnet-pi/install.sh | bash';

/**
 * @typedef {Object} SetupIO
 * @property {(text?: string) => void} say
 * @property {(question: string, fallback?: string) => Promise<string>} ask   free text; Enter gives the fallback
 * @property {(question: string, options: string[], fallback?: number) => Promise<number>} choose  returns the option's index
 * @property {(question: string, fallback?: boolean) => Promise<boolean>} confirm
 */

/** "Grandma's garden" → "grandmas-garden" @param {string} label */
export function slugify(label) {
  const slug = label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '');
  return slug || 'station';
}

/** @param {string} id */
export function tokenEnvName(id) {
  return `BIRD_STATION_TOKEN_${id.toUpperCase().replace(/-/g, '_')}`;
}

/**
 * Accept what people actually type: "birdnet.local", "192.168.1.20/",
 * "https://birds.example.org/index.php".
 * @param {string} input
 * @returns {string | null}
 */
export function normalizeBaseUrl(input) {
  let text = input.trim();
  if (!text) return null;
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
  try {
    const url = new URL(text);
    if (!url.hostname) return null;
    const pathname = url.pathname.replace(/\/[^/]*\.php$/i, '').replace(/\/+$/, '');
    return url.origin + pathname;
  } catch {
    return null;
  }
}

/**
 * Set KEY=value lines in the text of a .env file, keeping everything else.
 * A value of null removes the key. Values that need it are quoted.
 * @param {string} text
 * @param {Record<string, string | null>} values
 */
export function updateEnvText(text, values) {
  const quote = (/** @type {string} */ v) => (/[\s#"']/.test(v) ? `"${v.replace(/"/g, '')}"` : v);
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n');
  const pending = new Map(Object.entries(values));
  const out = [];
  for (const line of lines) {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line);
    if (match && pending.has(match[1])) {
      const value = pending.get(match[1]);
      pending.delete(match[1]);
      if (value !== null && value !== undefined) out.push(`${match[1]}=${quote(value)}`);
      continue;
    }
    out.push(line);
  }
  const added = [...pending].filter(([, v]) => v !== null && v !== undefined);
  if (added.length) {
    if (out.length && out[out.length - 1] !== '') out.push('');
    for (const [key, value] of added) out.push(`${key}=${quote(/** @type {string} */ (value))}`);
  }
  return out.join('\n') + '\n';
}

/**
 * Ask a station's add-on for one row, to learn whether it is installed and reachable.
 * @param {string} baseUrl
 * @param {{token?: string, fetchImpl?: typeof fetch, timeoutMs?: number}} [options]
 * @returns {Promise<{state: 'ok', detections: number, baseUrl?: string} | {state: 'token' | 'missing' | 'not-birdnet' | 'unreachable', detail: string}>}
 */
export async function probeStation(baseUrl, {token, fetchImpl = fetch, timeoutMs = 12000} = {}) {
  const url = `${baseUrl}/detections-since.php?since=0&limit=1`;
  /** @type {Record<string, string>} */
  const headers = {accept: 'application/json'};
  if (token) headers['X-Birds-Token'] = token;
  let response;
  try {
    response = await fetchImpl(url, {headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow'});
  } catch (err) {
    const cause = /** @type {any} */ (err)?.cause?.code ?? /** @type {any} */ (err)?.name ?? '';
    return {state: 'unreachable', detail: cause === 'TimeoutError' ? 'no answer within a few seconds' : String(cause || /** @type {any} */ (err)?.message || err)};
  }
  if (response.status === 401 || response.status === 403) return {state: 'token', detail: `the station answered ${response.status}`};
  if (response.status === 404) return {state: 'missing', detail: 'the add-on is not installed on this station'};
  const body = await response.text().catch(() => '');
  if (!response.ok) return {state: 'unreachable', detail: `the station answered ${response.status}`};
  try {
    const data = JSON.parse(body);
    if (data && typeof data === 'object' && 'apiVersion' in data) {
      // A station that sent us on to https: remember that address, so later requests
      // (and any token) never travel over plain http first.
      let secure;
      try {
        const landed = new URL(response.url);
        const asked = new URL(baseUrl);
        if (landed.protocol === 'https:' && asked.protocol === 'http:' && landed.hostname === asked.hostname) {
          secure = landed.origin + landed.pathname.replace(/\/detections-since\.php$/, '');
        }
      } catch {
        // a test double without a URL: nothing to learn
      }
      return {state: 'ok', detections: Number(data.maxRowid ?? 0), ...(secure ? {baseUrl: secure} : {})};
    }
  } catch {
    // fall through
  }
  // A page came back, but not ours: a login wall, or a web server that sends
  // its front page for every address.
  return {state: 'not-birdnet', detail: 'something answered, but it is not the birdnet-flock add-on'};
}

/**
 * Look a town up with Open-Meteo's free geocoder: gives the time zone and a rough position.
 * @param {string} name
 * @param {{fetchImpl?: typeof fetch, url?: string}} [options]
 * @returns {Promise<{label: string, timezone: string, latitude: number, longitude: number}[]>}
 */
export async function findPlaces(name, {fetchImpl = fetch, url = 'https://geocoding-api.open-meteo.com/v1/search'} = {}) {
  const query = new URLSearchParams({name, count: '5', language: 'en', format: 'json'});
  try {
    const response = await fetchImpl(`${url}?${query}`, {signal: AbortSignal.timeout(10000)});
    if (!response.ok) return [];
    const data = await response.json();
    return (Array.isArray(data?.results) ? data.results : [])
      .filter((/** @type {any} */ r) => r && typeof r.timezone === 'string' && isValidTimeZone(r.timezone))
      .map((/** @type {any} */ r) => ({
        label: [r.name, r.admin1, r.country].filter(Boolean).join(', '),
        timezone: r.timezone,
        // About a kilometre: enough for the weather, vague enough for a home address.
        latitude: Math.round(Number(r.latitude) * 100) / 100,
        longitude: Math.round(Number(r.longitude) * 100) / 100,
      }));
  } catch {
    return [];
  }
}

/** A systemd unit that keeps `birds start` running. @param {{user: string, dir: string, node: string}} o */
export function serviceUnit({user, dir, node}) {
  return `[Unit]
Description=birdnet-flock family bird site
After=network-online.target
Wants=network-online.target

[Service]
User=${user}
WorkingDirectory=${dir}
ExecStart=${node} bin/birds.js start
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
`;
}

/** @param {string} file */
async function readText(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** @param {string} dir */
async function isDir(dir) {
  try {
    return (await fs.stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * One station's questions. Returns null when the person gives up on it.
 * @param {{io: SetupIO, fetchImpl: typeof fetch, taken: Set<string>, index: number, systemTimeZone: string}} ctx
 */
async function askStation({io, fetchImpl, taken, index, systemTimeZone}) {
  let baseUrl = '';
  let token = '';
  let probed = false;
  for (;;) {
    const typed = await io.ask(
      index === 0 ? "What is the web address of your BirdNET-Pi? (what you type to see its page, e.g. birdnet.local)" : "What is this BirdNET-Pi's web address?"
    );
    const normal = normalizeBaseUrl(typed);
    if (!normal) {
      io.say("That doesn't look like an address. Try something like birdnet.local or https://birds.example.org");
      continue;
    }
    baseUrl = normal;
    io.say(`Checking ${baseUrl} ...`);
    let result = await probeStation(baseUrl, {fetchImpl});
    if (result.state === 'missing' || result.state === 'not-birdnet') {
      io.say();
      io.say(result.state === 'missing' ? 'Found the station, but it needs the birdnet-flock add-on (a one-minute install).' : `${result.detail}.`);
      io.say('On the Pi (in its terminal, or over ssh), run:');
      io.say();
      io.say(`  ${ADDON_INSTALL_COMMAND}`);
      io.say();
      while (result.state === 'missing' || result.state === 'not-birdnet') {
        const next = await io.choose('When that has finished:', ['Check the station again', 'Add it anyway and sort this out later', 'Type a different address'], 0);
        if (next === 1) break;
        if (next === 2) {
          baseUrl = '';
          break;
        }
        result = await probeStation(baseUrl, {fetchImpl});
        if (result.state === 'missing' || result.state === 'not-birdnet') io.say('Still no add-on at that address.');
      }
      if (!baseUrl) continue;
    }
    while (result.state === 'token') {
      io.say('This station asks for a secret (it was installed with --token).');
      token = (await io.ask("Paste the token the installer printed (or leave empty to skip)")).trim();
      if (!token) break;
      result = await probeStation(baseUrl, {token, fetchImpl});
      if (result.state === 'token') io.say("The station didn't accept that token.");
    }
    if (result.state === 'token') io.say(`Added without a token. Put it in .env later as ${'BIRD_STATION_TOKEN_<ID>'} (see docs/FLOCK.md).`);
    if (result.state === 'unreachable') {
      io.say(`Couldn't reach it: ${result.detail}.`);
      io.say('This computer must be able to open that address. A name ending in .local only works on the same home network.');
      const next = await io.choose('What now?', ['Type a different address', 'Add it anyway and sort this out later', 'Skip this station'], 0);
      if (next === 0) continue;
      if (next === 2) return null;
    }
    if (result.state === 'ok') {
      probed = true;
      if (result.baseUrl) baseUrl = result.baseUrl;
      io.say(result.detections > 0 ? `It answers, with ${result.detections.toLocaleString('en')} detections so far.` : 'It answers. No detections yet.');
    }
    break;
  }

  const label = (await io.ask('What does the family call this place? (shown on the site)', index === 0 ? 'The garden' : `Station ${index + 1}`)).trim() || `Station ${index + 1}`;
  let id = slugify(label);
  for (let n = 2; taken.has(id); n++) id = `${slugify(label).slice(0, 29)}-${n}`;

  /** @type {{timezone: string, latitude: number | null, longitude: number | null}} */
  let place = {timezone: systemTimeZone, latitude: null, longitude: null};
  for (;;) {
    const town = (await io.ask('Nearest town or city? (for the time zone, and the weather and sun in the sky. Leave empty to skip)')).trim();
    if (!town) {
      let tz = (await io.ask("Time zone the Pi's clock is set to", systemTimeZone)).trim();
      while (!isValidTimeZone(tz)) tz = (await io.ask('That is not a time zone name. Use one like America/Vancouver or Europe/London', systemTimeZone)).trim();
      place = {timezone: tz, latitude: null, longitude: null};
      break;
    }
    const found = await findPlaces(town, {fetchImpl});
    if (!found.length) {
      io.say(`Couldn't find "${town}". Try a larger town nearby, or leave it empty.`);
      continue;
    }
    const pick = found.length === 1 ? 0 : await io.choose('Which one?', [...found.map((f) => f.label), 'None of these'], 0);
    if (pick >= found.length) continue;
    place = found[pick];
    io.say(`${found[pick].label}: time zone ${found[pick].timezone}.`);
    break;
  }

  return {
    station: {
      id,
      label,
      color: COLOURS[taken.size % COLOURS.length],
      baseUrl,
      timezone: place.timezone,
      adapter: 'birdnet-pi',
      minConfidence: 0.7,
      access: false,
      blockSpecies: [],
      latitude: place.latitude,
      longitude: place.longitude,
    },
    token,
    probed,
  };
}

/**
 * Run the whole conversation.
 * @param {Object} options
 * @param {SetupIO} options.io
 * @param {string} options.root                       the project folder
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.systemTimeZone]
 * @param {string} [options.user]                     account name, for the service file
 * @param {string} [options.home]
 * @param {string} [options.nodePath]
 * @param {() => Promise<boolean>} [options.collect]    runs the first collect; resolves true when it worked
 * @param {(line: string) => Promise<boolean>} [options.addCron]  adds a crontab line; absent when there is no crontab
 * @returns {Promise<{stations: number, mode: 'builtin' | 'webroot', envFile: string, stationsFile: string}>}
 */
export async function runSetup({
  io,
  root,
  fetchImpl = fetch,
  systemTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  user = 'pi',
  home = '',
  nodePath = process.execPath,
  collect,
  addCron,
}) {
  const envFile = path.join(root, '.env');
  const envText = (await readText(envFile)) ?? '';
  const dataDirName = /^\s*BIRD_DATA_DIR\s*=\s*(.+)$/m.exec(envText)?.[1]?.trim().replace(/^["']|["']$/g, '') || 'data';
  const dataDir = path.resolve(root, dataDirName);
  const stationsFile = path.join(dataDir, 'stations.json');

  io.say('birdnet-flock setup');
  io.say('A few questions, then your family bird site is running. Press Enter to accept an answer shown in [brackets].');
  io.say();

  // --- stations ---------------------------------------------------------------
  /** @type {any[]} */
  let stations = [];
  const existingRaw = await readText(stationsFile);
  if (existingRaw) {
    try {
      stations = parseStations(JSON.parse(existingRaw)).map((s) => ({...s}));
    } catch {
      io.say(`The station list at ${stationsFile} could not be read, so setup starts a new one (the old file is kept as stations.json.bak).`);
      await fs.copyFile(stationsFile, `${stationsFile}.bak`);
    }
  }
  /** @type {Record<string, string | null>} */
  const envValues = {};
  let addMore = true;
  if (stations.length) {
    io.say(`Already set up: ${stations.map((s) => s.label).join(', ')}.`);
    addMore = await io.confirm('Add another station?', false);
  }
  while (addMore) {
    const taken = new Set(stations.map((s) => s.id));
    const answer = await askStation({io, fetchImpl, taken, index: stations.length, systemTimeZone});
    if (answer) {
      stations.push(answer.station);
      if (answer.token) envValues[tokenEnvName(answer.station.id)] = answer.token;
      io.say(`Added ${answer.station.label}.`);
    }
    io.say();
    addMore = stations.length === 0 ? true : await io.confirm('Add another station (another house)?', false);
  }

  // --- where the site is served ------------------------------------------------
  io.say();
  const currentFeedDir = /^\s*BIRD_FEED_DIR\s*=\s*(.+)$/m.exec(envText)?.[1]?.trim().replace(/^["']|["']$/g, '') ?? '';
  const builtinFeedDir = path.join(root, '.bird-feeds');
  const wasWebroot = currentFeedDir !== '' && path.resolve(root, currentFeedDir) !== builtinFeedDir;
  const modeIndex = await io.choose(
    'How should people reach the site?',
    [
      'birdnet-flock serves it itself (simplest: nothing else to install)',
      'I already run a web server (nginx, Apache, Caddy, a hosting panel) and will give you its folder',
    ],
    wasWebroot ? 1 : 0
  );
  /** @type {'builtin' | 'webroot'} */
  const mode = modeIndex === 0 ? 'builtin' : 'webroot';
  let port = /^\s*BIRD_SITE_PORT\s*=\s*(\d+)/m.exec(envText)?.[1] ?? '8080';
  let webroot = '';
  if (mode === 'builtin') {
    for (;;) {
      port = (await io.ask('Port for the site', port)).trim();
      if (/^\d+$/.test(port) && Number(port) > 0 && Number(port) < 65536) break;
      io.say('A port is a number from 1 to 65535. 8080 is a safe choice.');
    }
    envValues.BIRD_FEED_DIR = builtinFeedDir;
    envValues.BIRD_SITE_PORT = port;
  } else {
    const guess = wasWebroot ? path.dirname(path.resolve(root, currentFeedDir)) : '';
    for (;;) {
      webroot = (await io.ask("The folder your web server serves for this site (its web root)", guess || undefined)).trim();
      if (webroot.startsWith('~') && home) webroot = path.join(home, webroot.slice(1));
      if (webroot && (await isDir(webroot))) break;
      io.say(webroot ? `There is no folder at ${webroot}.` : 'Type the full path of the folder.');
    }
    webroot = path.resolve(webroot);
    envValues.BIRD_FEED_DIR = path.join(webroot, 'bird-feeds');
    envValues.BIRD_SITE_PORT = null;
  }

  // --- pictures and contact ------------------------------------------------------
  io.say();
  const currentPictures = /^\s*BIRD_ILLUSTRATIONS\s*=\s*(\w+)/m.exec(envText)?.[1] ?? '';
  const hasGenerator = /^\s*BIRD_ILLUSTRATIONS_URL\s*=\s*\S+/m.test(envText) || /^\s*BIRD_PUBLIC_SITE_URL\s*=\s*\S+/m.test(envText);
  if (currentPictures === 'generated' || (currentPictures === '' && hasGenerator)) {
    io.say('Pictures: keeping your drawings from the illustration generator.');
  } else {
    const pictures = await io.choose('Pictures of the birds?', ['Photographs from Wikipedia', 'No pictures (a coloured tile with the initial)'], currentPictures === 'none' ? 1 : 0);
    envValues.BIRD_ILLUSTRATIONS = pictures === 0 ? 'wikipedia' : 'none';
  }
  if (!/^\s*BIRD_COLLECTOR_USER_AGENT\s*=\s*\S+/m.test(envText)) {
    const contact = (await io.ask('A website or email address for you (Wikipedia asks programs to say who runs them. Leave empty to skip)')).trim();
    if (contact) envValues.BIRD_COLLECTOR_USER_AGENT = `birdnet-flock/0.1 (${contact.replace(/[()"]/g, '')})`;
  }

  // --- write ------------------------------------------------------------------------
  parseStations(stations); // refuse to write a list the collector would reject
  await fs.mkdir(dataDir, {recursive: true});
  await fs.writeFile(stationsFile, JSON.stringify(stations, null, 2) + '\n');
  const header = envText === '' ? '# Written by `node bin/birds.js setup`. Every setting is described in .env.example.\n' : envText;
  await fs.writeFile(envFile, updateEnvText(header, envValues), {mode: 0o600});
  io.say();
  io.say(`Saved your answers (${path.relative(root, stationsFile)} and .env).`);

  if (mode === 'webroot') {
    for (const name of ['index.html', 'flock.css', 'flock.js']) await fs.copyFile(path.join(root, 'site', name), path.join(webroot, name));
    io.say(`Copied the site's three files into ${webroot}.`);
  }

  // --- first birds -------------------------------------------------------------------
  let collected = false;
  if (collect) {
    io.say();
    io.say('Fetching the birds for the first time. A station with a long history can take a minute ...');
    collected = await collect();
    if (!collected) io.say('That did not work yet. Fix what the message above says, then run:  node bin/birds.js collect');
  }

  // --- keeping it running ---------------------------------------------------------------
  io.say();
  if (mode === 'builtin') {
    const unitFile = path.join(dataDir, 'birdnet-flock.service');
    await fs.writeFile(unitFile, serviceUnit({user, dir: root, node: nodePath}));
    io.say('Start the site with:');
    io.say();
    io.say('  node bin/birds.js start');
    io.say();
    io.say(`Then open http://localhost:${port} (from another device: http://<this computer's name or IP>:${port}).`);
    io.say('It serves the site and checks the stations every five minutes for as long as it runs.');
    io.say();
    io.say('To have it start by itself whenever this computer boots (Linux):');
    io.say();
    io.say(`  sudo cp ${unitFile} /etc/systemd/system/`);
    io.say('  sudo systemctl enable --now birdnet-flock');
  } else {
    const cronLine = `*/5 * * * * cd ${root} && ${nodePath} bin/birds.js collect >> ${path.join(root, 'collect.log')} 2>&1`;
    let scheduled = false;
    if (addCron && (await io.confirm('Check the stations every five minutes from now on? (adds one line to your crontab)', true))) {
      scheduled = await addCron(cronLine);
      io.say(scheduled ? 'Scheduled.' : "Couldn't change the crontab.");
    }
    if (!scheduled) {
      io.say("Schedule this line every five minutes (crontab -e, or your hosting panel's cron page):");
      io.say();
      io.say(`  ${cronLine}`);
    }
    io.say();
    io.say('One web server setting is needed, so page addresses like /garden open the site: send unknown');
    io.say('addresses to /index.html. For nginx that is the block in deploy/nginx.example.conf.');
  }
  io.say();
  io.say('Run this setup again whenever you want to add a house or change an answer.');
  return {stations: stations.length, mode, envFile, stationsFile};
}
