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

## Optional: a gentler human filter

BirdNET-Pi throws away a bird when any human sound is among its top ten guesses for
that moment or the ones beside it, even a very unlikely guess. An engine or a hum
can be enough. `install-human-filter.sh` changes the rule to a score: a moment is
dropped when it, or one beside it, scores 0.30 or more for a human sound.

The trade-off is privacy: a faint or distant voice can end up in the background of
a saved clip. It applies only while Privacy Threshold is 0 in BirdNET-Pi's settings.

With a copy of this folder on the Pi, run `./install-human-filter.sh`, or add
`--remove` to go back.

It lives outside the BirdNET-Pi folder, so updates leave it in place. If an update
changes BirdNET-Pi so much that it no longer fits, analysis carries on with the
built-in filter. **After updating BirdNET-Pi, check it:**

```bash
sudo systemctl restart birdnet_analysis; sleep 15
sudo journalctl -u birdnet_analysis --since "-1min" -o cat | grep "human filter"
```

`by score, 0.3 or more` means it is working. `not applied`, or nothing, means it
needs attention.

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
