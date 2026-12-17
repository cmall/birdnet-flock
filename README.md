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

You need a BirdNET-Pi station, and a computer that is always on to run the site:
a Raspberry Pi, a home server or a hosted server, with
[Node](https://nodejs.org) 22.13 or newer. It can be the BirdNET-Pi itself.

**1. On each BirdNET-Pi, install the add-on** (about a minute):

```bash
curl -fsSL https://raw.githubusercontent.com/cmall/birdnet-flock/main/birdnet-pi/install.sh | bash
```

**2. On the computer that will run the site, answer a few questions:**

```bash
git clone https://github.com/cmall/birdnet-flock.git
cd birdnet-flock
node bin/birds.js setup
```

Setup asks for each station's address and checks that it answers, asks what the
family calls the place and the nearest town (for the time zone and the weather in
the sky), then fetches the birds. There is nothing to install with `npm` and no
file to edit.

**3. Start it:**

```bash
node bin/birds.js start
```

Open `http://localhost:8080`. That one program serves the site and checks the
stations every five minutes. Setup also prints the two commands that make it
start by itself when the computer boots.

Run `node bin/birds.js setup` again at any time to add another house or change
an answer.

### If you already run a web server

Choose "I already run a web server" in setup and give it the site's folder. It
copies the three site files there, writes the feeds beside them, and offers to
schedule the collector with cron, so nothing extra stays running. Add the
`location` blocks from [deploy/nginx.example.conf](deploy/nginx.example.conf)
(or your web server's equivalent) so page addresses like `/garden` open the site.

### Setting it up by hand

Everything setup writes is plain text: `.env` (settings, described in
[.env.example](.env.example)) and `data/stations.json` (the stations, see
[stations.example.json](stations.example.json)). `node bin/birds.js collect`
polls the stations once and rewrites the feeds.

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

Run `npm install --omit=dev` first; the generator is the one part that needs packages.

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
Node's built-in `node:sqlite`. The collector, the site and setup need no packages;
`npm install` is only for the tests and the illustration generator.

## Credits

Bird identification is by [BirdNET](https://birdnet.cornell.edu/) through BirdNET-Pi.
Weather is from [Open-Meteo](https://open-meteo.com/). Bird descriptions and
photographs are from [Wikipedia](https://www.wikipedia.org/).

## Licence

[MIT](LICENSE)
