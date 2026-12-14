#!/usr/bin/env bash
set -euo pipefail
# The approved contract now requires AIhot and retries missing supplements.
# Injected transports exercise reuse/HTTP/CLI behavior without any live request.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
python3 -m unittest discover -s "$ROOT/tests" -p test_daily_sources.py -q
echo "PASS: source validation, reuse, optional-source recovery and HTTP contracts"
