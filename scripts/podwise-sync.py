#!/usr/bin/env python3
"""Sync curated Podwise podcast feeds into `state/podcasts/episodes.jsonl`."""
from __future__ import annotations

import argparse
from datetime import date as Date
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.lib.podwise_client import sync_podcasts  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sync Podwise podcast summaries to state/podcasts/.")
    parser.add_argument("--data-root", default=str(ROOT), help="CortexOps data root")
    parser.add_argument("--config", default=str(ROOT / "config/podwise-feeds.toml"), help="Feed config TOML")
    parser.add_argument("--date", default=None, help="Reference YYYY-MM-DD (default: today Asia/Shanghai)")
    parser.add_argument("--show", action="append", default=None, help="Filter to specific show slug(s)")
    parser.add_argument("--resolve-only", action="store_true", help="Only resolve show IDs without fetching summaries")
    args = parser.parse_args(argv)

    ref = Date.fromisoformat(args.date) if args.date else None
    result = sync_podcasts(
        args.data_root,
        args.config,
        reference_date=ref,
        show_slugs=set(args.show) if args.show else None,
        resolve_only=args.resolve_only,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] in {"ok", "skipped"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
