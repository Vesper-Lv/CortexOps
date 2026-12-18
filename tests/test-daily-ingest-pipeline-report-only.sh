#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FIXTURE="$(mktemp -d)"
trap 'rm -rf "$FIXTURE"' EXIT
mkdir -p "$FIXTURE/scripts"
cp "$ROOT/scripts/daily-ingest-pipeline.sh" "$FIXTURE/scripts/"
cat > "$FIXTURE/scripts/daily-jobs.py" <<'PY'
import json, os, sys
with open(os.environ['CAPTURE'], 'a') as stream: stream.write(json.dumps(sys.argv[1:])+'\n')
raise SystemExit(int(os.environ.get('WORKER_EXIT', '0')))
PY
cat > "$FIXTURE/scripts/cursor-trigger-daily.sh" <<'CURSOR'
#!/usr/bin/env bash
set -euo pipefail
echo "$1" >> "$CAPTURE.cursor"
CURSOR
chmod +x "$FIXTURE/scripts/cursor-trigger-daily.sh"
for RUNNER in codex none cursor; do
  export RUNNER
  CAPTURE="$FIXTURE/$RUNNER" bash "$FIXTURE/scripts/daily-ingest-pipeline.sh" 2026-12-02 >/dev/null
  python3 - "$FIXTURE/$RUNNER" "$RUNNER" <<'PY'
import json, sys
rows=open(sys.argv[1]).readlines(); assert len(rows)==1
args=json.loads(rows[0]); assert args[2:5]==['run','--date','2026-12-02']
assert ('--source-only' in args)==(sys.argv[2]!='codex')
PY
done
[[ -s "$FIXTURE/cursor.cursor" ]]
if CAPTURE="$FIXTURE/both" RUNNER=both bash "$FIXTURE/scripts/daily-ingest-pipeline.sh" 2026-12-02 >/dev/null 2>&1; then
  echo "FAIL: both runner accepted concurrent shared output" >&2; exit 1
fi
[[ ! -e "$FIXTURE/both" ]]
if CAPTURE="$FIXTURE/failed" WORKER_EXIT=1 RUNNER=codex bash "$FIXTURE/scripts/daily-ingest-pipeline.sh" 2026-12-02 >/dev/null; then
  echo "FAIL: worker failure swallowed" >&2; exit 1
fi
echo "PASS: pipeline collects once, handles Cursor explicitly, propagates failures"
