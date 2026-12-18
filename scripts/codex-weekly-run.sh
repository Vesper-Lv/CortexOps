#!/usr/bin/env bash
set -euo pipefail

# CortexOps: weekly execution review runner (v1.1 default: Antigravity CLI `agy`).
#
# Schedule via launchd (Sunday 20:30 Asia/Shanghai + RunAtLoad on login).
#
# Usage:
#   ./scripts/codex-weekly-run.sh                    # last Sunday's date (Mon–Sat catch-up)
#   ./scripts/codex-weekly-run.sh 2026-07-12         # explicit Sunday report date
#   FORCE=1 ./scripts/codex-weekly-run.sh            # re-run even if report exists
#   AUTOMATION_ENGINE=codex ./scripts/codex-weekly-run.sh  # legacy Codex fallback

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
# shellcheck source=lib/codex-automation-common.sh
source "${ROOT}/scripts/lib/codex-automation-common.sh"

DATE="$(resolve_week_sunday "${1:-}")"
LOG_DIR="${ROOT}/state/weekly"
LOG_FILE="${LOG_DIR}/codex-weekly-run.log"
REPORT="${ROOT}/state/weekly/${DATE}-report.md"
REPORT_REL="state/weekly/${DATE}-report.md"

mkdir -p "$LOG_DIR"

log() {
  log_automation "$LOG_FILE" "$@"
}

if [[ "${FORCE:-0}" != "1" && -f "$REPORT" ]]; then
  log "SKIP: weekly report already exists at ${REPORT} (set FORCE=1 to override)"
  exit 0
fi

RUN_DATE="$(TZ=Asia/Shanghai date +%Y-%m-%d)"
log "START weekly pipeline — engine=${AUTOMATION_ENGINE:-antigravity} run_date=${RUN_DATE} report_sunday=${DATE} target=${REPORT_REL}"

PROMPT_FILE="prompts/weekly-execution-review.md"
log "Reading prompt from ${PROMPT_FILE}"
PROMPT="$(build_prompt_with_header "$RUN_DATE" "$DATE" "$REPORT_REL" "$PROMPT_FILE")"

code="$(run_selected_automation "$ROOT" "$PROMPT" "$LOG_FILE" "local")"
if [[ "$code" -eq 127 ]]; then
  exit 0
fi

if [[ "$code" -eq 0 ]]; then
  if [[ -f "$REPORT" ]]; then
    log "OK: weekly report written to ${REPORT}"
  else
    log "WARN: automation finished but ${REPORT} not found"
    shopt -s nullglob
    recent=( "$LOG_DIR"/*-report.md )
    shopt -u nullglob
    if [[ ${#recent[@]} -gt 0 ]]; then
      log "WARN: found other weekly reports (wrong date?): ${recent[*]}"
    fi
    log "HINT: re-run with explicit Sunday date, e.g. FORCE=1 ./scripts/codex-weekly-run.sh ${DATE}"
    exit 1
  fi
else
  log "FAIL: automation exit ${code} — see ${LOG_FILE}"
  exit "$code"
fi

log "END weekly pipeline for ${DATE}"
