"""Group classes for one SATS club, read from the public timetable at sats.no/booke.

SATS has no public API. The timetable page embeds its data as JSON in
<script data-props="true">, so this breaks if SATS rebuilds the page. Keep polling slow
(the page is ~1.6 MB).
"""

import json
import re

from .http import get_text

URL = "https://www.sats.no/booke?clubIds={club_id}"
_PROPS = re.compile(r'<script data-props="true" type="application/json">(.*?)</script>', re.S)


def fetch(config: dict) -> dict:
    return parse(get_text(URL.format(club_id=config["club_id"])), config.get("club_name"))


def _clean(name: str) -> str:
    return name.replace("​", "").strip()


def parse(page: str, club_name: str | None = None) -> dict:
    match = _PROPS.search(page)
    if not match:
        raise ValueError("fant ikke timeplandata på sats.no (siden er trolig bygd om)")
    props = json.loads(match.group(1))

    categories = {}
    for f in props.get("filters", {}).get("filters", {}).get("filters", []):
        content = f.get("formContentOptions", {}).get("content", {})
        for block in content.get("content", []) if isinstance(content, dict) else []:
            for cat in block.get("categories", []):
                if cat.get("queryName") != "groupExerciseTypeIds":
                    continue
                for opt in cat.get("options", []):
                    categories.setdefault(_clean(opt["label"]), []).append(cat["id"])

    classes = []
    for day in props["schedule"]["events"]:
        for ev in day.get("events", []):
            meta = ev["metadata"]
            name = _clean(meta["name"])
            classes.append({
                "id": ev["id"],
                "name": name,
                "start": meta["startsAt"],
                "duration": meta.get("duration"),
                "instructor": re.sub(r"^m/\s*", "", meta.get("instructor") or "").strip() or None,
                "club": meta.get("clubName") or club_name,
                "waitlist": bool(ev.get("hasWaitingList")),
                "categories": categories.get(name, []),
                "href": "https://www.sats.no" + ev["groupExerciseLink"]["href"] if ev.get("groupExerciseLink") else None,
            })
    classes.sort(key=lambda c: c["start"])
    return {"club": club_name, "classes": classes}
