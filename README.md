# birdnet-flock

A friendly family website for one or more [BirdNET-Pi](https://github.com/Nachtzuster/BirdNET-Pi)
stations. It answers one question in plain words: who came to the garden today?

- Each house gets a page with the day's birds, when they came by, a recording of
  each, and a link to read about it.
- The birds stand on a branch at their real relative sizes and behave like birds:
  they fly in, fidget, sleep after dark and shake off the rain.
- The sky follows the real weather, sun and moon at that house, and the branch
  follows the seasons.
- New, rare and returning visitors are called out. Every bird a house has ever
  heard, and each year in review, is one tap away.
- It is built for older eyes and fingers: large type, big buttons, no logins.
  Anyone can switch the movement off.

The site is static files. A small collector on your web server polls the
stations and writes JSON feeds; the browser never talks to a Pi.

## What is in here

| Part | Folder | What it does |
| --- | --- | --- |
| BirdNET-Pi add-on | `birdnet-pi/` | Gives a station a small read-only JSON API. Installed on each Pi. |
| Collector | `src/collector/` | Polls every station, stores detections in SQLite, writes the feeds. `birds collect` |
| Family site | `site/` | A few static files that read the feeds. |
| Pose drawings | `src/poses/` | Optional. Redraws each bird asleep and in flight so it can sleep and fly properly. `birds poses` |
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
copies the site's files there, writes the feeds beside them, and offers to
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

## What the site does

Everything here works out of the box; [docs/FLOCK.md](docs/FLOCK.md) has the detail
and the switches for trying each one out.

**The birds**

- Fly in when the page opens, and again when a new bird is heard while it is open.
- Hop, bob, look about and shuffle along the branch. Small birds fidget more than big
  ones, and a hummingbird never sits still.
- Sleep after dark, except owls and other night birds.
- Fluff up below zero, shake in the rain and rock with the branch in the wind.
- A skein of geese crosses the sky when geese were heard that day, and starlings
  wheel about on a day full of starlings.

**The sky**

- The weather, temperature and position of the sun, from Open-Meteo.
- The moon's real phase, and shooting stars on the nights of the Perseids and Geminids.
- Clouds that cross the sky in a wind, a rainbow after rain, frost and snow on the branch.
- Wildfire smoke as a haze and an orange sun (Open-Meteo air quality).
- Northern or southern lights when the Kp index is high enough for the house's
  latitude (NOAA).

**The year**

- The branch is bare in winter, then in bud, in blossom, in leaf and turning in
  autumn, six months later south of the equator.
- Lights through December and pumpkins at the end of October.
- A year in review for each house: how many birds, the most loyal, the rarest, the
  busiest day, month by month.

**The stories**

- "Here 41 days running", "Welcome back, after five months away", and a note with
  confetti when a house reaches 50 or 100 different birds.
- "When they came": a bar for each hour of the day, and who was heard in the dark.
- With a free [xeno-canto](https://xeno-canto.org) key, a clean reference recording
  on each bird's page beside the one from the garden.

**For the people using it**

- A switch at the foot of every page stops all movement, remembered on that device.
  `BIRD_SITE_ANIMATIONS=off` stops it for everyone, and a device set to reduce
  motion never gets any.
- A kitchen screen (`?kitchen=1`): a big, hands-off view for a tablet left on a counter.

None of the extras needs a key except the reference recordings, and each can be
turned off in `.env`.

## Pictures of the birds

Set `BIRD_ILLUSTRATIONS` in `.env`:

| Value | What you get | What it needs |
| --- | --- | --- |
| `wikipedia` | The lead photograph from each bird's Wikipedia article. | Nothing. This is the default. |
| `generated` | A matching set of cut-out drawings, which also perch on the branch at the top of each page at their real relative sizes. Wikipedia photos fill in for birds not drawn yet. | The illustration generator (below), or `BIRD_ILLUSTRATIONS_URL` pointing at someone else's. |
| `none` | A coloured tile with the bird's initial. | Nothing. |

### The illustration generator

`birds sync` looks at what a station has heard, and for each new species asks an
image model for one drawing, removes the background and any painted ground under the
feet (so the bird can perch anywhere), and stores it. Each species
is drawn once and cached, with a daily cap, so the cost is small and one-time.

**More than one house:** the generator listens to one station, `BIRD_DETECTOR_URL`. Set
`BIRD_FAMILY_FEEDS_URL` to the family site's feeds (`https://<site>/bird-feeds`) so it
also draws birds that only the other houses have heard.

Run `npm install --omit=dev` first; the generator is the one part that needs packages.

- **Your own OpenAI key:** set `BIRD_IMAGE_PROVIDER=openai` and `BIRD_IMAGE_API_KEY`.
  The model and quality are settings; see `.env.example`.
- **Another provider:** `src/provider/` is a small interface (`generate()` returns
  an image). Add a file beside `openai.js` and register it in `src/provider/index.js`.
- **No spend while trying it out:** `BIRD_IMAGE_PROVIDER=mock` or
  `BIRD_GENERATION_DRY_RUN=true`.

Drawings made before the ground was removed automatically can be fixed in place,
for free: `birds deground --dry-run` lists them and `birds deground` fixes them.

`birds admin` runs a small password-protected site for reviewing, redrawing and
restyling the art. See [docs/BACKGROUND.md](docs/BACKGROUND.md),
[docs/ADMIN.md](docs/ADMIN.md) and [docs/API.md](docs/API.md).

### Poses: asleep and in flight

A bird is one flat drawing, so on its own it can hop and sway but not tuck its head
in or flap. `birds poses` asks an image model to redraw each bird three more times
(asleep, wings up, wings down, and for owls the head turned each way), checks every
result against the original, and keeps only the ones that pass:

```bash
npm install --omit=dev
BIRD_GENERATION_DRY_RUN=true node bin/birds.js poses    # says what it would draw
node bin/birds.js poses                                 # draws what is missing
```

It needs `BIRD_IMAGE_API_KEY` and works from the drawings in `BIRD_ILLUSTRATIONS_URL`.
Set `BIRD_GENERATION_POSES=true` to have `birds sync` do this for each new bird by itself,
within the same daily cap; it tries a bird three times at most.
At medium quality a bird costs about 16 US cents, once. The drawings are kept in
`data/poses/` and published with the feeds on the next `collect`. Without poses
everything still works: birds glide in and sleep with their eyes open.

### The bird pages: maps and facts

Each bird's page shows where that bird is through the year, when to expect it, how big it
is, what it eats, how its numbers have changed, and its habits in that garden. The maps
and facts are in `src/collector/atlas/`, made once by [tools/atlas](tools/atlas/README.md);
nothing is asked of another service when a page is opened. They cover the 410 birds of
southern British Columbia and its neighbours. For another part of the Americas, run the
tool with your own `--box`. A bird that is not in the atlas simply has no map.

## Privacy and safety

- A station's microphone can catch voices. The collector copies only one short
  clip per species per day, and deletes clips after 60 days by default.
- The add-on's API is read-only. Without a token or other access control, anyone
  who can reach the Pi's address can read its detections.
- BirdNET-Pi's own web interface, including its live audio stream, is not
  protected by this project. If a Pi has a public address, put access control in
  front of all of it.
- A station's latitude and longitude are used only to ask for the weather and air
  quality (rounded to about a kilometre) and to work out sunrise, sunset and the
  aurora. They are never written to the public feeds; only the results
  are, and the 75 km map square the house is in, which places it on a bird's map.
- The site sets no cookies and has no analytics. A reader's choices (movement off,
  kitchen screen) are kept in their own browser. It does load its typefaces from
  Google Fonts, and drawings and recordings from wherever they are hosted.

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
Weather and air quality are from [Open-Meteo](https://open-meteo.com/), and the Kp
index from the [NOAA Space Weather Prediction Center](https://www.swpc.noaa.gov/).
Bird descriptions and photographs are from [Wikipedia](https://www.wikipedia.org/),
and reference recordings from [xeno-canto](https://xeno-canto.org).

## Licence

[MIT](LICENSE)
