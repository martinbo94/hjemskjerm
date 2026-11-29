#!/usr/bin/env bash
# Local preview: fetch once, then serve web/ on http://localhost:8765
set -euo pipefail
cd "$(dirname "$0")"
.venv/bin/python -m fetcher --config config.local.json "$@"
exec .venv/bin/python -m http.server 8765 --directory web --bind 127.0.0.1
