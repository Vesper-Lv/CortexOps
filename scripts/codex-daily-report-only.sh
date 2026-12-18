#!/usr/bin/env bash
set -euo pipefail
# Never fetch sources; staged generation consumes verified existing raw only.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ $# -ne 1 ]]; then echo "usage: $0 YYYY-MM-DD" >&2; exit 2; fi
ARGS=(--data-root "${CORTEXOPS_DATA_ROOT:-$ROOT}")
if [[ -n "${CORTEXOPS_WORKBENCH_ROOT:-}" ]]; then ARGS+=(--workbench-root "$CORTEXOPS_WORKBENCH_ROOT"); fi
if [[ -n "${CORTEXOPS_DATABASE:-}" ]]; then ARGS+=(--database "$CORTEXOPS_DATABASE"); fi
exec python3 "$ROOT/scripts/daily-jobs.py" "${ARGS[@]}" run --date "$1" --report-only
