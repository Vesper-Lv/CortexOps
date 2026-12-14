#!/usr/bin/env python3
"""Validate actual source bytes before daily generation; optional gaps stay explicit."""
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
from daily_sources import main

if __name__ == "__main__":
    args = sys.argv[1:]
    if not args and os.environ.get("CORTEXOPS_DATE"):
        args = [os.environ["CORTEXOPS_DATE"]]
    raise SystemExit(main(["--verify", *args]))
