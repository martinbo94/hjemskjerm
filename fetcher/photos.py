"""Photos for the screensaver, from an iCloud shared album with "Public Website" on.

The album's web page talks to an undocumented but long-stable API: POST webstream lists the
photos (each in a few sizes), POST webasseturls turns their checksums into download URLs. The
first call usually answers 330 with the album's own host, which is then used for both.

Photos are kept on the Pi (web/data/photos/<guid>.jpg), so the tablet loads them from the LAN
and the album link never reaches the page. Only new photos are downloaded; removed ones go."""

import json
import os
import urllib.request
from urllib.error import HTTPError

from .http import USER_AGENT

MAX_EDGE = 2100  # iPad Air 2 is 2048×1536; shared albums store 2048 px anyway


def _token(album_url: str) -> str:
    token = album_url.rsplit("#", 1)[-1].strip()
    if not token or "/" in token:
        raise ValueError("photos.album_url må være en icloud.com/sharedalbum/#…-lenke")
    return token


def _post(host: str, token: str, endpoint: str, body: dict) -> tuple[int, dict]:
    req = urllib.request.Request(f"https://{host}/{token}/sharedstreams/{endpoint}", data=json.dumps(body).encode(),
                                 headers={"User-Agent": USER_AGENT, "Content-Type": "text/plain"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.load(resp)
    except HTTPError as e:
        if e.code == 330:  # "use this host instead"
            return 330, json.load(e)
        raise


def pick(derivatives: dict) -> dict | None:
    """The largest size that is not bigger than the screen needs."""
    sizes = [d for d in derivatives.values() if d.get("checksum")]
    fit = [d for d in sizes if max(int(d.get("width", 0)), int(d.get("height", 0))) <= MAX_EDGE]
    pool = fit or sizes
    return max(pool, key=lambda d: int(d.get("width", 0)) * int(d.get("height", 0))) if pool else None


def fetch(config: dict, out_dir: str) -> dict:
    token = _token(config["album_url"])
    host = "p23-sharedstreams.icloud.com"
    status, stream = _post(host, token, "webstream", {"streamCtag": None})
    if status == 330:
        host = stream["X-Apple-MMe-Host"]
        status, stream = _post(host, token, "webstream", {"streamCtag": None})

    wanted = []
    for p in stream.get("photos", []):
        if p.get("mediaAssetType", "image") != "image":  # videos would need their own player
            continue
        d = pick(p.get("derivatives") or {})
        if d:
            wanted.append((p["photoGuid"], d, p.get("dateCreated")))

    os.makedirs(out_dir, exist_ok=True)
    have = {f[:-4] for f in os.listdir(out_dir) if f.endswith(".jpg")}
    missing = [w for w in wanted if w[0] not in have]
    if missing:
        _, assets = _post(host, token, "webasseturls", {"photoGuids": [w[0] for w in missing]})
        items = assets.get("items") or {}
        for guid, d, _ in missing:
            loc = items.get(d["checksum"])
            if not loc:
                continue
            url = f"https://{loc['url_location']}{loc['url_path']}"
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = resp.read()
            tmp = os.path.join(out_dir, guid + ".tmp")
            with open(tmp, "wb") as f:
                f.write(data)
            os.replace(tmp, os.path.join(out_dir, guid + ".jpg"))

    keep = {w[0] for w in wanted}
    for guid in have - keep:  # taken out of the album: gone from the screen too
        os.remove(os.path.join(out_dir, guid + ".jpg"))

    on_disk = {f[:-4] for f in os.listdir(out_dir) if f.endswith(".jpg")}
    return {"items": [{"file": f"data/photos/{g}.jpg", "w": int(d.get("width", 0)), "h": int(d.get("height", 0)), "taken": t}
                      for g, d, t in wanted if g in on_disk]}
