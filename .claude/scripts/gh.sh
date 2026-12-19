#!/usr/bin/env bash
# Runs the repo-local GitHub CLI with GH_TOKEN loaded from .env into this process only.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
gh="$root/.tools/bin/gh.exe"
[ -x "$gh" ] || gh="$(command -v gh)" || { echo "gh not found (.tools/bin/gh.exe or PATH)" >&2; exit 127; }
if [ -z "${GH_TOKEN:-}" ] && [ -f "$root/.env" ]; then
  GH_TOKEN="$(sed -n 's/^GH_TOKEN=//p' "$root/.env" | head -1 | tr -d "\r\"'")"
  export GH_TOKEN
fi
exec "$gh" "$@"
