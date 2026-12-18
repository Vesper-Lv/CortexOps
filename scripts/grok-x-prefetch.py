#!/usr/bin/env python3
"""Run dual-track Grok X signal prefetch via xAI Responses API (`x_search`)."""
from __future__ import annotations

import argparse
from datetime import date as Date
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.lib.grok_x_source import collect_grok_x  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Collect dual-track X signals via xAI Grok x_search.")
    parser.add_argument("--data-root", default=str(ROOT), help="CortexOps data root")
    parser.add_argument("--config", default=str(ROOT / "config/grok-x-prefetch.toml"), help="Grok X config TOML")
    parser.add_argument("--date", default=None, help="Reference YYYY-MM-DD (default: today Asia/Shanghai)")
    parser.add_argument("--track", choices=["a", "b", "both"], default="both", help="Which track(s) to run")
    parser.add_argument("--model", default=None, help="Optional xAI model override")
    args = parser.parse_args(argv)

    ref = Date.fromisoformat(args.date) if args.date else None
    tracks = {"a", "b"} if args.track == "both" else {args.track}
    res = collect_grok_x(
        args.data_root,
        args.config,
        reference_date=ref,
        tracks=tracks,
        model_override=args.model,
    )
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res["status"] in {"ok", "skipped"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
