#!/usr/bin/env python3
"""CLI for archiving aged daily raw payloads (30d active -> 365d backups)."""
from __future__ import annotations

import argparse
from datetime import date as Date
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.lib.raw_retention import archive_and_prune  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Archive daily raw files >30d and prune >365d backups.")
    parser.add_argument("--data-root", default=str(ROOT), help="CortexOps data root directory")
    parser.add_argument("--date", default=None, help="Reference YYYY-MM-DD (default: today Asia/Shanghai)")
    parser.add_argument("--active-days", type=int, default=30, help="Retention days in active/ (default: 30)")
    parser.add_argument("--backup-days", type=int, default=365, help="Retention days in backups/ (default: 365)")
    parser.add_argument("--dry-run", action="store_true", help="Preview changes without moving/deleting files")
    args = parser.parse_args(argv)

    ref = Date.fromisoformat(args.date) if args.date else None
    result = archive_and_prune(
        args.data_root,
        reference_date=ref,
        active_days=args.active_days,
        backup_days=args.backup_days,
        dry_run=args.dry_run,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not result["skipped_conflicts"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
