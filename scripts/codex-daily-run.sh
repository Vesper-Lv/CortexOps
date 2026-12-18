#!/usr/bin/env bash
set -euo pipefail
# One stateful source -> report -> import pass. Holds/failures stay durable.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATE="${1:-$(TZ=Asia/Shanghai date +%Y-%m-%d)}"
if [[ $# -gt 1 ]]; then echo "usage: $0 [YYYY-MM-DD]" >&2; exit 2; fi
ARGS=(--data-root "${CORTEXOPS_DATA_ROOT:-$ROOT}")
if [[ -n "${CORTEXOPS_WORKBENCH_ROOT:-}" ]]; then ARGS+=(--workbench-root "$CORTEXOPS_WORKBENCH_ROOT"); fi
if [[ -n "${CORTEXOPS_DATABASE:-}" ]]; then ARGS+=(--database "$CORTEXOPS_DATABASE"); fi
ARGS+=(run --date "$DATE")
if [[ "${SKIP_CODEX:-0}" == "1" ]]; then ARGS+=(--source-only); fi
# FORCE no longer overwrites valid publications: retry is an explicit control request.
exec python3 "$ROOT/scripts/daily-jobs.py" "${ARGS[@]}"
