"""Fetch every source and write one JSON file for the screen.

Run often (the Pi timer runs it every 5 minutes); each source has its own minimum
interval, and a source that fails keeps its last good data plus an error note.

    python -m fetcher --config config.local.json [--force]
"""

import argparse
import json
import os
import sys
import time
from datetime import datetime
from zoneinfo import ZoneInfo

from . import calendars, days, garmin, photos, sats, sky, weather

TZ = ZoneInfo("Europe/Oslo")
INTERVALS = {"calendars": 10 * 60, "weather": 30 * 60, "sats": 60 * 60, "garmin": 30 * 60, "sun": 6 * 3600, "air": 60 * 60, "days": 12 * 3600, "photos": 60 * 60}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default="config.local.json")
    ap.add_argument("--out", default="web/data/dashboard.json")
    ap.add_argument("--force", action="store_true", help="ignore the per-source intervals")
    args = ap.parse_args(argv)

    with open(args.config, encoding="utf-8") as f:
        config = json.load(f)

    previous = {}
    if os.path.exists(args.out):
        try:
            with open(args.out, encoding="utf-8") as f:
                previous = json.load(f)
        except ValueError:
            previous = {}

    now = time.time()
    today = datetime.now(TZ).date()
    fetched = dict(previous.get("fetched", {}))
    errors = dict(previous.get("errors", {}))
    data = {k: previous.get(k) for k in ("calendars", "weather", "sats", "garmin", "sun", "air", "days", "photos")}

    jobs = {
        "calendars": lambda: calendars.fetch(config, TZ, today),
        "weather": lambda: weather.fetch(config["location"], TZ),
        "sun": lambda: sky.fetch_sun(config["location"], TZ, today),
        "air": lambda: sky.fetch_air(config["location"], TZ),
        "days": lambda: days.fetch(config, today),
    }
    if config.get("sats"):
        jobs["sats"] = lambda: sats.fetch(config["sats"])
    if config.get("photos"):
        jobs["photos"] = lambda: photos.fetch(config["photos"], os.path.join(os.path.dirname(args.out) or ".", "photos"))
    if config.get("garmin"):
        jobs["garmin"] = lambda: garmin.fetch(config["garmin"], today)
    else:
        data["garmin"] = None  # switched off: don't keep showing old workouts

    for name, job in jobs.items():
        if not args.force and now - fetched.get(name, 0) < INTERVALS[name]:
            continue
        try:
            data[name] = job()
            fetched[name] = now
            errors.pop(name, None)
            print(f"{name}: ok", file=sys.stderr)
        except Exception as exc:
            errors[name] = f"{type(exc).__name__}: {exc}"
            print(f"{name}: FEIL {errors[name]}", file=sys.stderr)

    # The calendar job collects per-feed errors itself; surface them at the top level.
    feed_errors = (data.get("calendars") or {}).get("errors") or {}
    for key in [k for k in errors if k.startswith("calendar:")]:
        errors.pop(key)
    for cal_id, msg in feed_errors.items():
        errors[f"calendar:{cal_id}"] = msg

    out = {
        "generated_at": datetime.now(TZ).isoformat(timespec="seconds"),
        "fetched": fetched,
        "errors": errors,
        "location": config["location"].get("name"),
        # Departures are live, so the page asks Entur itself; the Pi only passes on which stop.
        "transit": config.get("transit"),
        # Timing only; the album link stays on the Pi.
        "photos_config": {k: v for k, v in (config.get("photos") or {}).items() if k != "album_url"} or None,
        **data,
    }
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    tmp = args.out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, args.out)  # the screen never reads a half-written file
    return 0


if __name__ == "__main__":
    sys.exit(main())
