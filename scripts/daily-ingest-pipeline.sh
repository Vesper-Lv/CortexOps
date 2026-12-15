#!/usr/bin/env bash
set -euo pipefail
# Shared worker owns collection. Cursor is an explicit legacy external trigger.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATE="${1:-$(TZ=Asia/Shanghai date +%Y-%m-%d)}"
if [[ $# -gt 1 ]]; then echo "usage: $0 [YYYY-MM-DD]" >&2; exit 2; fi
RUNNER="${RUNNER:-codex}"
ARGS=(--data-root "${CORTEXOPS_DATA_ROOT:-$ROOT}")
if [[ -n "${CORTEXOPS_WORKBENCH_ROOT:-}" ]]; then ARGS+=(--workbench-root "$CORTEXOPS_WORKBENCH_ROOT"); fi
if [[ -n "${CORTEXOPS_DATABASE:-}" ]]; then ARGS+=(--database "$CORTEXOPS_DATABASE"); fi
case "$RUNNER" in
  codex)
    ARGS+=(run --date "$DATE")
    if [[ "${SKIP_CODEX:-0}" == "1" ]]; then ARGS+=(--source-only); fi
    exec python3 "$ROOT/scripts/daily-jobs.py" "${ARGS[@]}"
    ;;
  none)
    exec python3 "$ROOT/scripts/daily-jobs.py" "${ARGS[@]}" run --date "$DATE" --source-only
    ;;
  cursor)
    if [[ "${CORTEXOPS_DATA_ROOT:-$ROOT}" != "$ROOT" ]]; then
      echo "Cursor legacy trigger requires data root = checkout root" >&2; exit 2
    fi
    python3 "$ROOT/scripts/daily-jobs.py" "${ARGS[@]}" run --date "$DATE" --source-only
    echo "Cursor trigger is external; worker does not claim report publication or import." >&2
    exec "$ROOT/scripts/cursor-trigger-daily.sh" "$DATE"
    ;;
  both)
    echo "RUNNER=both cannot safely share daily output files. Choose codex or cursor explicitly." >&2
    exit 2
    ;;
  *) echo "Unknown RUNNER=$RUNNER (codex|cursor|none)" >&2; exit 2 ;;
esac
