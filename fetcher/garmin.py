"""Garmin Connect calendar: planned workouts and finished activities, paired per day.

Uses the unofficial Garmin Connect API (`garminconnect`), with its OWN
token store: Garmin rotates the refresh token, so two machines sharing one store would log
each other out. Create the store once with `python -m fetcher.garmin_login`."""

from datetime import date, timedelta
from pathlib import Path

DEFAULT_TOKENSTORE = "~/.garminconnect-hjemskjerm"
# Garmin activityTypeId: 1 running, 18 treadmill. Anything else (walks, strength) is never
# taken as the run that fulfilled a planned workout.
RUN_TYPES = {1, 18}


def tokenstore(config: dict) -> str:
    return str(Path(config.get("tokenstore", DEFAULT_TOKENSTORE)).expanduser())


def _months(start: date, end: date):
    y, m = start.year, start.month
    while (y, m) <= (end.year, end.month):
        yield y, m
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def pair(items: list[dict], start: date, end: date) -> list[dict]:
    """Turn raw calendarItems into one entry per workout/activity, oldest first.

    A planned workout and the run done on the same day become one entry with status "done".
    The activity whose title ends with the workout's name wins (Garmin names a run after the
    workout, prefixed with the place: "Oslo - Rolig 45 min"); otherwise the day's first run.
    Runs with no plan behind them come out as "extra"; a plan with no run is "planned"."""
    by_day: dict[str, dict] = {}
    seen = set()
    for it in items:
        key = (it.get("itemType"), it.get("id"))
        if it.get("id") is not None and key in seen:  # a month's grid also holds the edges of its neighbours
            continue
        seen.add(key)
        d = it.get("date")
        if not d or not (start.isoformat() <= d <= end.isoformat()):
            continue
        slot = by_day.setdefault(d, {"workouts": [], "activities": []})
        if it.get("itemType") == "workout":
            slot["workouts"].append(it)
        elif it.get("itemType") == "activity":
            slot["activities"].append(it)

    out = []
    for d in sorted(by_day):
        workouts, acts = by_day[d]["workouts"], list(by_day[d]["activities"])
        acts.sort(key=lambda a: a.get("startTimestampLocal") or "")
        for w in workouts:
            name = (w.get("title") or "").strip()
            match = next((a for a in acts if (a.get("title") or "").strip().endswith(name) and name), None)
            if match is None:
                match = next((a for a in acts if a.get("activityTypeId") in RUN_TYPES), None)
            if match is not None:
                acts.remove(match)
                out.append(_entry(d, "done", name, match))
            else:
                out.append({"date": d, "status": "planned", "title": name})
        for a in acts:
            out.append(_entry(d, "extra", None, a))
    return out


def _entry(d: str, status: str, planned: str | None, act: dict) -> dict:
    km = (act.get("distance") or 0) / 100000  # Garmin gives centimetres
    secs = (act.get("duration") or 0) / 1000  # and milliseconds
    return {
        "date": d, "status": status,
        "title": planned or (act.get("title") or "").strip() or "Aktivitet",
        "done_title": (act.get("title") or "").strip(),
        "start": (act.get("startTimestampLocal") or "")[:16] or None,
        "km": round(km, 2) if km >= 0.05 else None,
        "minutes": round(secs / 60) if secs else None,
        "run": act.get("activityTypeId") in RUN_TYPES,
    }


def year_totals(distance: list, duration: list, year: int) -> dict:
    """Year-to-date totals from Garmin's fitness stats (one response per metric, grouped by
    parent activity type). "running" includes treadmill and trail; hours count every type."""
    def stats(resp, metric):
        return {k: v.get(metric) or {} for k, v in ((resp or [{}])[0].get("stats") or {}).items()}
    run = stats(distance, "distance").get("running", {})
    ms = sum(v.get("sum") or 0 for v in stats(duration, "duration").values())
    return {"year": year, "run_km": round((run.get("sum") or 0) / 100000),  # centimetres
            "runs": run.get("count") or 0, "hours": round(ms / 3600000)}


def fetch(config: dict, today: date) -> dict:
    from garminconnect import Garmin  # only the Pi/dev machine with a token store needs it

    store = tokenstore(config)
    if not Path(store).exists():
        raise RuntimeError(f"ingen Garmin-innlogging i {store}; kjør python -m fetcher.garmin_login")
    client = Garmin()
    client.login(tokenstore=store)
    monday = today - timedelta(days=today.weekday())
    start = monday - timedelta(weeks=int(config.get("weeks_back", 2)))
    end = monday + timedelta(weeks=int(config.get("weeks_ahead", 5)), days=6)
    items = []
    for y, m in _months(start, end):
        items.extend(client.get_scheduled_workouts(y, m).get("calendarItems", []))
    jan1 = date(today.year, 1, 1).isoformat()
    year = year_totals(client.get_progress_summary_between_dates(jan1, today.isoformat(), "distance"),
                       client.get_progress_summary_between_dates(jan1, today.isoformat(), "duration"), today.year)
    client.client.dump(store)  # keep the rotated refresh token, or the next run must log in again
    return {"person": config.get("person"), "from": start.isoformat(), "to": end.isoformat(),
            "items": pair(items, start, end), "year": year}
