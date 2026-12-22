#!/usr/bin/env bash
set -euo pipefail

# CortexOps: optional low-frequency Antigravity CLI (`agy`) upgrade + auto-probe approval.
#
# Recommended cadence: run manually on demand or once per week before weekly review.
# Never run inside the morning daily job directly; after upgrading, this script runs a
# read-only READY probe via CortexOps's two-tier drift gate so a valid same-model/same-path
# CLI bump is automatically approved while a broken upgrade pauses safely with a Mac alert.
#
# Usage:
#   ./scripts/agy-cli-upgrade.sh --data-root /Users/jiexinlv/CortexOps [--model gemini-4-neon-medium] [--dry-run]

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA_ROOT="${CORTEXOPS_DATA_ROOT:-$ROOT}"
MODEL="${AGY_MODEL:-}"
if [[ -z "$MODEL" ]]; then
  MODEL="$(PYTHONPATH="$ROOT" python3 -c 'from scripts.lib.daily_runtime import DEFAULT_AGY_MODEL; print(DEFAULT_AGY_MODEL)' 2>/dev/null || true)"
fi
if [[ -z "$MODEL" ]]; then
  MODEL="gemini-4-neon-medium"
fi
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --data-root) DATA_ROOT="$2"; shift 2 ;;
    --model) MODEL="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "Usage: $0 [--data-root PATH] [--model MODEL] [--dry-run]" >&2; exit 2 ;;
  esac
done

echo "[agy-cli-upgrade] Current version: $(agy --version 2>/dev/null || echo 'missing')"
if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[agy-cli-upgrade] DRY RUN: would run 'brew upgrade --cask antigravity-cli' then verify runtime probe against ${DATA_ROOT} (model=${MODEL})"
  exit 0
fi

brew upgrade --cask antigravity-cli || true
echo "[agy-cli-upgrade] Version after upgrade: $(agy --version 2>/dev/null || echo 'missing')"

AGY_CLI_DISABLE_AUTO_UPDATE=true python3 - "$ROOT" "$DATA_ROOT" "$MODEL" <<'PY'
import json
import sys
from pathlib import Path

code_root = Path(sys.argv[1])
data_root = Path(sys.argv[2])
model = sys.argv[3]
sys.path.insert(0, str(code_root / "scripts"))
from lib.daily_runtime import Runtime

rt = Runtime(data_root, provider="antigravity", model=model)
ok = rt.ensure()
state = rt.read()
print(json.dumps({"ok": ok, "status": state.get("status"), "active": state.get("active"), "approval": state.get("approval")}, ensure_ascii=False, indent=2))
raise SystemExit(0 if ok else 1)
PY
