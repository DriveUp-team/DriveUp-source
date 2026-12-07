#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
command -v uv >/dev/null || { echo 'Install uv first: docs/02_setup_mac_linux.md'; exit 1; }
if [[ -f backend/uv.lock ]]; then uv sync --project backend --locked; else uv sync --project backend; fi
uv run --project backend python scripts/run_server.py
