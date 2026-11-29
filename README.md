# Hjemskjerm

A wall dashboard for the living room ("hjemskjerm" is Norwegian for "home screen"): clock,
weather, family calendar, the week ahead, gym classes, training and live bus departures. One
web page in full screen on an old tablet, served from a Raspberry Pi on the home network. The
screen's text is in Norwegian.

![The dashboard with demo data](docs/screenshot.png)

*Demo data: the people, appointments and gym are made up.*

```
FamilyWall / Google (iCal) ─┐
yr + sun + air (MET Norway)─┤
sats.no timetable          ─┼─> fetcher (Python, timer every 5 min) ─> web/data/dashboard.json
Garmin Connect             ─┘                                                   │
                   tablet  <── nginx (hjemskjerm.local) ── web/ ───────────────┘
                     └──── bus departures, live from Entur
```

- **`fetcher/`** fetches everything and writes one JSON file. Each source has its own minimum
  interval (calendars 10 min, weather 30 min, SATS 60 min, Garmin 30 min). If a source fails,
  the last good data stays and the screen says it could not be updated.
- **`web/`** is the screen: plain HTML/CSS/JS with no build step. Sub-pages (gym classes, the
  week, the weather) slide in over the home page without reloading, and it returns home after
  90 seconds without a touch. The week strip always shows Monday–Sunday; the arrows page 2 weeks
  back and 5 forward. Night mode 22–06. Built for Safari 15 (iPad Air 2) and newer.

## Run locally

```
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp config.example.json config.local.json   # fill in the links
./dev.sh --force                           # fetches data and serves http://localhost:8765
```

URL parameters for testing: `?night=1` / `?night=0` force night/day, `?now=2026-10-17T15:20:00`
pretends it is another time, `?saver=0.1` starts the photo screensaver after 6 seconds.

Tests: `.venv/bin/pip install pytest && .venv/bin/python -m pytest tests`. They run offline on
made-up data, also in CI.

## Configuration (`config.local.json`, never in git)

Start from `config.example.json`. The calendar and album links are secret: anyone who has
them can read the calendar, so `config.local.json`, `web/data/` and `*.ics` are gitignored.

- `calendars`: one entry per calendar, with `url` (or `path` to a local file).
  - FamilyWall: your family → *Calendar sharing link* (`api.familywall.com/ical/...`). Works on
    the free plan.
  - Google: Settings → the calendar → *Secret address in iCal format*.
  - `"role": "training"` gives the calendar its own training box on the home page. Workouts show
    there and in the week view, not in "today" or the week strip.
  - `"role": "work"`: a work calendar, hidden until someone taps «Vis jobb», and hidden again
    after 90 seconds without a touch. `"busy_only": true` makes the fetcher replace title and
    location with `busy_title` (default «Opptatt») before anything is stored, so meeting details
    never reach the Pi or the screen.
  - Garmin: connect.garmin.com → Calendar → ⋮ → *Publish calendar*. That link only has planned
    workouts from tomorrow and 30 days ahead, not what is done; it is a fallback until `garmin`
    is set up.
- `garmin` (optional): planned workouts and completed activities from Garmin Connect, so the
  training box shows ✓, km and time. Replaces the training calendar above when it works.
  - Needs a login once per machine (e-mail, password and MFA code):
    `.venv/bin/python -m fetcher.garmin_login`. Tokens are stored in `tokenstore`
    (`~/.garminconnect-hjemskjerm`), never in the repo.
  - Give it its own token store. Garmin rotates the refresh token on every renewal, so two
    machines sharing tokens log each other out.
- `people`: who gets their own colour. `match` is compared with the attendee name in the calendar.
  - `"split_by_attendee": true` on a shared calendar: an event with one attendee gets that
    person's colour; no attendee (or everyone) is «Felles» and gets the calendar's colour.
  - `"person": "anna"` on a calendar makes all its events Anna's (e.g. a personal Google calendar).
- `sats` (optional): group classes for one SATS club. `club_id` is the `clubIds` value in the
  address when you pick a club on [sats.no/booke](https://www.sats.no/booke).
- `location`: position for the forecast, sunrise/sunset and air quality (MET Norway).
- `transit` (optional): bus departures, fetched straight from [Entur](https://developer.entur.org/)
  by the page every minute (every 5 minutes at night), since they are live. `stop_place` is the
  stop (`NSR:StopPlace:…`, find it on [stoppested.entur.org](https://stoppested.entur.org/));
  tap the card for every platform and line, with `quay_names` as headings. The home page shows
  only `quays` (platform IDs, `NSR:Quay:…`) minus `exclude_lines`; `highlight` marks lines.
  `client_name` is sent as `ET-Client-Name`, which Entur asks every client to set
  (`yourname-hjemskjerm`).
- `photos` (optional): a screensaver with pictures from an iCloud **shared album** with
  *Public Website* on (`album_url` = `icloud.com/sharedalbum/#…`). The Pi fetches new pictures
  every hour into `web/data/photos/`, so the tablet loads them from the home network and the link
  never reaches the page. Starts after `after_minutes` (5) without a touch, a new picture every
  `seconds` (30), never at night. «🖼️ Bildemodus» at the bottom starts it at once (also at
  night). A tap wakes the screen.
- Public holidays and named days come from Google's public holiday calendar for Norway (no
  setup). Fun days (Valentine's Day, World Coffee Day …) are listed in `FUN_DAYS` in
  `fetcher/days.py`; add your own there. Fridays with nothing else are Taco Friday.

## On a Raspberry Pi

```
echo 'PI="pi@raspberrypi.local"' > deploy.local.env
./deploy.sh
```

Syncs the repo to `/home/<user>/hjemskjerm` (or `REMOTE_DIR`), creates the venv, installs
`hjemskjerm-fetch.timer`, announces the name `hjemskjerm.local` on the network
(`hjemskjerm-mdns.service`, avahi) and adds its own nginx site, so it can share the Pi with
other services without touching their config. `config.local.json` is not copied; put it on the
Pi yourself. For steps of your own (another nginx site, extra certificates), add
`deploy.local.sh`: it is sourced with `$PI` and `$REMOTE_DIR` set, before nginx is reloaded.
Files it needs can go in `pi/local/`, which is synced but not in git.

Tablet address: **`http://hjemskjerm.local/`**. Plain http: a `.local` name can't get a trusted
certificate, and HTTPS adds nothing on a home network with iPadOS 15. Set Auto-Lock to «Never»
so the screen stays on.

## Sources

- **FamilyWall** and **Google Calendar**: iCal links.
- **MET Norway** (yr): forecast, sunrise and air quality through the public APIs.
- **Entur**: live departures through the open journey planner API.
- **SATS**: there is no public API. The timetable page on sats.no embeds its data as JSON, and
  the fetcher reads that. This is unofficial, for private use only, and polls slowly (once an
  hour). If SATS rebuilds the page it stops working, and the tests show it.
- **Garmin**: the unofficial API through the
  [`garminconnect`](https://github.com/cyberjunky/python-garminconnect) library, with your own
  login. Also for private use.

## License

[MIT](LICENSE)
