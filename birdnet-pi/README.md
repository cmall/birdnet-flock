# BirdNET-Pi add-on

A BirdNET-Pi station has a web interface but no JSON API for its detections.
This add-on gives it one: two small read-only PHP endpoints that the
birdnet-flock collector reads. It is made for the
[Nachtzuster fork](https://github.com/Nachtzuster/BirdNET-Pi) of BirdNET-Pi.

## Install

On the Pi, in its terminal or over ssh:

```bash
curl -fsSL https://raw.githubusercontent.com/cmall/birdnet-flock/main/birdnet-pi/install.sh | bash
```

To require a shared secret, add options after `bash -s --`:

```bash
curl -fsSL https://raw.githubusercontent.com/cmall/birdnet-flock/main/birdnet-pi/install.sh | bash -s -- --token
```

Or, with a copy of this folder on the Pi, run `./install.sh` from it.

The installer:

- copies the endpoints to `~/birdnet-flock`, outside the BirdNET-Pi checkout, so a
  BirdNET-Pi update can't remove them;
- links them into the web root Caddy serves (read from `/etc/caddy/Caddyfile`);
- checks that the API answers.

It changes nothing in BirdNET-Pi itself. Run it again to update, and
`~/birdnet-flock/uninstall.sh` to remove it.

## The API

| Endpoint | Returns |
| --- | --- |
| `/detections-since.php?since=<rowid>&limit=<n>` | Every detection after a cursor, oldest first. `limit` is 1 to 5000. |
| `/recent-detections.php?hours=<n>` | Detections from the last 1 to 168 hours. |
| `/recent-detections.php?all=1` | One row per species ever recorded. |

```json
{
  "apiVersion": 1,
  "since": 1200, "limit": 1000, "count": 1, "hasMore": false, "maxRowid": 1201,
  "rows": [
    {"rowid": 1201, "Date": "2026-12-13", "Time": "07:42:10",
     "Com_Name": "Steller's Jay", "Sci_Name": "Cyanocitta stelleri",
     "Confidence": 0.91, "File_Name": "Stellers_Jay-91-2026-12-13-birdnet-07:42:10.mp3"}
  ]
}
```

`Date` and `Time` are the Pi's local time, with no zone. The database is opened
read-only and every value is a bound parameter.

## Who can read it

By default, anyone who can reach the Pi's web address. Two ways to restrict it:

- **A shared secret.** `./install.sh --token` generates one and prints the line to
  add to the collector's `.env`. Requests without the `X-Birds-Token` header get a
  401. `--no-token` turns it off.
- **Your own access control** in front of the Pi, for example Cloudflare Access
  with a service token (set `"access": true` on the station).

The token protects these two endpoints only. The rest of BirdNET-Pi's web
interface, including the live audio stream, is whatever BirdNET-Pi and your
network make it. If the Pi has a public address, put access control in front of
the whole thing.
