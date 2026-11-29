"""Sunrise/sunset and air quality from MET Norway, for the line under the weather.

Air quality: MET's AQI is continuous; Norway's four classes are AQI 1–2 low, 2–3 moderate,
3–4 high, 4+ very high (the colour bands on luftkvalitet.info)."""

import json
from datetime import date, datetime, timedelta

from .http import get_text

SUN_URL = "https://api.met.no/weatherapi/sunrise/3.0/sun?lat={lat:.4f}&lon={lon:.4f}&date={date}&offset={offset}"
AIR_URL = "https://api.met.no/weatherapi/airqualityforecast/0.1/?lat={lat:.4f}&lon={lon:.4f}"
LEVELS = [(2, "lav"), (3, "moderat"), (4, "høy")]


def fetch_sun(location: dict, tz, today: date) -> dict:
    days = []
    for d in (today, today + timedelta(days=1)):
        offset = datetime.combine(d, datetime.min.time(), tz).strftime("%z")
        raw = json.loads(get_text(SUN_URL.format(lat=location["lat"], lon=location["lon"], date=d.isoformat(),
                                                 offset=offset[:3] + ":" + offset[3:])))
        p = raw.get("properties") or {}
        days.append({"date": d.isoformat(), "rise": _iso((p.get("sunrise") or {}).get("time")),
                     "set": _iso((p.get("sunset") or {}).get("time"))})
    return {"days": days}


def _iso(t):
    # MET writes "07:58+02:00" without seconds; spell it out so every browser parses it.
    return datetime.fromisoformat(t).isoformat() if t else None


def level(aqi: float) -> str:
    return next((name for limit, name in LEVELS if aqi < limit), "svært høy")


def summarise_air(raw: dict, tz, now: datetime) -> dict:
    """The level now, and the worst level in the next 12 hours (with when it starts)."""
    rows = []
    for t in (raw.get("data") or {}).get("time") or []:
        aqi = ((t.get("variables") or {}).get("AQI") or {}).get("value")
        if aqi is None:
            continue
        rows.append((datetime.fromisoformat(t["from"].replace("Z", "+00:00")).astimezone(tz), aqi))
    rows.sort()
    ahead = [r for r in rows if r[0] > now - timedelta(hours=1) and r[0] <= now + timedelta(hours=12)]
    if not ahead:
        raise ValueError("ingen luftkvalitetsdata for de neste timene")
    cur = ahead[0]
    worst = max(ahead, key=lambda r: r[1])
    out = {"aqi": round(cur[1], 2), "level": level(cur[1])}
    if level(worst[1]) != out["level"] and worst[1] > cur[1]:
        first = next(r for r in ahead if level(r[1]) == level(worst[1]))
        out["later"] = {"level": level(worst[1]), "from": first[0].isoformat()}
    return out


def fetch_air(location: dict, tz) -> dict:
    raw = json.loads(get_text(AIR_URL.format(lat=location["lat"], lon=location["lon"])))
    return summarise_air(raw, tz, datetime.now(tz))
