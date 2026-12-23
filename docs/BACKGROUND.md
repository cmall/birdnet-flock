# Bird Activity Background

An automated, animated background for [example.org](https://example.org) that shows the
bird species detected in the yard over the last 24 hours, in a layered **paper‑cut**
illustration style. Species images are generated **once** on first appearance, cached
permanently, and animated in the browser with lightweight procedural motion.

The site is a **static Eleventy site deployed by rsync**, so there is no web runtime.
All the heavy work (fetch detections → generate assets → process images → publish a
scene manifest) runs in a **server‑side worker on a schedule**, next to BirdNET‑Pi.
The static frontend just fetches one small JSON file and some WebP images.

---

## Architecture

```mermaid
flowchart TD
  subgraph Server["Your server (next to BirdNET-Pi)"]
    CRON[cron / systemd timer] -->|hourly| SYNC[birds sync]
    SYNC -->|HTTP JSON| PHP[recent-detections.php shim]
    PHP -->|read-only| DB[(BirdNET-Pi birds.db)]
    SYNC --> AGG[aggregate 24h → RecentBird]
    AGG --> ENSURE{asset ready?}
    ENSURE -- no, under daily cap --> GEN[OpenAI GPT Image]
    GEN --> PROC[sharp: bg-removal, trim, canvas, thumbnail, WebP]
    PROC --> STORE[(bird-assets/ on disk)]
    ENSURE -- yes --> STORE
    SYNC --> MANIFEST[write recent.json]
    MANIFEST --> STORE
  end

  subgraph Static["Static site (rsync-deployed, excludes bird-assets/)"]
    BROWSER[Browser] -->|fetch /bird-assets/recent.json| STORE
    BROWSER -->|lazy-load WebP| STORE
    BROWSER --> BG[BirdActivityBackground: CSS/WAAPI]
  end
```

### Data flow

1. **Detections** — `recent-detections.php` (a ~30‑line shim you drop into BirdNET‑Pi)
   exposes the last N hours of detections as JSON, reusing BirdNET‑Pi's own read‑only
   `birds.db` handle. The worker's HTTP adapter reads it.
2. **Aggregate** — detections are normalized to stable species keys and rolled up into
   `RecentBird` rows (count, first/last seen, top confidence) over a 24h window.
3. **Ensure assets** — for each species without a usable asset, and only within the
   daily cap / confidence gate, the worker generates one image, processes it, and stores
   versioned WebP outputs. Everything is idempotent and locked, so concurrent runs never
   double‑generate.
4. **Publish** — the worker writes `bird-assets/recent.json` (the scene manifest with a
   deterministic layout). The browser fetches it and animates the birds.

---

## Repository layout

```
birds/
  bin/birds.js                 CLI (sync, refresh, admin, seed, generate, retry-failed, list-assets, review)
  admin/                       the admin website (server.js, auth.js, public/) — see ADMIN.md
  deploy/birds-admin.service   systemd unit for the admin site
  src/
    config.js                  typed env config (+ effectiveConfig: the admin's site style)
    prompts/library.js         styles, versioned prompt templates, per-species notes
    api/public.js              the static public JSON API (see API.md)
    sightings.js               first/last-heard log across syncs
    logger.js                  structured JSON logs with secret redaction
    types.js                   JSDoc typedefs for the whole system
    species/normalize.js       stable species-key normalization
    profiles.js                animation-profile mapping table
    detections/                mock + BirdNET-Pi HTTP source, 24h aggregation
    provider/                  provider interface + mock + OpenAI + versioned prompt
    assets/                    processing (sharp), background removal, storage, store, ensure,
                               drafts (generate → review → publish), versions, raw sources
    scene/layout.js            deterministic seeded scene layout
    sync.js                    the 24h workflow (cron entry point)
    util/                      hashing + dotenv loader
  birdnet-pi/recent-detections.php   JSON shim for BirdNET-Pi
  test/                        node:test suite (no extra framework)
  .env.example

# Frontend (in the Eleventy site)
src/js/bird-background.js                          the animated component (vanilla, deferred)
src/_includes/partials/global/bird-background.njk  markup + scoped CSS (included in base.njk)
src/bird-assets/recent.json                        committed sample manifest (dev preview)
```

---

## Local development

The whole thing runs with **no paid API and no BirdNET‑Pi** using mock data:

```bash
npm install                     # sharp + openai (server also needs these)
npm test                        # node:test suite (incl. the admin site)

# write a mock scene manifest into the site for a live dev preview
BIRD_GENERATION_DRY_RUN=true BIRD_ASSET_STORAGE_DIR=/tmp/ba \
  node bin/birds.js seed --out ../src/bird-assets/recent.json
```

Then run the site as usual (`npm start` in the repo root) and open the home page. The
background appears behind the content using bundled fallback silhouettes. Add
`?birddebug=1` to the URL to overlay species names, zones and movement styles.

To exercise real image generation locally (costs money), set `BIRD_IMAGE_PROVIDER=openai`
and `BIRD_IMAGE_API_KEY=...`, then:

```bash
node bin/birds.js generate --species "Steller's Jay" --scientific "Cyanocitta stelleri"
```

### See your REAL birds now (zero server install)

The dev sample is mock data. To pull the birds actually heard at birdnet.example.org —
no shim, no API key, using BirdNET-Pi's existing page — run the worker in scrape mode
and write the manifest straight into the site:

```bash
BIRD_DETECTOR=birdnetpi-scrape \
BIRD_DETECTOR_URL=https://birdnet.example.org \
BIRD_IMAGE_PROVIDER=mock BIRD_GENERATION_DRY_RUN=true \
BIRD_ASSET_STORAGE_DIR=./.bird-assets \
node bin/birds.js seed --out ../src/bird-assets/recent.json
```

Reload the site and the background shows today's real species (as fallback silhouettes,
since generation is off). Note: `birdnetpi-scrape` reads BirdNET-Pi's *today* view, not a
true rolling 24h. For a real 24h window (and to run unattended on the server), install the
shim and use `BIRD_DETECTOR=birdnetpi-http` — see below.

---

## Running the worker (server)

The worker lives in the repo; deploy it once to the server (co‑located with BirdNET‑Pi):

```bash
# on the server
git clone <repo> ~/birdnet-flock && cd ~/birdnet-flock/birds
npm ci --omit=dev            # installs sharp + openai
cp .env.example .env         # then fill in secrets (see below)
```

Point `BIRD_ASSET_STORAGE_DIR` at the directory your web server serves as
`/bird-assets` (e.g. `/var/www/example.org/bird-assets`). Because the deploy rsync
**excludes `bird-assets/`**, these files survive site deploys.

Install the detections shim into BirdNET‑Pi's web root:

```bash
cp birdnet-pi/recent-detections.php ~/BirdNET-Pi/homepage/
# reachable at https://birdnet.example.org/recent-detections.php?hours=24
```

Schedule the sync (cron example — hourly):

```cron
17 * * * * cd /home/you/birdnet-flock && /usr/bin/node bin/birds.js sync >> /var/log/birds.log 2>&1
```

or a systemd timer if you prefer. The sync is safe to run frequently: it only generates
**new** species and respects the daily cap.

---

## Configuration

All configuration is environment variables (see `.env.example` for the full annotated
list). Highlights:

| Variable | Purpose |
|---|---|
| `BIRD_IMAGE_PROVIDER` / `BIRD_IMAGE_MODEL` / `BIRD_IMAGE_API_KEY` | provider (`openai`\|`mock`) + model + **secret** key |
| `BIRD_DETECTOR` / `BIRD_DETECTOR_URL` / `BIRD_DETECTOR_AUTH` | `birdnetpi-http` (shim, true 24h) \| `birdnetpi-scrape` (zero-install, today) \| `mock`; base URL; optional `Header: value` |
| `BIRD_ASSET_STORAGE_DIR` / `BIRD_ASSET_PUBLIC_BASE_URL` | where assets are written / the URL they're served at |
| `BIRD_STYLE_KEY` / `BIRD_STYLE_VERSION` / `BIRD_PROMPT_VERSION` | visual style + versions (bump to regenerate) |
| `BIRD_GENERATION_MAX_NEW_PER_DAY` | hard cost cap on new species per day (default 3) |
| `BIRD_GENERATION_MIN_CONFIDENCE` / `BIRD_GENERATION_MIN_DETECTIONS` | quality gate before auto‑generating |
| `BIRD_GENERATION_DRY_RUN` | plan only, never call the provider / spend |
| `BIRD_ADMIN_REVIEW_REQUIRED` | require approval before an asset is used on‑scene |

Secrets are never logged (the logger redacts them) and never reach the browser (only
static images + JSON are public).

---

## Common tasks

Most of these are easier on the **admin site** ([ADMIN.md](ADMIN.md)): browse
every bird, generate drafts and publish or discard them, roll back versions,
tune size and ground line, and edit the prompt for each style. The public JSON
API for other clients is described in [API.md](API.md).

**Re-detect every live bird's feet line** (free; reads the existing images)

```bash
node bin/birds.js rebaseline --dry-run   # show what would move
node bin/birds.js rebaseline             # hand-set ones are kept; --force redoes them too
```

**Take painted ground out from under the birds** (free; no image model)

Some drawings came back standing on a soft shadow or a cream oval. New drawings have
it removed automatically; this does the same for the ones already published. The bird
itself is not touched and keeps its place on the canvas, so its poses still fit. Each
changed bird gets a new version (the old file stays), and the feet line is measured
again unless it was set by hand.

```bash
node bin/birds.js deground --dry-run                    # list the birds that have ground
node bin/birds.js deground                              # fix them and republish the API
node bin/birds.js deground --species song-sparrow       # just one (or a,b,c)
```

Drawings made by a model that cut out its own background can be see-through where the
bird is white. New drawings are only accepted on the key colour, so they cannot be. To fix
an old one, look at it on a coloured background, then:

```bash
node bin/birds.js mend --species downy-woodpecker           # fill patches the bird encloses (no cost)
node bin/birds.js mend --species downy-woodpecker --poses   # the same for its poses in data/poses
node bin/birds.js generate --species "Canada Goose" --force # a patch open to the outside: redraw it
```

**Republish the site manifest + API without a sync** (e.g. after editing records)

```bash
node bin/birds.js refresh
```

**Trigger generation for one species**

```bash
node bin/birds.js generate --species "Anna's Hummingbird" --scientific "Calypte anna"
```

**Retry failed generations**

```bash
node bin/birds.js retry-failed          # honors retry backoff
node bin/birds.js retry-failed --force  # ignore backoff
```

**List asset status**

```bash
node bin/birds.js list-assets
node bin/birds.js list-assets --status failed
```

**Review / adjust an asset** (the minimal admin workflow; runs over the record store)

```bash
node bin/birds.js review --species "Steller's Jay" --approve
node bin/birds.js review --species "Bald Eagle" --profile raptor --scale 1.3 --baseline 0.8
node bin/birds.js review --species "Some Bird" --regenerate   # queues a new assetVersion
node bin/birds.js review --species "Some Bird" --reject       # remove from scene
```

Regeneration bumps `assetVersion`; **old versions are never deleted** (immutable versioned
paths), so you can always roll back.

**Add a new visual style**

1. Add a style block to `STYLE_BLOCKS` in `src/provider/prompt.js`.
2. Add the key to `ALLOWED_STYLE_KEYS` in `src/config.js`.
3. Set `BIRD_STYLE_KEY=<new>` (and/or bump `BIRD_STYLE_VERSION`). Assets are versioned by
   style, so a new style generates a fresh, isolated set without touching the old ones.

**Change the prompt**

Edit `src/provider/prompt.js` and bump `PROMPT_VERSION`. Existing assets keep their
recorded prompt version; regenerate the ones you want with `--regenerate`.

---

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Background is empty | No `recent.json` yet (worker hasn't run) — the frontend degrades to nothing by design. Run `birds sync`. |
| Birds show as flat silhouettes | Asset still `queued`/`generating`, or the WebP 404s — the frontend falls back to bundled shapes until the image is ready. |
| `detector did not return JSON` | The BirdNET‑Pi shim isn't installed or the URL/path is wrong. Test `curl "$BIRD_DETECTOR_URL/recent-detections.php?hours=24"`. |
| All species `failed` with "dry-run" | `BIRD_GENERATION_DRY_RUN=true` — expected in dev. Unset it to generate. |
| Generation not happening | Hit the daily cap (`BIRD_GENERATION_MAX_NEW_PER_DAY`), below the confidence/detection gate, or `BIRD_ADMIN_REVIEW_REQUIRED=true`. Check `list-assets` and the logs. |
| White box, magenta fringe, or see-through patches on a bird | The OpenAI provider paints on a flat magenta key that `background-removal.js` keys out (`backgroundStrategy: "chroma-key"` in the asset's metadata). Assets made before prompt v2 used the model's own cut-out, which erases pale plumage — regenerate them with `review --regenerate`. If the model ignored the key colour, the run fails rather than publishing; retry it. |

---

## Expected ongoing costs

Generation is the only cost, and it happens **once per new species** (then cached
forever). A yard typically sees a few dozen species a year, so after the initial burst,
new generations are rare. The `BIRD_GENERATION_MAX_NEW_PER_DAY` cap (default 3) bounds any
single day's spend regardless of how many new species appear; the rest queue for later.
`BIRD_GENERATION_DRY_RUN=true` lets you preview exactly what *would* be generated for zero
cost.

## Deployment considerations

- The site deploy (GitHub Actions → rsync) **excludes `bird-assets/`** so it never wipes
  worker output. The worker owns that directory.
- Set long/immutable cache headers on `bird-assets/**/asset-v*/**` (versioned, immutable)
  and a short cache on `recent.json` (already `max-age=300`).
- Keep `BIRD_ASSET_PUBLIC_BASE_URL` and the web server's alias for
  `BIRD_ASSET_STORAGE_DIR` in sync.

## Privacy considerations

Detection data is bird species + timestamps + confidence from your own yard sensor. The
published `recent.json` contains only species names, counts, and coarse timing for the
last 24h — no audio, no precise location, no personal data. If you'd rather not reveal
exact detection times, the manifest already rounds to species‑level aggregates; you can
further coarsen `firstDetectedAt`/`lastDetectedAt` in `sync.js` before publishing.

Provider credentials live only in the server `.env`; they are never bundled, logged, or
exposed to the browser.
