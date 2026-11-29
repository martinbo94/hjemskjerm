"""Read iCal feeds (FamilyWall, Google's secret iCal address, ...) into plain event dicts."""

from datetime import date, datetime, time, timedelta

import icalendar
import recurring_ical_events

from .http import get_text


def load_ics(source: dict) -> str:
    if source.get("path"):
        with open(source["path"], encoding="utf-8") as f:
            return f.read()
    return get_text(source["url"])


def events_between(ics_text: str, start: date, end: date, tz) -> list[dict]:
    cal = icalendar.Calendar.from_ical(ics_text)
    out = []
    for ev in recurring_ical_events.of(cal).between(start, end):
        dtstart = ev.get("DTSTART").dt
        dtend_prop = ev.get("DTEND")
        title = str(ev.get("SUMMARY", "")).strip() or "(uten tittel)"
        location = str(ev.get("LOCATION", "")).strip() or None
        attendees = _attendee_names(ev)

        if isinstance(dtstart, datetime):
            s = _local(dtstart, tz)
            if dtend_prop is not None:
                e = _local(dtend_prop.dt, tz)
            elif ev.get("DURATION") is not None:
                e = s + ev.get("DURATION").dt
            else:
                e = s
            out.append({
                "title": title, "location": location, "all_day": False,
                "start": s.isoformat(), "end": e.isoformat(), "attendees": attendees,
            })
        else:
            # All-day: DTEND is exclusive, and missing means one day.
            e = dtend_prop.dt if dtend_prop is not None else dtstart + timedelta(days=1)
            if isinstance(e, datetime):
                e = e.date()
            out.append({
                "title": title, "location": location, "all_day": True,
                "start": dtstart.isoformat(), "end": e.isoformat(), "attendees": attendees,
            })
    out.sort(key=lambda x: (x["start"][:10], not x["all_day"], x["start"]))
    return out


def _attendee_names(ev) -> list[str]:
    raw = ev.get("ATTENDEE")
    if raw is None:
        return []
    names = []
    for a in raw if isinstance(raw, list) else [raw]:
        cn = a.params.get("CN") if hasattr(a, "params") else None
        name = str(cn or a).replace("mailto:", "").strip().strip('"').strip()
        if name and name not in names:
            names.append(name)
    return names


def assign_people(event: dict, people: list[dict]) -> list[str]:
    """Which configured people an event belongs to, matched on attendee name.

    FamilyWall writes one ATTENDEE for a personal event and none for a whole-family one,
    so an empty result means "felles". Everyone listed also counts as felles."""
    who = []
    for p in people:
        needle = p["match"].lower()
        if any(needle in a.lower() for a in event.get("attendees", [])):
            who.append(p["id"])
    return [] if len(who) == len(people) else who


def _local(value, tz) -> datetime:
    if isinstance(value, date) and not isinstance(value, datetime):
        value = datetime.combine(value, time.min)
    if value.tzinfo is None:
        return value.replace(tzinfo=tz)
    return value.astimezone(tz)


def fetch(config: dict, tz, today: date) -> dict:
    # From two weeks before this Monday, so the screen can page back through earlier weeks.
    start = today - timedelta(days=today.weekday() + 7 * int(config.get("weeks_back", 2)))
    end = today + timedelta(days=int(config.get("days_ahead", 42)))
    people = config.get("people", [])
    calendars, events, errors = [], [], {}
    for src in config.get("calendars", []):
        calendars.append({
            "id": src["id"], "name": src["name"], "color": src.get("color", "#3D74C9"),
            "role": src.get("role", "calendar"),
        })
        try:
            for ev in events_between(load_ics(src), start, end, tz):
                ev["cal"] = src["id"]
                if src.get("person"):  # a personal feed, e.g. one Google calendar
                    ev["who"] = [src["person"]]
                else:
                    ev["who"] = assign_people(ev, people) if src.get("split_by_attendee") else []
                del ev["attendees"]  # names stay on the Pi; the screen only needs ids
                if src.get("busy_only"):  # e.g. a work calendar: when, not what
                    ev["title"], ev["location"] = src.get("busy_title", "Opptatt"), None
                events.append(ev)
        except Exception as exc:  # one broken feed must not hide the others
            errors[src["id"]] = f"{type(exc).__name__}: {exc}"
    return {
        "calendars": calendars,
        "people": [{"id": p["id"], "name": p["name"], "color": p["color"]} for p in people],
        "events": events, "errors": errors,
    }
