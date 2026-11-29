"""Red days and other named days.

Red days and Norwegian merkedager come from Google's public holiday calendar for Norway (it
marks public holidays "Offentlig høytidsdag" in DESCRIPTION, and also carries one-offs such as a
royal funeral). Fun days (Valentinsdag, Verdens kaffedag, ...) come from a short list kept here;
Google's feed has none of them, and no free source has them in Norwegian."""

from datetime import date, timedelta

import icalendar

from .calendars import load_ics

HOLIDAYS_URL = "https://calendar.google.com/calendar/ical/no.norwegian%23holiday%40group.v.calendar.google.com/public/basic.ics"

# (month, day, name, emoji). Only days that are well established; extend freely.
FUN_DAYS = [
    (2, 14, "Valentinsdag", "❤️"), (3, 14, "Pi-dagen", "🥧"), (3, 20, "Den internasjonale lykkedagen", "😊"),
    (3, 25, "Vaffeldagen", "🧇"), (4, 1, "Aprilsnarr", "🤡"), (4, 22, "Jordens dag", "🌍"), (4, 23, "Verdens bokdag", "📚"),
    (5, 4, "Star Wars-dagen", "🚀"), (5, 20, "Verdens biedag", "🐝"), (6, 5, "Verdensmiljødagen", "🌱"),
    (6, 23, "Sankthansaften", "🔥"), (7, 7, "Verdens sjokoladedag", "🍫"), (7, 17, "Verdens emojidag", "😀"),
    (8, 8, "Verdens kattedag", "🐱"), (8, 26, "Hundens dag", "🐶"), (9, 19, "Snakk som en pirat-dagen", "🏴‍☠️"),
    (10, 1, "Verdens kaffedag", "☕"), (10, 4, "Kanelbollens dag", "🥐"), (10, 16, "Verdens matdag", "🍽️"),
    (10, 31, "Halloween", "🎃"), (11, 13, "Verdens vennlighetsdag", "💛"), (12, 13, "Luciadagen", "🕯️"),
]


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    d = date(year, month, 1)
    d += timedelta(days=(weekday - d.weekday()) % 7)
    return d + timedelta(weeks=n - 1)


def fun_days(start: date, end: date) -> list[dict]:
    out = []
    for year in range(start.year, end.year + 1):
        days = [(date(year, m, d), name, emoji) for m, d, name, emoji in FUN_DAYS]
        days.append((_nth_weekday(year, 2, 6, 2), "Morsdag", "💐"))   # 2nd Sunday in February
        days.append((_nth_weekday(year, 11, 6, 2), "Farsdag", "👔"))  # 2nd Sunday in November
        days.append((_nth_weekday(year, 11, 3, 4) + timedelta(days=1), "Black Friday", "🛍️"))
        out += [{"date": d.isoformat(), "name": n, "emoji": e, "kind": "fun"} for d, n, e in days if start <= d <= end]
    return out


def holidays(ics_text: str, start: date, end: date) -> list[dict]:
    out = []
    for ev in icalendar.Calendar.from_ical(ics_text).walk("VEVENT"):
        d = ev.get("DTSTART").dt
        if not (start <= d <= end):
            continue
        red = str(ev.get("DESCRIPTION", "")).startswith("Offentlig høytidsdag")
        out.append({"date": d.isoformat(), "name": str(ev.get("SUMMARY", "")).strip(), "kind": "red" if red else "merkedag"})
    return out


def fetch(config: dict, today: date) -> dict:
    start = today - timedelta(days=today.weekday() + 7 * int(config.get("weeks_back", 2)))
    end = today + timedelta(days=int(config.get("days_ahead", 42)))
    items = holidays(load_ics({"url": HOLIDAYS_URL}), start, end) + fun_days(start, end)
    items.sort(key=lambda x: (x["date"], ["red", "merkedag", "fun"].index(x["kind"])))
    return {"items": items}
