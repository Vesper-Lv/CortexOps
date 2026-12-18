from __future__ import annotations

from datetime import date as Date
from pathlib import Path
import tempfile
import unittest

from scripts.lib.raw_retention import archive_and_prune, is_archivable_raw


class RawRetentionTests(unittest.TestCase):
    def test_matches_only_raw_and_evidence_filenames(self):
        self.assertEqual(is_archivable_raw("2026-11-01-aihot-raw.json"), Date(2026, 11, 1))
        self.assertEqual(is_archivable_raw("2026-11-01-arxiv-raw.xml"), Date(2026, 11, 1))
        self.assertEqual(is_archivable_raw("2026-11-01-grok-x-raw.json"), Date(2026, 11, 1))
        self.assertEqual(is_archivable_raw("2026-11-01-evidence.json"), Date(2026, 11, 1))
        self.assertEqual(is_archivable_raw("2026-11-01-aihot-items.json"), Date(2026, 11, 1))
        self.assertEqual(is_archivable_raw("2026-11-01-arxiv-raw.xml.tmp.headers"), Date(2026, 11, 1))

        # Permanent files must never match.
        self.assertIsNone(is_archivable_raw("2026-11-01-links.jsonl"))
        self.assertIsNone(is_archivable_raw("2026-11-01-report.md"))
        self.assertIsNone(is_archivable_raw("2026-11-01-ingest-manifest.json"))
        self.assertIsNone(is_archivable_raw("2026-11-01-ingest-ready.signal"))
        self.assertIsNone(is_archivable_raw("2026-11-01-ingest-error.json"))

    def test_archives_over_30_days_and_preserves_recent_and_permanent_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            active = root / "state/daily/active"
            active.mkdir(parents=True)

            # Older than 30 days relative to 2026-12-18 (cutoff = 2026-11-18)
            old_raw = active / "2026-11-10-aihot-raw.json"
            old_ev = active / "2026-11-10-evidence.json"
            old_links = active / "2026-11-10-links.jsonl"
            old_report = active / "2026-11-10-report.md"
            old_manifest = active / "2026-11-10-ingest-manifest.json"
            # Within 30 days
            recent_raw = active / "2026-11-25-github-raw.json"

            for p, content in [
                (old_raw, '{"items":[]}'),
                (old_ev, '{"records":[]}'),
                (old_links, '{"id":"1"}\n'),
                (old_report, "# report\n"),
                (old_manifest, '{"ready":true}'),
                (recent_raw, '{"items":[]}'),
            ]:
                p.write_text(content, encoding="utf-8")

            dry = archive_and_prune(root, reference_date=Date(2026, 12, 18), dry_run=True)
            self.assertEqual(len(dry["archived"]), 2)
            self.assertTrue(old_raw.exists())

            res = archive_and_prune(root, reference_date=Date(2026, 12, 18), dry_run=False)
            self.assertEqual(len(res["archived"]), 2)
            self.assertEqual(res["skipped_conflicts"], [])
            self.assertFalse(old_raw.exists())
            self.assertFalse(old_ev.exists())
            self.assertTrue((root / "state/daily/backups/raw-2026-11/2026-11-10-aihot-raw.json").is_file())
            self.assertTrue((root / "state/daily/backups/raw-2026-11/2026-11-10-evidence.json").is_file())

            # Permanent & recent files untouched.
            self.assertTrue(old_links.is_file())
            self.assertTrue(old_report.is_file())
            self.assertTrue(old_manifest.is_file())
            self.assertTrue(recent_raw.is_file())

    def test_prunes_only_raw_monthly_dirs_older_than_365_days(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            backups = root / "state/daily/backups"
            expired_dir = backups / "raw-2025-11"
            kept_dir = backups / "raw-2025-12"
            unrelated_dir = backups / "schedule-2025-01-01"

            for d in (expired_dir, kept_dir, unrelated_dir):
                d.mkdir(parents=True)
                (d / "dummy.txt").write_text("x", encoding="utf-8")

            res = archive_and_prune(root, reference_date=Date(2026, 12, 18), dry_run=False)
            self.assertEqual(res["pruned_dirs"], ["state/daily/backups/raw-2025-11"])
            self.assertFalse(expired_dir.exists())
            self.assertTrue(kept_dir.is_dir())
            self.assertTrue(unrelated_dir.is_dir())

    def test_conflict_with_different_hash_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            active = root / "state/daily/active"
            backup_month = root / "state/daily/backups/raw-2026-10"
            active.mkdir(parents=True)
            backup_month.mkdir(parents=True)

            (active / "2026-10-01-aihot-raw.json").write_text("new-bytes", encoding="utf-8")
            (backup_month / "2026-10-01-aihot-raw.json").write_text("old-bytes", encoding="utf-8")

            res = archive_and_prune(root, reference_date=Date(2026, 12, 18), dry_run=False)
            self.assertEqual(len(res["skipped_conflicts"]), 1)
            self.assertEqual((backup_month / "2026-10-01-aihot-raw.json").read_text(), "old-bytes")
            self.assertTrue((active / "2026-10-01-aihot-raw.json").exists())


if __name__ == "__main__":
    unittest.main()
