# birdnet-flock

A friendly family website for one or more [BirdNET-Pi](https://github.com/Nachtzuster/BirdNET-Pi)
stations. It answers one question in plain words: who came to the garden today?

- Each house gets a page with the day's birds, when they came by, a recording of
  each, and a link to read about it.
- The sky on the page follows the real weather, temperature and sun at that house.
- New and rare visitors are called out. Every bird a house has ever heard is one
  tap away.
- It is built for older eyes and fingers: large type, big buttons, no logins,
  no charts.

The site is static files. A small collector on your web server polls the
stations and writes JSON feeds; the browser never talks to a Pi.

## What is in here

| Part | Folder | What it does |
| --- | --- | --- |
| BirdNET-Pi add-on | `birdnet-pi/` | Gives a station a small read-only JSON API. Installed on each Pi. |
| Collector | `src/collector/` | Polls every station, stores detections in SQLite, writes the feeds. `birds collect` |
| Family site | `site/` | Three static files that read the feeds. |
| Illustration generator | `src/`, `admin/` | Optional. Draws each species once with an image model and serves the art. `birds sync`, `birds admin` |
| Animated background | `examples/animated-background/` | Optional. An example front end that puts the day's birds behind another website. |

## Quick start

You need a BirdNET-Pi station you can reach over HTTP(S), and a server with
Node 22.13 or newer and a web server for static files.

**1. On each Pi, install the add-on**

```bash
scp -r birdnet-pi pi@your-station:/tmp/birdnet-flock-addon
ssh pi@your-station 'cd /tmp/birdnet-flock-addon && ./install.sh'
```

See [birdnet-pi/README.md](birdnet-pi/README.md) for the API and for requiring a token.

**2. On the server, set up the collector**

```bash
git clone <this repo> birdnet-flock && cd birdnet-flock
npm install --omit=dev
cp .env.example .env                      # set BIRD_FEED_DIR to <webroot>/bird-feeds, and
                                          # BIRD_COLLECTOR_USER_AGENT to your site or email
mkdir -p data && cp stations.example.json data/stations.json   # then edit it
node bin/birds.js collect
```

**3. Publish the site**

Copy `site/index.html`, `site/flock.css` and `site/flock.js` to the web root,
add the three `location` blocks from [deploy/nginx.example.conf](deploy/nginx.example.conf),
and schedule the collector with the line in [deploy/cron.example](deploy/cron.example).

To try it on your own machine first:

```bash
BIRD_FEED_DIR=./.bird-feeds node bin/birds.js collect
node bin/flock-dev.js          # http://localhost:4173
```

[docs/FLOCK.md](docs/FLOCK.md) has the full reference: the station list, the feeds,
the weather, rare and new birds, and each setting.

## Pictures of the birds

Set `BIRD_ILLUSTRATIONS` in `.env`:

| Value | What you get | What it needs |
| --- | --- | --- |
| `wikipedia` | The lead photograph from each bird's Wikipedia article. | Nothing. This is the default. |
| `generated` | A matching set of cut-out drawings, which also perch on the branch at the top of each page at their real relative sizes. Wikipedia photos fill in for birds not drawn yet. | The illustration generator (below), or `BIRD_ILLUSTRATIONS_URL` pointing at someone else's. |
| `none` | A coloured tile with the bird's initial. | Nothing. |

### The illustration generator

`birds sync` looks at what a station has heard, and for each new species asks an
image model for one drawing, removes the background, and stores it. Each species
is drawn once and cached, with a daily cap, so the cost is small and one-time.

- **Your own OpenAI key:** set `BIRD_IMAGE_PROVIDER=openai` and `BIRD_IMAGE_API_KEY`.
  The model and quality are settings; see `.env.example`.
- **Another provider:** `src/provider/` is a small interface (`generate()` returns
  an image). Add a file beside `openai.js` and register it in `src/provider/index.js`.
- **No spend while trying it out:** `BIRD_IMAGE_PROVIDER=mock` or
  `BIRD_GENERATION_DRY_RUN=true`.

`birds admin` runs a small password-protected site for reviewing, redrawing and
restyling the art. See [docs/BACKGROUND.md](docs/BACKGROUND.md),
[docs/ADMIN.md](docs/ADMIN.md) and [docs/API.md](docs/API.md).

## Privacy and safety

- A station's microphone can catch voices. The collector copies only one short
  clip per species per day, and deletes clips after 60 days by default.
- The add-on's API is read-only. Without a token or other access control, anyone
  who can reach the Pi's address can read its detections.
- BirdNET-Pi's own web interface, including its live audio stream, is not
  protected by this project. If a Pi has a public address, put access control in
  front of all of it.
- A station's latitude and longitude are used only to ask for the weather, rounded
  to about a kilometre, and are never written to the public feeds.

## Development

```bash
npm install
npm test          # node:test, no extra framework
```

Plain JavaScript (ES modules) with JSDoc types; no build step. The collector uses
Node's built-in `node:sqlite`.

## Credits

Bird identification is by [BirdNET](https://birdnet.cornell.edu/) through BirdNET-Pi.
Weather is from [Open-Meteo](https://open-meteo.com/). Bird descriptions and
photographs are from [Wikipedia](https://www.wikipedia.org/).

## Licence

[MIT](LICENSE)
