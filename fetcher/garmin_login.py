"""One-time Garmin login for the screen: asks for e-mail, password and the MFA code, then
saves tokens to the screen's own store (not one shared with another tool).

    .venv/bin/python -m fetcher.garmin_login [--config config.local.json]
"""

import argparse
import getpass
import json
import os
from pathlib import Path

from garminconnect import Garmin

from .garmin import tokenstore


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default="config.local.json")
    args = ap.parse_args()
    with open(args.config, encoding="utf-8") as f:
        store = tokenstore(json.load(f).get("garmin", {}))
    os.makedirs(store, mode=0o700, exist_ok=True)

    email = input("Garmin e-post: ").strip()
    password = getpass.getpass("Passord: ")
    client = Garmin(email, password, prompt_mfa=lambda: input("MFA-kode fra Garmin: ").strip())
    client.login(tokenstore=store)
    client.client.dump(store)
    for p in Path(store).iterdir():
        p.chmod(0o600)
    print(f"Innlogget som {client.display_name}. Tokens lagret i {store}.")


if __name__ == "__main__":
    main()
