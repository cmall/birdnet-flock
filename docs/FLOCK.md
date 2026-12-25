# The collector and the family site

One job polls every BirdNET-Pi station,
stores the detections in a SQLite database on the server, and writes static JSON
feeds for the family site. The browser never talks to a Pi.

```
birds setup                   question-and-answer set-up
birds start                   serve the site and poll the stations, in one program
birds collect                 poll every station, then write the feeds (cron target)
birds collect --rebuild       also rewrite every day and species file
birds collect --no-wikipedia  skip Wikipedia lookups
```

Needs **Node 22.13 or newer** (it uses the built-in `node:sqlite`, so there is no
native module to build). The other `birds` commands still run on Node 20.

## Set up

`node bin/birds.js setup` asks a few questions and does all of this for you; see
the README. `node bin/birds.js start` then serves the site and polls the stations
every five minutes (`BIRD_SITE_PORT`, default 8080; `BIRD_COLLECT_EVERY_MINUTES`,
default 5), so no web server or cron job is needed.

By hand, or behind your own web server:

1. Install the add-on on each Pi (below).
2. Copy `stations.example.json` to `data/stations.json` and edit it. `data/` is
   git-ignored and must stay outside the web root.
3. Set `BIRD_FEED_DIR` to a folder the web server serves, and
   `BIRD_FEED_PUBLIC_BASE_URL` to its URL path (see `.env.example`).
4. Schedule the collector, e.g. every 5 minutes (see `deploy/cron.example`):
   `*/5 * * * * cd ~/birdnet-flock && node bin/birds.js collect >> ~/birdnet-flock-collect.log 2>&1`

### Renaming a house

`node bin/birds.js name` lists the houses. To change what one is called:

    node bin/birds.js name hillcrest "Grandma's garden"

The new name (up to 40 letters) shows everywhere on the site straight away. The
house keeps its `id`, web addresses, colour and history, and nothing changes on
the Pi. Names read best where they follow "at" or "visited": "birds visited
Grandma's garden".

### Icons

Each house has its own icon for browser tabs and phone home screens: a bird whose
colours go with the house's, and a Western Tanager for the shared front page. For a
colour outside the built-in ones, run
`node tools/icons/build.js "#7a4fb5" path/to/bird.webp` and add the colour to
`ICON_COLOURS` in `site/flock.js`; until then that house uses the shared icon.

### Birds that move

On today's page the birds on the branch fidget, sleep after dark (night birds such
as owls stay awake), fluff up below zero, shake in the rain and rock with the wind.
A bird heard while the page is open flies in. None of it runs for a reader who has
asked their device for reduced motion, or with `?still=1`.

Each bird is one flat drawing, so the whole bird moves. A bird can also have extra
drawings of itself, which make it sleep and fly properly:

| Pose | What it is |
| --- | --- |
| `asleep` | Head tucked, eyes shut, drawn in the same square frame as the perched drawing. |
| `flyUp`, `flyDown` | The two ends of a wingbeat, trimmed to the bird, with `ratio` (height / width) and `bodyY` (the body line as a fraction of the height) so the body stays still while the wings swap. Always a pair. |

Poses reach the site through `illustrations.json`, from either source:

- the illustration API, as `image.poses` on a bird;
- a local folder, `data/poses/` (`BIRD_POSES_DIR`): a `manifest.json` of
  `{"<species-key>": {"asleep": {"file": "asleep.webp"}, "flyUp": {"file": "fly-up.webp", "ratio": 0.9, "bodyY": 0.74}, ...}}`
  with the files in `data/poses/<species-key>/`. The collector copies them into
  `<feeds>/poses/`. `src/assets/pose-prepare.js` turns a cut-out drawing into these files.

`node bin/birds.js poses` draws the three poses for every bird in the illustration
list that does not have them yet (about 16 US cents a bird at medium quality), checks
each one, and keeps only those that pass. It honours `BIRD_GENERATION_DRY_RUN`. A bird
that is later redrawn loses its poses until the command is run again. With
`BIRD_GENERATION_POSES=true`, `birds sync` draws missing poses by itself and publishes
them in the illustration API.

### The sky

Besides the weather, the sky shows:

| What | When | From |
| --- | --- | --- |
| The moon's real phase | Every night | Worked out from the date |
| Shooting stars | Clear nights of the Perseids (11 to 13 August) and Geminids (13 and 14 December) | The date |
| Northern or southern lights | Clear nights when the Kp index is high enough for the house's latitude | NOAA (`BIRD_AURORA_URL`) |
| Smoke haze and an orange sun | Fine particles (PM2.5) of 35 µg/m³ or more | Open-Meteo air quality (`BIRD_AIR_URL`) |
| A rainbow | For 45 minutes after rain stops, in daylight | The weather readings |
| Clouds crossing the sky | Wind of 20 km/h or more, in the direction it blows | The weather readings |
| Frost, or a cap of snow, on the branch | Below zero; while it snows | The weather readings |
| A skein of geese; a cloud of starlings | Geese heard today; 25 or more starling detections today | The day's birds |

### The year, the day and the bird

- **Seasons:** the branch is bare in winter, in bud in March, in blossom in April and May, in leaf through summer and turning in autumn (six months later south of the equator).
- **Holidays:** coloured lights through December, with a red hat on up to three birds on the 24th and 25th (only birds whose heads suit one); pumpkins on the branch from 24 to 31 October.
- **Stories on a bird's card:** "Here 41 days running" (three or more), and "Welcome back" with how long it was away (45 days or more) and when it arrived the year before.
- **Milestones:** a note, and confetti the first time it is seen, when a house reaches 10, 25, 50, 75, 100... different birds.
- **When they came:** a bar for each hour of the day and the birds heard in the dark (more than half an hour outside sunrise to sunset, worked out from the house's position).
- **The year in review:** `/<house>/year/<year>`, linked from the list of every bird and, from 26 December to 14 January, from today's page.
- **Reference recordings:** with `BIRD_XENO_CANTO_KEY` set, each bird's page offers a clean recording from xeno-canto, with its recordist and licence.
- **Kitchen screen:** `?kitchen=1` makes a big, hands-off view for a tablet on a counter; `?kitchen=0` leaves it.

Surprises, for whoever maintains this: an owl turns its head towards the pointer (it needs
the `lookLeft` and `lookRight` poses, which `birds poses` draws for owls); three quick
taps on a crow; a cat, on about one visit in forty; an umbrella in heavy rain; and
`site/penguin.webp` on the first of April. `?egg=cat`, `?egg=umbrella` and
`?egg=penguin` show them on demand, as do `?season=`, `?holiday=` and `?hats=1`.

### Turning movement off

- A reader: the switch at the foot of every page ("Keep them still"), remembered on that device.
- For everyone: `BIRD_SITE_ANIMATIONS=off` in `.env`. A reader can still turn it on for themselves.
- A device set to reduce motion never gets movement.

To try a scene: `?sky=night`, `?temp=-6`, `?weather=rain`, `?wind=45`, `?demo=arrive`,
`?moon=0.5`, `?aurora=1`, `?meteors=1`, `?smoke=smoke`, `?rainbow=1`, `?flock=geese`, `?flock=starlings`.

### Station list

| Field | Meaning |
| --- | --- |
| `id` | Lowercase slug. Becomes the folder name in the feeds. |
| `label` | What the family calls the house. |
| `baseUrl` | The station's hostname, e.g. `https://birdnet.example.org`. |
| `timezone` | IANA zone the Pi's clock is set to. BirdNET-Pi stores local time with no zone. |
| `adapter` | `birdnet-pi` (the only one so far; BirdNET-Go would be a second adapter). |
| `minConfidence` | Detections below this are stored but never shown. Default 0.7. |
| `access` | `true` sends the Cloudflare Access service token (`BIRD_ACCESS_CLIENT_ID` / `BIRD_ACCESS_CLIENT_SECRET`). |
| `blockSpecies` | Scientific names never shown for this station. |
| `color` | The house's colour on the family site, e.g. `#2e7d4f`. |
| `siteUrl` | The house's own address on the family site, e.g. `https://garden.example.org`. Optional. Must not be the same host as `baseUrl`. |
| `latitude`, `longitude` | Rough position of the house, for the weather and the sun. One decimal place is plenty. Optional; never written to the feeds. |

A station whose add-on was installed with `--token` needs that secret in `.env`
as `BIRD_STATION_TOKEN_<ID>` (the station id in capitals, dashes as underscores).

### The add-on on each Pi

`birdnet-pi/install.sh` installs the two API endpoints on a station; see
[birdnet-pi/README.md](../birdnet-pi/README.md). `detections-since.php` returns
rows after a given SQLite `rowid`, oldest first, which is what lets the collector
pick up exactly where it left off.

Against a station that only has the older `recent-detections.php`, the collector
falls back to it (last 7 days, no clip names) and logs a warning. Rows are
de-duplicated on station + date + time + species, so installing the full add-on
later backfills the whole history without duplicates and adds the clip names.

## What a run does

1. For each station, fetch pages after the stored cursor and append them. The
   cursor is saved after every page.
2. A station that fails is skipped. Its feeds keep the last data and
   `stations.json` shows `online: false` with `lastReachedAt`. The next good poll
   backfills from the cursor. The command exits non-zero only if every station failed.
3. Resolve each new species on Wikipedia once (Wikidata taxon name, then the
   scientific name as a title). Unresolved species are retried weekly and listed
   at the end of the run; fix them in `data/wikipedia-overrides.json`:
   `{"Larus argentatus": "American herring gull"}`.
4. Copy the highest-confidence clip and spectrogram per species per day
   (last `BIRD_COLLECTOR_CLIP_DAYS` days only; needs the cursor shim). Clips older
   than `BIRD_COLLECTOR_CLIP_KEEP_DAYS` (default 60) are deleted and their day
   files rewritten without the "Hear it" button; set it to 0 to keep them forever.
5. Write the feeds.

## Feeds

All under `BIRD_FEED_DIR`, linked with `BIRD_FEED_PUBLIC_BASE_URL`.

| File | What's in it |
| --- | --- |
| `stations.json` | Every station: `online`, `lastReachedAt`, `speciesToday`, links |
| `<station>/today.json` | Today's birds (station-local day), plus `previousDay` for quiet mornings |
| `<station>/days/index.json` | Every day with birds, newest first |
| `<station>/days/<date>.json` | One day's birds |
| `<station>/birds.json` | Every species the house has ever heard: days heard, first and latest date |
| `species/<sci-slug>.json` | Wikipedia summary, lead photo, facts and map from the atlas, and for each house: when it heard the bird, the hours and months it comes, its arrivals, the birds it comes with and the newest recording kept |
| `maps/<sci-slug>.webp` | Where the bird is through the year: 48 small grids, one per quarter of a month (see `tools/atlas/README.md`) |
| `clips/<station>/<date>/<species>.mp3` and `.png` | Best clip of the day and its spectrogram |

A bird in a day file:

```json
{
  "speciesKey": "stellers-jay",
  "commonName": "Steller's Jay",
  "scientificName": "Cyanocitta stelleri",
  "visitCount": 3,
  "detectionCount": 14,
  "firstHeardAt": "2026-12-13T14:42:10.000Z",
  "lastHeardAt": "2026-12-13T22:10:00.000Z",
  "firstHeardLocal": "07:42",
  "lastHeardLocal": "15:10",
  "highestConfidence": 0.95,
  "visits": [{"startAt": "…", "endAt": "…", "startLocal": "07:42", "endLocal": "07:51", "detections": 6}],
  "firstEver": false,
  "clip": {"audioUrl": "/bird-feeds/clips/home/2026-12-13/stellers-jay.mp3", "spectrogramUrl": "…png"},
  "speciesUrl": "/bird-feeds/species/cyanocitta-stelleri.json"
}
```

Each bird also carries `daysHeard` (days this house has heard it) and `rare`
(true when that is no more than `BIRD_RARE_SHARE` of the station's days, 2% by
default and never fewer than 3 days). A new station flags nothing as `firstEver`
or `rare` for its first `BIRD_STATION_SETTLE_DAYS` (14), since everything is new
to it. The branch at the top of a house page shows new and rare birds first, then
the day's most frequent visitors.

Detections of one species within `BIRD_VISIT_GAP_MINUTES` (default 10) are one
visit. Birds are listed newest visitor first. `firstEver` marks the first day a
house has heard a species.

Times: `…At` fields are UTC instants; `…Local` fields are the clock time at the
station. The conversion uses the server's time-zone data, so keep it current
(Node's ICU and the Pi's `tzdata` must agree on the zone's rules).

## The family site (flock.example.org)

`site/` is the family site: three static files (`index.html`, `flock.css`,
`flock.js`) that read the feeds above. No build step.

Preview it with the feeds on this machine:

```bash
BIRD_FEED_DIR=./.bird-feeds node bin/birds.js collect   # refresh the feeds
node bin/flock-dev.js                                   # http://localhost:4173
```

Pages: `/` (all houses; goes straight to the house when there is only one),
`/<house>` (today), `/<house>/<yyyy-mm-dd>` (an earlier day),
`/<house>/birds` (every bird the house has heard) and `/<house>/bird/<species>`.

A house can also have its own address. Give the station a `siteUrl`
(`https://garden.example.org`), point that name at this same site (add it to the
vhost's `server_name` and its certificate), and on that address the house is the
front page: `/`, `/<yyyy-mm-dd>` and `/bird/<species>`. Links between houses then
use each house's own address. The Pi itself must be on a different name
(`baseUrl`), for example `pandora-pi.example.org`.

Updates can deploy themselves: `.github/workflows/deploy.yml` tests the project,
copies it to your server over SSH and republishes the site files on every push,
once you give the repository its two secrets and one variable (the file explains
them). The first-time setup is below.

To deploy the first time:

1. Copy the files in `site/` to the flock.example.org webroot.
2. Point the collector's `BIRD_FEED_DIR` at `<webroot>/bird-feeds` and keep
   `BIRD_FEED_PUBLIC_BASE_URL=/bird-feeds`. Exclude `bird-feeds/` from any rsync
   `--delete`, like `bird-assets/` on example.org.
3. Send unknown paths to `index.html` so `/brookswood` and the other page
   addresses work. In the site's nginx vhost:
   `location / { try_files $uri $uri/ /index.html; }`

The birds on the branch are drawn at believable relative sizes, from a table of
typical body lengths (`src/collector/body-lengths.js`). The scale is softened so
an eagle doesn't dwarf a hummingbird, but a longer bird is never drawn smaller
than a shorter one. A run lists any species the table lacks; add them to
`data/body-lengths.json` as `{"Scientific name": 23}` (centimetres).

Each house's colour comes from `color` in the station list. Bird pictures come
from `illustrations.json`, which the collector rewrites on every run from the
source chosen with `BIRD_ILLUSTRATIONS`: `generated` (drawings from the
illustration generator's API at `BIRD_ILLUSTRATIONS_URL`, with Wikipedia photos
for birds not drawn yet), `wikipedia` (photos only) or `none`. Only drawings
perch on the branch; photographs stay in their tiles.

### The sky

For a station with `latitude` and `longitude`, the collector asks
[Open-Meteo](https://open-meteo.com/) for the current weather and the sunrise and
sunset times on every run and puts them in `stations.json` (`weather`). The site
then paints that house's sky to match:

- **Sun:** it rises on the left, is highest at midday and sets on the right, using
  the real sunrise and sunset. Dawn and dusk colours appear around those times,
  and night has a moon and stars.
- **Weather:** clear, partly cloudy, cloudy, fog, drizzle, rain, snow or thunderstorm.
- **Temperature:** frosted hills at 0°C and below, sun-dried hills from 27°C.
- A line under the title reads, for example, "Light rain, 5°C right now".

Without a position, or if the reading is more than three hours old, the sky falls
back to the house's clock and fair weather. Earlier days always show a fair day.

Open-Meteo needs no key and is free for non-commercial use (under 10,000 calls a
day; three stations every ten minutes is about 430). Its data is CC BY 4.0, so the
site's footer credits it. Set `BIRD_WEATHER_URL=off` to turn the weather off.

To try a sky out, add any of these to a house page's address:
`?sky=dawn|day|dusk|night`, `?sun=0.5` (0 is sunrise, 1 is sunset),
`?weather=clear|partly-cloudy|cloudy|fog|drizzle|rain|snow|thunder`, `?temp=-5`.
