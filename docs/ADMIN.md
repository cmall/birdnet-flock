# Bird admin site

A small website for looking after the birds:

- **Birds:** every species the worker knows about, with its live image, status, and when it was last heard.
- **Drafts:** generate a new image as a draft, compare it with the live one, then **Publish** or **Discard** it. The websites never show a draft.
- **Versions:** every published image is kept, and any older one can be made live again.
- **Size and placement:** change a bird's size, ground line (where the feet sit), motion profile and facing, with a preview beside another bird.
- **Ground lines:** each bird's feet line is detected automatically. Tails that hang below the feet and old painted shadows are ignored. On a bird's page, **Find the feet** re-detects it. **Settings → Re-detect ground lines** redoes every live bird for free, from the existing images. A ground line you drag by hand is kept unless you choose to redo those too.
- **Notes:** extra prompt instructions for one bird (for example "show the red eye ring"). They apply in every style.
- **Styles and prompts:** each illustration style has its own prompt template with version history. You can create styles, edit and roll back templates, preview the exact prompt for any bird, and choose which style the websites show.
- **Settings → Image model:** choose the OpenAI image model and quality, with no `.env` edit and no restart.
  - The list comes live from OpenAI, so new models such as `gpt-image-2.5-sunburst`, or whatever replaces it, show up automatically. You can also type any model id.
  - To try a model before switching, pick it from the model menu next to **Generate draft** on a bird's page. That makes one draft with it, so you can compare it with the live image.
  - **Use .env defaults** goes back to `BIRD_IMAGE_MODEL` / `BIRD_IMAGE_QUALITY`.
- **Sync now:** runs the same sync as the hourly cron job. The sync uses the model chosen in Settings for new species.

It is a plain Node server with no extra dependencies, started with `node bin/birds.js admin`. It listens on `127.0.0.1` only. CloudPanel's reverse proxy publishes it at a subdomain with HTTPS.

## 1. Settings in `.env`

Add these to the worker's `.env`, which is `/home/site/.env`:

```dotenv
BIRD_ADMIN_PASSWORD=pick-a-long-passphrase-here   # at least 12 characters
BIRD_ADMIN_PORT=3077                              # any free local port
BIRD_PUBLIC_SITE_URL=https://example.org           # prefix for image URLs in the public API
```

Optional settings:

- `BIRD_ADMIN_SESSION_DAYS`: how long a sign-in lasts. The default is 14.
- `BIRD_ADMIN_SESSION_SECRET`: the key that signs session cookies. If you don't set it, one is generated and stored in `data/admin-session-secret`.
- `BIRD_DATA_DIR`: where the worker keeps its private files. The default is `birds/data`.

To sign everyone out, change the password or delete `data/admin-session-secret`.

## 2. Test it by hand (as the site user)

```bash
sudo -u site bash -c 'cd /home/site/birds && node bin/birds.js admin'
# → {"level":"info","msg":"bird admin listening","host":"127.0.0.1","port":3077}
```

Press Ctrl-C to stop it.

## 3. Keep it running (systemd, one-time setup as root)

The admin site must run as the site user, the same user as the cron sync, so both can read and write the same files.

```bash
cp /home/site/birds/deploy/birds-admin.service /etc/systemd/system/
which node                      # if this isn't /usr/bin/node, edit ExecStart in the unit file
systemctl daemon-reload
systemctl enable --now birds-admin
systemctl status birds-admin    # should show active (running)
journalctl -u birds-admin -f    # live log
```

After a `git pull` that changes the worker, run `systemctl restart birds-admin`.

## 4. Put it on a subdomain (CloudPanel)

1. **DNS:** add an `A` record for `birds-admin.example.org` (or any name you like) that points at the server.
2. **Create the site:** in CloudPanel, go to **Sites**, then **Add Site**, then **Create a Reverse Proxy**.
   - Domain name: `birds-admin.example.org`
   - Reverse proxy URL: `http://127.0.0.1:3077`
   - Site user: CloudPanel makes a new user for this site. That's fine, because the proxy only forwards requests and the app still runs as the main site's user.
3. **HTTPS:** open the new site, go to **SSL/TLS**, then **Actions**, then **New Let's Encrypt Certificate**.
4. Open `https://birds-admin.example.org` and sign in.

CloudPanel's reverse-proxy vhost sends `X-Forwarded-Proto`, so the session cookie is marked `Secure`. If the vhost was edited and that header is gone, add `proxy_set_header X-Forwarded-Proto $scheme;` back.

## Security notes

- The app listens on localhost only. Requests from the internet can only reach it through the HTTPS proxy.
- You sign in with one password from `.env`, checked in constant time. After 8 failed attempts, that client is blocked for 15 minutes.
- The session cookie is signed (HMAC), `HttpOnly`, `SameSite=Strict`, and `Secure` behind HTTPS.
- Every request that changes something must send an `X-Birds-Admin: 1` header. A cross-site form or link can't send that header, so this blocks cross-site request forgery.
- The page has a strict Content-Security-Policy and no third-party scripts. It also cannot be framed.
- Images are served only from the asset folder, and drafts only from the data folder. Species and style names must be slugs, so paths can't escape those folders.

## What lives where

| Path | What |
| --- | --- |
| `data/prompts.json` | Styles, prompt templates and their versions, per-species notes, and which style the websites show |
| `data/drafts/` | Unpublished drafts (images and the raw model output) |
| `data/sources/` | The raw model image behind every published version, so a bird can be reprocessed without paying to generate it again |
| `data/settings.json` | The image model and quality chosen on the Settings page. If this file is missing, the `.env` values are used. |
| `data/sightings.json` | First and last time each species was heard. This feeds the "all birds" API. |
| `<webroot>/bird-assets/<style>/v1/<species>/asset-v<n>/` | Published images. Each version gets its own folder and is never overwritten. |
| `<webroot>/bird-assets/api/v1/` | The public JSON API (see [API.md](API.md)) |

`data/` is git-ignored and is not inside the webroot. Back it up if you care about your prompt history.

## How styles work

- A **style** is a prompt template plus its own set of images. Images live under `bird-assets/<style>/…`, so changing a style never touches another style's birds.
- **Saving a template** adds a new version and makes it active. The old version stays in the history. Birds that are already published don't change; only new drafts and new species use the new prompt.
- The template is the editable part of the prompt. When a draft is generated, the worker adds the bird's notes and then the magenta-background instructions to the end. The background part is fixed, because the cut-out step keys out that exact colour.
- **Use on the websites** switches both sites to that style straight away. Birds that don't have an image in the new style show the built-in silhouette until you generate and publish one. The hourly sync also generates new species in that style, within the daily limit.
- `BIRD_STYLE_KEY` in `.env` only chooses the starting style the first time the admin site runs. After that, the admin site decides.
