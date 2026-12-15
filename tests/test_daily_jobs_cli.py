import json
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import unittest

CODE = Path(__file__).resolve().parents[1]
CLI = CODE / "scripts/daily-jobs.py"

class CliTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
    def tearDown(self):
        self.temp.cleanup()
    def cli(self, *args):
        return subprocess.run([sys.executable, str(CLI), "--data-root", str(self.root), *args], capture_output=True, text=True)
    def test_backfill_status_and_invalid_range_without_network(self):
        self.assertTrue(CLI.exists(), "shared daily CLI must exist")
        result = self.cli("backfill")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(json.loads(result.stdout)), 14)
        status = self.cli("status")
        self.assertEqual(len(json.loads(status.stdout)["jobs"]), 14)
        bad = self.cli("enqueue", "2026-11-29")
        self.assertEqual(bad.returncode, 2)
    def test_shell_entrypoints_all_delegate_and_no_legacy_probe(self):
        for name in ("codex-daily-run.sh", "codex-daily-report-only.sh", "daily-ingest-pipeline.sh"):
            text = (CODE / "scripts" / name).read_text()
            self.assertIn("daily-jobs.py", text)
            self.assertNotIn("api/public", text)
            self.assertNotIn("codex-daily-prefetch.sh", text)
            self.assertNotIn('"$CODEX_BIN"', text)
    def test_report_only_shell_does_not_fetch_or_claim_success(self):
        env = {**os.environ, "CORTEXOPS_DATA_ROOT": str(self.root), "CODEX_BIN": "/missing-cli"}
        result = subprocess.run(["bash", str(CODE / "scripts/codex-daily-report-only.sh"), "2026-12-02"], capture_output=True, text=True, env=env)
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((self.root / "state/daily/jobs/2026-12-02.json").exists())
        self.assertFalse((self.root / "state/daily/responses").exists())

if __name__ == "__main__":
    unittest.main()
