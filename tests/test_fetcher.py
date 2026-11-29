"""Offline tests with made-up data. Never put a real calendar export in this repo."""

import json
from datetime import date
from zoneinfo import ZoneInfo

from fetcher import calendars, sats, weather

TZ = ZoneInfo("Europe/Oslo")

ICS = """BEGIN:VCALENDAR
VERSION:2.0
PRODID:test
BEGIN:VEVENT
UID:1
ORGANIZER;CN="Ola Nordmann":mailto:noreply@example.com
ATTENDEE;ROLE=REQ-PARTICIPANT;CN="Ola Nordmann":mailto:noreply@example.com
DTSTART;TZID=Europe/Berlin:20261013T123000
DTEND;TZID=Europe/Berlin:20261013T133000
SUMMARY:Lunsj
END:VEVENT
BEGIN:VEVENT
UID:2
DTSTART:20261014T160000Z
DTEND:20261014T170000Z
RRULE:FREQ=WEEKLY;COUNT=3
SUMMARY:Svømming
END:VEVENT
BEGIN:VEVENT
UID:3
DTSTART;VALUE=DATE:20261016
DTEND;VALUE=DATE:20261018
SUMMARY:Hyttetur
END:VEVENT
BEGIN:VEVENT
UID:4
DTSTART;VALUE=DATE:20250101
SUMMARY:Gammelt
END:VEVENT
END:VCALENDAR
"""


def test_calendar_expands_recurring_and_keeps_all_day():
    evs = calendars.events_between(ICS, date(2026, 10, 12), date(2026, 11, 1), TZ)
    titles = [e["title"] for e in evs]
    assert titles.count("Svømming") == 3
    assert "Gammelt" not in titles
    lunsj = next(e for e in evs if e["title"] == "Lunsj")
    assert lunsj["start"] == "2026-10-13T12:30:00+02:00"
    swim = next(e for e in evs if e["title"] == "Svømming")
    assert swim["start"] == "2026-10-14T18:00:00+02:00"  # UTC converted to Oslo
    hytte = next(e for e in evs if e["title"] == "Hyttetur")
    assert hytte == {"title": "Hyttetur", "location": None, "all_day": True, "start": "2026-10-16", "end": "2026-10-18",
                     "attendees": []}


def test_calendar_feed_error_does_not_hide_other_feeds(tmp_path):
    good = tmp_path / "good.ics"
    good.write_text(ICS, encoding="utf-8")
    cfg = {"calendars": [
        {"id": "a", "name": "A", "path": str(good)},
        {"id": "b", "name": "B", "path": str(tmp_path / "missing.ics")},
    ]}
    out = calendars.fetch(cfg, TZ, date(2026, 10, 12))
    assert {e["cal"] for e in out["events"]} == {"a"}
    assert "b" in out["errors"]


def test_busy_only_hides_titles_and_places(tmp_path):
    f = tmp_path / "jobb.ics"
    f.write_text(ICS.replace("SUMMARY:Lunsj", "SUMMARY:Lunsj\nLOCATION:Kantina"), encoding="utf-8")
    out = calendars.fetch({"calendars": [{"id": "jobb", "name": "Jobb", "role": "work", "path": str(f), "busy_only": True,
                                          "busy_title": "Jobb"}]}, TZ, date(2026, 10, 12))
    assert {e["title"] for e in out["events"]} == {"Jobb"}
    assert all(e["location"] is None for e in out["events"])
    assert out["calendars"][0]["role"] == "work"


def _sats_page(props):
    return '<html><script data-props="true" type="application/json">' + json.dumps(props) + "</script></html>"


def test_sats_parse_maps_categories():
    props = {
        "filters": {"filters": {"filters": [{"formContentOptions": {"content": {"content": [{"categories": [
            {"queryName": "groupExerciseTypeIds", "id": "Running", "options": [{"label": "Indoor Running"}]},
            {"queryName": "groupExerciseTypeIds", "id": "Cardio", "options": [{"label": "Indoor Running​"}]},
        ]}]}}}]}},
        "schedule": {"events": [{"date": "2026-10-12", "events": [{
            "id": "100p1", "hasWaitingList": True, "groupExerciseLink": {"href": "/alle-gruppetimer/indoor-running"},
            "metadata": {"name": "Indoor Running ", "startsAt": "2026-10-12T17:15:00+02:00", "duration": 30,
                         "instructor": "m/ Ola Nordmann", "clubName": "Majorstuen"},
        }]}]},
    }
    out = sats.parse(_sats_page(props), "Majorstuen")
    c = out["classes"][0]
    assert c["name"] == "Indoor Running"
    assert c["instructor"] == "Ola Nordmann"
    assert c["waitlist"] is True
    assert c["categories"] == ["Running", "Cardio"]


def test_sats_parse_fails_loudly_when_page_changes():
    try:
        sats.parse("<html>ny side</html>")
    except ValueError:
        return
    raise AssertionError("expected ValueError")


def test_weather_daily_uses_utc_six_hour_blocks():
    def step(t, temp, symbol, mm, one_hour=True):
        d = {"instant": {"details": {"air_temperature": temp, "wind_speed": 3}},
             "next_6_hours": {"summary": {"symbol_code": symbol}, "details": {"precipitation_amount": mm}}}
        if one_hour:
            d["next_1_hours"] = {"summary": {"symbol_code": symbol}, "details": {"precipitation_amount": mm / 6}}
        return {"time": t, "data": d}
    raw = {"properties": {"meta": {"updated_at": "2026-10-20T00:00:00Z"}, "timeseries": [
        step("2026-10-20T00:00:00Z", 4, "cloudy", 0, False),
        step("2026-10-20T06:00:00Z", 6, "rain", 3.0, False),
        step("2026-10-20T12:00:00Z", 9, "rain", 1.5, False),
        step("2026-10-20T18:00:00Z", 5, "clearsky_night", 0, False),
    ]}}
    out = weather.summarise(raw, TZ, "Test")
    day = out["days"][0]
    assert day["date"] == "2026-10-20"
    assert (day["min"], day["max"]) == (4, 9)
    assert day["symbol"] == "rain"         # the 06 UTC block, not a night symbol
    assert day["precip"] == 4.5


PEOPLE = [{"id": "ola", "name": "Ola", "match": "Ola Nordmann", "color": "#111"},
          {"id": "kari", "name": "Kari", "match": "Kari", "color": "#222"}]


def test_people_from_attendees():
    evs = calendars.events_between(ICS, date(2026, 10, 12), date(2026, 11, 1), TZ)
    lunsj = next(e for e in evs if e["title"] == "Lunsj")
    assert lunsj["attendees"] == ["Ola Nordmann"]
    assert calendars.assign_people(lunsj, PEOPLE) == ["ola"]
    # No attendee, or everyone, means the whole family.
    assert calendars.assign_people({"attendees": []}, PEOPLE) == []
    assert calendars.assign_people({"attendees": ["Ola Nordmann", "Kari N."]}, PEOPLE) == []


def test_fetch_drops_attendee_names(tmp_path):
    f = tmp_path / "c.ics"
    f.write_text(ICS, encoding="utf-8")
    out = calendars.fetch({"people": PEOPLE, "calendars": [{"id": "f", "name": "Felles", "path": str(f), "split_by_attendee": True}]},
                          TZ, date(2026, 10, 12))
    lunsj = next(e for e in out["events"] if e["title"] == "Lunsj")
    assert lunsj["who"] == ["ola"] and "attendees" not in lunsj
    assert [p["id"] for p in out["people"]] == ["ola", "kari"] and "match" not in out["people"][0]


def _w(d, title, id_):
    return {"itemType": "workout", "id": id_, "date": d, "title": title}


def _a(d, title, id_, km, minutes, type_id=1, start="10:00"):
    return {"itemType": "activity", "id": id_, "date": d, "title": title, "distance": km * 100000,
            "duration": minutes * 60000, "activityTypeId": type_id, "startTimestampLocal": f"{d}T{start}:00.0"}


def test_garmin_pairs_plan_with_run_and_keeps_extras():
    items = [
        _w("2026-10-06", "Tue støtte 6×6 min", 1), _a("2026-10-06", "Oslo - Tue støtte 6×6 min", 11, 10.1, 65),
        _w("2026-10-11", "Langtur 18 km", 2), _a("2026-10-11", "Langtur 1t20 + 10×45/15", 12, 12.18, 81),  # renamed run
        _a("2026-10-07", "Oslo Fotturer", 13, 2.77, 51, type_id=3),
        _w("2026-10-07", "Rolig 45 min", 3),  # the walk must not count as the run
        _w("2026-10-13", "Tue KORT", 4),
        {"itemType": "nap", "id": None, "date": "2026-10-06", "duration": 900},
        _w("2026-10-06", "Tue støtte 6×6 min", 1),  # the next month's grid repeats edge days
        _w("2026-11-30", "Utenfor", 5),
    ]
    from fetcher import garmin
    out = garmin.pair(items, date(2026, 10, 5), date(2026, 10, 18))
    by = {(o["date"], o["title"]): o for o in out}
    assert len(out) == 5
    assert by[("2026-10-06", "Tue støtte 6×6 min")]["status"] == "done"
    assert by[("2026-10-06", "Tue støtte 6×6 min")]["km"] == 10.1
    assert by[("2026-10-11", "Langtur 18 km")]["status"] == "done"
    assert by[("2026-10-07", "Rolig 45 min")]["status"] == "planned"
    assert by[("2026-10-07", "Oslo Fotturer")]["status"] == "extra"
    assert by[("2026-10-07", "Oslo Fotturer")]["run"] is False
    assert by[("2026-10-13", "Tue KORT")] == {"date": "2026-10-13", "status": "planned", "title": "Tue KORT"}


def test_garmin_name_match_beats_order():
    from fetcher import garmin
    items = [_w("2026-10-06", "Rolig 30 min", 1), _w("2026-10-06", "Intervaller", 2),
             _a("2026-10-06", "Oslo - Intervaller", 11, 9, 50, start="07:00"),
             _a("2026-10-06", "Oslo - Rolig 30 min", 12, 5, 30, start="18:00")]
    out = garmin.pair(items, date(2026, 10, 5), date(2026, 10, 11))
    assert {o["title"]: o["km"] for o in out} == {"Rolig 30 min": 5, "Intervaller": 9}


def test_garmin_year_totals():
    from fetcher import garmin
    dist = [{"stats": {"running": {"distance": {"count": 172, "sum": 119505000.2}},
                       "fitness_equipment": {"distance": {"count": 36, "sum": 0.0}},
                       "other": {"distance": {"count": 0, "sum": 0.0}}}}]
    dur = [{"stats": {"running": {"duration": {"count": 172, "sum": 481913944.9}},
                      "fitness_equipment": {"duration": {"count": 36, "sum": 92822121.4}},
                      "other": {"duration": {"count": 0, "sum": None}}}}]
    assert garmin.year_totals(dist, dur, 2026) == {"year": 2026, "run_km": 1195, "runs": 172, "hours": 160}
    assert garmin.year_totals([], [], 2026) == {"year": 2026, "run_km": 0, "runs": 0, "hours": 0}


def test_air_quality_levels_and_worse_later():
    from datetime import datetime
    from fetcher import sky
    def row(h, aqi):
        return {"from": f"2026-10-16T{h:02d}:00:00Z", "variables": {"AQI": {"value": aqi}}}
    raw = {"data": {"time": [row(4, 1.4), row(5, 1.9), row(6, 2.3), row(7, 3.1), row(8, 2.2)]}}
    now = datetime(2026, 10, 16, 6, 10, tzinfo=TZ)  # 04:10 UTC
    out = sky.summarise_air(raw, TZ, now)
    assert out["level"] == "lav"
    assert out["later"] == {"level": "høy", "from": "2026-10-16T09:00:00+02:00"}
    assert [sky.level(v) for v in (1.0, 2.0, 3.5, 4.2)] == ["lav", "moderat", "høy", "svært høy"]


def test_days_red_merkedag_and_fun():
    from fetcher import days
    ics = """BEGIN:VCALENDAR
VERSION:2.0
PRODID:test
BEGIN:VEVENT
UID:a
DTSTART;VALUE=DATE:20261225
SUMMARY:Første juledag
DESCRIPTION:Offentlig høytidsdag
END:VEVENT
BEGIN:VEVENT
UID:b
DTSTART;VALUE=DATE:20261129
SUMMARY:Første søndag i advent
DESCRIPTION:Helligdag
END:VEVENT
END:VCALENDAR
"""
    h = days.holidays(ics, date(2026, 11, 1), date(2026, 12, 31))
    assert {(x["name"], x["kind"]) for x in h} == {("Første juledag", "red"), ("Første søndag i advent", "merkedag")}
    fun = {x["name"]: x["date"] for x in days.fun_days(date(2026, 1, 1), date(2026, 12, 31))}
    assert fun["Morsdag"] == "2026-02-08" and fun["Farsdag"] == "2026-11-08" and fun["Black Friday"] == "2026-11-27"
