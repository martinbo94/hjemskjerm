"""Forecast from MET Norway (the data behind yr.no). Terms: identify yourself in User-Agent,
don't poll more than needed. https://api.met.no/doc/TermsOfService"""

import json
from collections import defaultdict
from datetime import datetime

from .http import get_text

URL = "https://api.met.no/weatherapi/locationforecast/2.0/compact?lat={lat:.4f}&lon={lon:.4f}"


def fetch(location: dict, tz) -> dict:
    raw = json.loads(get_text(URL.format(lat=location["lat"], lon=location["lon"])))
    return summarise(raw, tz, location.get("name"))


def summarise(raw: dict, tz, name: str | None = None) -> dict:
    series = raw["properties"]["timeseries"]
    hours, by_day = [], defaultdict(list)
    for item in series:
        t = datetime.fromisoformat(item["time"].replace("Z", "+00:00")).astimezone(tz)
        d = item["data"]
        temp = d["instant"]["details"].get("air_temperature")
        wind = d["instant"]["details"].get("wind_speed")
        n1 = d.get("next_1_hours")
        n6 = d.get("next_6_hours")
        by_day[t.date().isoformat()].append((t, temp, n6, item["time"][11:13]))
        if n1 and len(hours) < 36:
            hours.append({
                "time": t.isoformat(), "temp": temp, "wind": wind,
                "symbol": n1["summary"]["symbol_code"],
                "precip": n1["details"].get("precipitation_amount", 0.0),
            })

    days = []
    for day, rows in sorted(by_day.items()):
        temps = [r[1] for r in rows if r[1] is not None]
        # MET's long range comes in 6-hour steps at 00/06/12/18 UTC; using those blocks
        # (and only those) sums precipitation without overlap. 06 UTC = morning to midday.
        sixes = [(r[3], r[2]) for r in rows if r[2] and r[3] in ("00", "06", "12", "18")]
        if not temps or not sixes:
            continue
        midday = next((n6 for h, n6 in sixes if h == "06"), sixes[-1][1])
        days.append({
            "date": day, "min": min(temps), "max": max(temps),
            "symbol": midday["summary"]["symbol_code"],
            "precip": round(sum(n6["details"].get("precipitation_amount", 0.0) for _, n6 in sixes), 1),
        })

    return {"place": name, "updated": raw["properties"]["meta"]["updated_at"], "hours": hours, "days": days[:9]}
