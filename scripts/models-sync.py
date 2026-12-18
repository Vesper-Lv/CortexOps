#!/usr/bin/env python3
"""Sync OpenRouter + LiteLLM model catalogs with USD/CNY dual pricing and Diffs."""
from __future__ import annotations

import argparse
from datetime import date as Date
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.lib.model_monitor import sync_models  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sync curated AI model catalog and compute pricing/spec diffs.")
    parser.add_argument("--data-root", default=str(ROOT), help="CortexOps data root")
    parser.add_argument("--config", default=str(ROOT / "config/model-monitor.toml"), help="Model monitor config TOML")
    parser.add_argument("--date", default=None, help="Reference YYYY-MM-DD (default: today Asia/Shanghai)")
    args = parser.parse_args(argv)

    ref = Date.fromisoformat(args.date) if args.date else None
    result = sync_models(args.data_root, args.config, reference_date=ref)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "ok" else 1


if __name__ == "__main__":
    raise SystemExit(main())
