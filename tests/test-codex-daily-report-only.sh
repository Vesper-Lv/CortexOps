#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FIXTURE="$(mktemp -d)"
trap 'rm -rf "$FIXTURE"' EXIT
mkdir -p "$FIXTURE/scripts"
cp "$ROOT/scripts/codex-daily-report-only.sh" "$FIXTURE/scripts/"
cat > "$FIXTURE/scripts/daily-jobs.py" <<'PY'
import json
import os
import sys
from pathlib import Path
Path(os.environ['CAPTURE']).write_text(json.dumps(sys.argv[1:]))
raise SystemExit(int(os.environ.get('WORKER_EXIT', '0')))
PY
CAPTURE="$FIXTURE/args.json" CORTEXOPS_DATA_ROOT="$FIXTURE/data" \
 CORTEXOPS_WORKBENCH_ROOT="$FIXTURE/ui" CORTEXOPS_DATABASE="$FIXTURE/safe db.sqlite" \
 bash "$FIXTURE/scripts/codex-daily-report-only.sh" 2026-12-02
python3 - "$FIXTURE/args.json" "$FIXTURE" <<'PY'
import json, sys
args=json.load(open(sys.argv[1])); root=sys.argv[2]
assert args == ['--data-root', root+'/data', '--workbench-root', root+'/ui', '--database', root+'/safe db.sqlite', 'run', '--date', '2026-12-02', '--report-only'], args
PY
if CAPTURE="$FIXTURE/args.json" WORKER_EXIT=1 bash "$FIXTURE/scripts/codex-daily-report-only.sh" 2026-12-02; then
  echo "FAIL: held/failed worker was reported as success" >&2; exit 1
fi
if bash "$FIXTURE/scripts/codex-daily-report-only.sh" >/dev/null 2>&1; then
  echo "FAIL: report-only accepted absent date" >&2; exit 1
fi
echo "PASS: report-only delegates once, preserves paths and worker failure"
