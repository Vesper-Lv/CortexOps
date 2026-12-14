#!/usr/bin/env bash
set -euo pipefail

# Shared validated source collector; existing local proxy/token settings remain optional.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PREFETCH_ENV="${GITHUB_PREFETCH_ENV:-${HOME}/.cortexops/github-prefetch.env}"
if [[ -f "$PREFETCH_ENV" ]]; then
  # shellcheck disable=SC1090
  set -a
  source "$PREFETCH_ENV"
  set +a
fi
exec python3 "$ROOT/scripts/lib/daily_sources.py" "$@"
