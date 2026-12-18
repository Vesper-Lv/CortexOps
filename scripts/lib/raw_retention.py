"""Archive aged daily raw/evidence files after 30 days and prune archives after 1 year.

Invariant (ADR-001 / ADR-002):
- Never move, modify, or delete permanent daily outputs (*-links.jsonl, *-report.md,
  *-ingest-manifest.json, *-ingest-ready.signal, *-ingest-error.*).
- Move only matched raw/evidence payloads older than `active_days` (default 30)
  into `state/daily/backups/raw-YYYY-MM/`.
- Prune only `state/daily/backups/raw-YYYY-MM/` directories whose entire month is
  older than `backup_days` (default 365). Unrelated backup folders are untouched.
"""
from __future__ import annotations

import calendar
from datetime import date as Date, datetime, timedelta
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
from zoneinfo import ZoneInfo

SHANGHAI = ZoneInfo("Asia/Shanghai")

RAW_FILE_RE = re.compile(
    r"^(?P<day>\d{4}-\d{2}-\d{2})-"
    r"(?:[a-z0-9-]+-raw\.(?:json|xml)(?:\.tmp\.headers)?|aihot-items\.json|evidence\.json)$"
)
ARCHIVE_DIR_RE = re.compile(r"^raw-(?P<year>\d{4})-(?P<month>\d{2})$")


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _month_last_day(year: int, month: int) -> Date:
    last = calendar.monthrange(year, month)[1]
    return Date(year, month, last)


def is_archivable_raw(filename: str) -> Date | None:
    match = RAW_FILE_RE.match(filename)
    if not match:
        return None
    try:
        return Date.fromisoformat(match.group("day"))
    except ValueError:
        return None


def archive_and_prune(
    data_root: str | Path,
    *,
    reference_date: Date | None = None,
    active_days: int = 30,
    backup_days: int = 365,
    dry_run: bool = False,
) -> dict:
    """Move raw/evidence files older than `active_days` and prune backups older than `backup_days`."""
    if active_days < 1 or backup_days < active_days:
        raise ValueError("expected 1 <= active_days <= backup_days")

    root = Path(data_root)
    active_dir = root / "state/daily/active"
    backups_dir = root / "state/daily/backups"
    ref = reference_date or datetime.now(SHANGHAI).date()
    archive_cutoff = ref - timedelta(days=active_days)
    prune_cutoff = ref - timedelta(days=backup_days)

    summary = {
        "reference_date": ref.isoformat(),
        "active_days": active_days,
        "backup_days": backup_days,
        "dry_run": dry_run,
        "archived": [],
        "skipped_conflicts": [],
        "pruned_dirs": [],
    }

    if active_dir.is_dir():
        for entry in sorted(active_dir.iterdir(), key=lambda p: p.name):
            if not entry.is_file():
                continue
            file_day = is_archivable_raw(entry.name)
            if file_day is None or file_day >= archive_cutoff:
                continue

            month_dir = backups_dir / f"raw-{file_day.year:04d}-{file_day.month:02d}"
            dest = month_dir / entry.name
            src_hash = _sha256_file(entry)

            if dest.exists():
                dest_hash = _sha256_file(dest)
                if dest_hash != src_hash:
                    summary["skipped_conflicts"].append(
                        {
                            "file": entry.name,
                            "reason": "destination_exists_with_different_sha256",
                            "src_sha256": src_hash,
                            "dest_sha256": dest_hash,
                        }
                    )
                    continue
                if not dry_run:
                    entry.unlink()
                summary["archived"].append(
                    {
                        "file": entry.name,
                        "dest": str(dest.relative_to(root)),
                        "sha256": src_hash,
                        "deduped": True,
                    }
                )
                continue

            if not dry_run:
                month_dir.mkdir(parents=True, exist_ok=True)
                shutil.move(str(entry), str(dest))
            summary["archived"].append(
                {
                    "file": entry.name,
                    "dest": str(dest.relative_to(root)),
                    "sha256": src_hash,
                    "deduped": False,
                }
            )

    if backups_dir.is_dir():
        for entry in sorted(backups_dir.iterdir(), key=lambda p: p.name):
            if not entry.is_dir():
                continue
            match = ARCHIVE_DIR_RE.match(entry.name)
            if not match:
                continue
            year, month = int(match.group("year")), int(match.group("month"))
            if not (1 <= month <= 12):
                continue
            if _month_last_day(year, month) < prune_cutoff:
                if not dry_run:
                    shutil.rmtree(entry)
                summary["pruned_dirs"].append(str(entry.relative_to(root)))

    return summary
