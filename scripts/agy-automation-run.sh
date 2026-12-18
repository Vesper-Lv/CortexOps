#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec env AUTOMATION_ENGINE=antigravity "${ROOT}/scripts/codex-automation-run.sh" "$@"
