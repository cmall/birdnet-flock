# Public bird API

This is read-only JSON about the birds the BirdNET-Pi at example.org has heard, with an illustration of each. It's made for things like a digital picture frame.

There's no key and no server process behind it. The worker writes static files next to the images:

- at the end of every sync, which runs hourly;
- whenever something changes on the admin site, such as a published draft, a rollback, a size change or a new website style.

Base URL: `https://example.org/bird-assets/api/v1/`

| File | What's in it |
| --- | --- |
| `index.json` | The endpoint list and the current website style |
| `recent.json` | Birds heard in the last window (24 hours by default), most active first |
| `birds.json` | Every species the worker knows about, most recently heard first |
| `birds/<speciesKey>.json` | One species, with an image for every style it has been drawn in |

## Shapes

`recent.json`

```json
{
  "apiVersion": 1,
  "generatedAt": "2026-10-28T15:30:31Z",
  "detectionsUpdatedAt": "2026-10-28T15:17:02Z",
  "windowHours": 24,
  "style": "flat-geometric",
  "count": 11,
  "birds": [
    {
      "speciesKey": "barred-owl",
      "commonName": "Barred Owl",
      "scientificName": "Strix varia",
      "detectionCount": 3,
      "firstDetectedAt": "…",
      "lastDetectedAt": "…",
      "highestConfidence": 0.91,
      "image": { "…see below…": "" },
      "detailUrl": "https://example.org/bird-assets/api/v1/birds/barred-owl.json"
    }
  ]
}
```

`birds.json` has the same fields per bird, except `detectionCount` and `highestConfidence`. It adds:

- `firstSeenAt` and `lastSeenAt`, taken from the worker's log of syncs;
- `styles`, an image for every style the bird has been drawn in.

**`image`** (null when the bird has no illustration yet in the website style):

```json
{
  "style": "flat-geometric",
  "version": 5,
  "url": "https://example.org/bird-assets/flat-geometric/v1/barred-owl/asset-v5/bird.webp",
  "leftUrl": "https://example.org/bird-assets/flat-geometric/v1/barred-owl/asset-v5/bird-left.webp",
  "thumbnailUrl": "https://example.org/bird-assets/flat-geometric/v1/barred-owl/asset-v5/thumbnail.webp",
  "width": 512,
  "height": 512,
  "facing": "right",
  "baseline": 0.9,
  "relativeScale": 1.32,
  "updatedAt": "…"
}
```

- **Images:** transparent WebP, 512×512, with the bird centred. `url` faces right and `leftUrl` is the mirrored copy. Image URLs never change: a new version of a bird gets a new URL.
- **`baseline`:** where the feet sit, as a fraction of the image height measured from the top. To stand birds on a shared ground line, place each image so that `top + baseline × height` falls on that line.
- **`sameDrawingAs`:** present only when this file is a touched-up copy of an earlier one (for example with painted ground taken out from under the feet): the earlier URLs of the same drawing. Anything you made to fit one of them still fits this one.
- **`relativeScale`:** size compared with an average songbird. `1` is typical, a wren is about `0.6` and an owl about `1.3`. Multiply your base size by it so an eagle isn't the size of a chickadee.

## Using it from a picture frame

Poll `recent.json` every 10 to 15 minutes; it only changes hourly. Cache the images, which never change at a given URL. Fall back to `birds.json` when nothing has been heard recently, for example at night.

```js
const API = 'https://example.org/bird-assets/api/v1';
const recent = await (await fetch(`${API}/recent.json`)).json();
let birds = recent.birds.filter((b) => b.image);
if (!birds.length) {
  birds = (await (await fetch(`${API}/birds.json`)).json()).birds.filter((b) => b.image);
}
const pick = birds[Math.floor(Math.random() * birds.length)];
show(pick.image.url, pick.commonName, pick.lastDetectedAt ?? pick.lastSeenAt);
```

The `apiVersion` stays at 1 while changes are additive. Fields may be added, but none will be renamed or removed without a `v2/`.

## Server setting (CORS)

Browser-based clients need `Access-Control-Allow-Origin: *` on `/bird-assets/`. Make sure it covers the whole folder, not just `recent.json`. In the example.org vhost in CloudPanel:

```nginx
location ^~ /bird-assets/ {
  add_header Access-Control-Allow-Origin "*" always;
  location ~ \.json$ {
    add_header Access-Control-Allow-Origin "*" always;
    add_header Cache-Control "public, max-age=300";
  }
}
```

A frame that fetches with a non-browser HTTP client, such as an ESP32 or a Python script, doesn't need this.
