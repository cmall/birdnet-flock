# Deploying the bird worker on CloudPanel (site user: `site`)

The website (example.org) stays a **Static** site. The worker runs as a **cron job**
under the `site` user and writes its output into the site's webroot, so
example.org serves `/bird-assets/recent.json` and the images with no extra site,
no extra domain, and no reverse proxy.

Paths used below:

| What | Path |
| --- | --- |
| Site webroot (served) — this is `BIRD_ASSET_STORAGE_DIR` | `/home/site/htdocs/example.org` |
| Asset output the worker creates inside it (served at `/bird-assets`) | `/home/site/htdocs/example.org/bird-assets` |

> **Important:** `BIRD_ASSET_STORAGE_DIR` is the **webroot**, not the `bird-assets`
> subfolder. The worker already prefixes every file with `bird-assets/`, so it
> creates and fills `<webroot>/bird-assets/` itself. Pointing it at
> `.../example.org/bird-assets` would write to `.../bird-assets/bird-assets/` and
> the site would serve nothing.
| Worker code (NOT web-served) | `/home/site/birds-worker` |
| Worker `.env` (secrets, NOT web-served) | `/home/site/birds-worker/.env` |

> The webroot must match the `REMOTE_DIR` your GitHub Action rsyncs to. If your
> doc root is a subfolder (e.g. `.../example.org/public`), use that instead.

---

## 1. Install Node 20+ (once, as root)

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # expect v20.x  (cron will use /usr/bin/node)
```

## 2. Install the worker (as the `site` user)

```bash
sudo su - site

# get the worker code (your example.org repo contains the birds/ folder)
git clone <your-example.org-repo-url> ~/birds-worker
cd ~/birds-worker/birds
npm install --omit=dev      # installs sharp + openai
```

(If you'd rather not clone the whole repo, `scp -r` just the `birds/` folder to
`/home/site/birds-worker/birds` instead.)

## 3. Configure it

Create `/home/site/birds-worker/.env`:

```dotenv
BIRD_BACKGROUND_ENABLED=true
BIRD_LOOKBACK_HOURS=24
BIRD_MAX_SCENE_SPECIES=40
BIRD_MAX_VISIBLE_COUNT=24

BIRD_STYLE_KEY=flat-geometric
BIRD_STYLE_VERSION=1
BIRD_PROMPT_VERSION=1

# Detector: 'birdnetpi-scrape' needs no changes on the Pi (reads today's list).
BIRD_DETECTOR=birdnetpi-scrape
BIRD_DETECTOR_URL=https://birdnet.example.org

# The WEBROOT (not the bird-assets subfolder). The worker writes into a
# bird-assets/ folder it creates here, served at /bird-assets.
BIRD_ASSET_STORAGE_DIR=/home/site/htdocs/example.org
BIRD_ASSET_STORAGE_PREFIX=bird-assets
BIRD_ASSET_PUBLIC_BASE_URL=/bird-assets

# Image generation — start OFF (real species, curated SVG art, zero cost).
# To enable AI art: paste a key AND set DRY_RUN=false.
BIRD_IMAGE_PROVIDER=openai
BIRD_IMAGE_MODEL=gpt-image-2.5-flare
BIRD_IMAGE_API_KEY=
BIRD_GENERATION_DRY_RUN=true
BIRD_GENERATION_MAX_NEW_PER_DAY=3
BIRD_GENERATION_MIN_DETECTIONS=1
BIRD_GENERATION_MIN_CONFIDENCE=0.7

BIRD_LOG_LEVEL=info
```

## 4. Test once by hand (as the site user)

```bash
cd ~/birds-worker/birds
node bin/birds.js sync
```

Then open **https://example.org/bird-assets/recent.json** — you should see today's
real species. Reload example.org and the background shows them (as the flat
per-species art while generation is off).

## 5. Schedule it (CloudPanel UI)

CloudPanel → Sites → **example.org** → **Cron Jobs** → Add. Run **as user `site`**:

```
cd /home/site/birds-worker/birds && /usr/bin/node bin/birds.js sync >> /home/site/birds-worker/sync.log 2>&1
```

Pattern: hourly (`17 * * * *` is fine). Done — it now refreshes every hour.

---

## Turning on AI-generated art

1. Update the worker to get the quality control, then edit `.env`:
   ```bash
   cd ~/birds-worker && git pull && cd birds && npm install --omit=dev
   ```
   In `.env` set:
   ```dotenv
   BIRD_IMAGE_API_KEY=sk-...          # your OpenAI key (never commit)
   BIRD_GENERATION_DRY_RUN=false
   BIRD_IMAGE_QUALITY=medium          # low ($0.011) | medium ($0.042) | high ($0.167) per image
   ```
2. Smoke-test one image before unleashing the daily cap:
   ```bash
   node -e "import('sharp').then(()=>console.log('sharp OK')).catch(e=>console.error('sharp FAIL',e.message))"
   node bin/birds.js generate --species "American Crow" --scientific "Corvus brachyrhynchos"
   ```
   It should print `ready → /bird-assets/...`; open that URL to see the image. If it
   printed `failed`, run `node bin/birds.js list-assets` and read the error column
   (common causes: OpenAI org not verified for GPT Image models, a retired model name, or a bad key).
3. Run the full sync. New species generate (default **max 3/day**), are processed to
   transparent WebP, cached under `bird-assets/`, and shown next reload. Existing
   assets are never re-generated:
   ```bash
   node bin/birds.js sync
   node bin/birds.js list-assets
   ```
4. To backfill your whole species list faster than 3/day, temporarily raise
   `BIRD_GENERATION_MAX_NEW_PER_DAY` (e.g. to 20), run `sync` a few times, then set it
   back. Cost is one-time per species (~$0.90–$3.50 total for ~83 species at low–medium).
5. Manage them: `node bin/birds.js list-assets`, `... retry-failed`,
   `... review --species "Steller's Jay" --approve|--reject|--regenerate`.

> **Model note:** `gpt-image-1` was shut down on 2026-10-23 (requests fail with
> "The model 'gpt-image-1' does not exist"), and `gpt-image-1-mini` / `gpt-image-1.5`
> follow on 2026-12-01. Use `gpt-image-2.5-flare` (fast, everyday) or
> `gpt-image-2.5-sunburst` (most capable). Check OpenAI's deprecations page when a
> model starts returning 400s. Already-generated assets are cached and unaffected
> by any model change.

## True rolling 24h (stop the midnight reset) + generate every species

`birdnetpi-scrape` reads BirdNET-Pi's *today* page, so the scene empties at midnight.
Switch to the shim for a real rolling 24-hour window that spans midnight, which also
unlocks the all-species backfill.

1. **Install the shim on the BirdNET-Pi box** (birdnet.example.org — the Pi, not CloudPanel).
   Copy `birdnet-pi/recent-detections.php` into BirdNET-Pi's **Caddy web root**
   — the `root *` path in `/etc/caddy/Caddyfile` (usually `~/BirdSongs/Extracted`), NOT
   `~/BirdNET-Pi/scripts` (Caddy's php_fastcgi falls back to the homepage for files it
   can't find in the web root):
   ```bash
   grep -E '^\s*root ' /etc/caddy/Caddyfile          # shows the web root, e.g. ~/BirdSongs/Extracted
   cp recent-detections.php <that-web-root>/
   curl -s "https://birdnet.example.org/recent-detections.php?hours=24" | head -c 200   # expect JSON
   ```
2. **Point the worker at it** — in `~/.env`:
   ```dotenv
   BIRD_DETECTOR=birdnetpi-http
   BIRD_DETECTOR_URL=https://birdnet.example.org
   ```
3. **Backfill every species** BirdNET-Pi has ever heard (ignores the daily cap):
   ```bash
   cd ~/birds && node bin/birds.js generate-all
   # options: --limit 20 (do a batch), --force (regenerate existing)
   ```
   This uses the shim's `?all=1` mode to list all distinct species, then generates any
   that don't already have an image. Re-runnable and idempotent — already-done species
   are skipped. Cost is one image per new species (~$0.04 at medium).

After this, `sync` (hourly cron) keeps the scene to a true last-24h window and generates
new species as they first appear.

## Admin site and public API

- **Admin site** (check, regenerate and publish birds, edit prompts and styles):
  see [ADMIN.md](ADMIN.md). Set `BIRD_ADMIN_PASSWORD` in `.env`, install
  `deploy/birds-admin.service`, and add a CloudPanel *Reverse Proxy* site for
  `birds-admin.example.org` → `http://127.0.0.1:3077`.
- **Public JSON API** for the picture frame and anything else: see [API.md](API.md).
  It's written by every sync to `/bird-assets/api/v1/`.

## Notes / gotchas

- **Secrets stay out of the webroot.** `.env` lives in `~/birds-worker/birds`, not
  under `htdocs`, so it's never served. Don't move it.
- **Deploys won't wipe assets.** Your GitHub Action rsyncs with
  `--exclude 'bird-assets/***'`, so pushing the site leaves the worker's output
  intact. (Confirm `REMOTE_DIR` = the webroot above.)
- **`birdnetpi-scrape` is "today", not a rolling 24h.** For a true 24h window
  (spanning midnight), copy `birdnet-pi/recent-detections.php` into your
  BirdNET-Pi web root and switch `.env` to `BIRD_DETECTOR=birdnetpi-http`.
- **Updating the worker later:** `cd ~/birds-worker && git pull && cd birds && npm install --omit=dev`.
- **cron uses `/usr/bin/node`** (absolute path) so it doesn't depend on the login PATH.
