#!/usr/bin/env bash
set -euo pipefail

# Prefetch once, then verify the same date/data root. --ab only prints operator guidance.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ARGS=()
VERIFY_ARGS=()
DATE="$(TZ=Asia/Shanghai date +%Y-%m-%d)"
AB_MODE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --ab) AB_MODE=1; shift ;;
    --data-root)
      [[ $# -ge 2 ]] || { echo "missing --data-root value" >&2; exit 2; }
      ARGS+=("$1" "$2"); VERIFY_ARGS+=("$1" "$2"); shift 2 ;;
    --historical|--force-retry) ARGS+=("$1"); shift ;;
    --*) echo "unknown argument: $1" >&2; exit 2 ;;
    *) DATE="$1"; shift ;;
  esac
done
# Bash 3.2 + nounset cannot expand an empty array directly.
if [[ ${#ARGS[@]} -gt 0 ]]; then
  "$ROOT/scripts/ai-pm-ingest-prefetch.sh" "$DATE" "${ARGS[@]}"
else
  "$ROOT/scripts/ai-pm-ingest-prefetch.sh" "$DATE"
fi
if [[ ${#VERIFY_ARGS[@]} -gt 0 ]]; then
  python3 "$ROOT/scripts/verify-daily-ingest.py" "$DATE" "${VERIFY_ARGS[@]}"
else
  python3 "$ROOT/scripts/verify-daily-ingest.py" "$DATE"
fi
if [[ "$AB_MODE" -eq 1 ]]; then
  echo "A/B: preserve the first links/report outside active before requesting another generation."
fi
