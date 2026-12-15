import json
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import unittest
import test_daily_jobs as fixtures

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

    def test_paused_requested_run_reports_actual_unfinished_job_and_reason(self):
        day = fixtures.DATE
        self.assertEqual(self.cli("enqueue", day).returncode, 0)
        self.assertEqual(self.cli("control", "pause", "--date", day, "--target", "job").returncode, 0)
        result = self.cli("run", "--date", day, "--report-only")
        self.assertEqual(result.returncode, 1, result.stderr)
        output = json.loads(result.stdout)
        self.assertEqual(output["processed"], [])
        self.assertEqual(output["skipped"], [{"date": day, "reason": "paused"}])
        self.assertEqual(output["jobs"][0]["date"], day)
        self.assertTrue(output["jobs"][0]["paused"])
        self.assertEqual(output["jobs"][0]["report"]["status"], "pending")

    def test_paused_source_only_run_succeeds_when_required_source_is_ready(self):
        day = fixtures.DATE
        fixtures.RecoveryTests.raw(self, day)
        self.assertEqual(self.cli("run", "--date", day, "--source-only").returncode, 0)
        self.cli("control", "pause", "--date", day, "--target", "job")
        result = self.cli("run", "--date", day, "--source-only")
        self.assertEqual(result.returncode, 0, result.stderr)
        output = json.loads(result.stdout)
        self.assertEqual(len(output["jobs"]), 1)
        self.assertTrue(output["jobs"][0]["paused"])
        self.assertEqual(output["jobs"][0]["sources"]["aihot"]["status"], "ok")

    def test_busy_requested_run_cannot_claim_unfinished_job_succeeded(self):
        day = fixtures.DATE
        self.cli("enqueue", day)
        with fixtures.jobs.FileLock(self.root / "state/daily/locks/worker.lock"):
            result = self.cli("run", "--date", day, "--report-only")
        self.assertEqual(result.returncode, 1, result.stderr)
        output = json.loads(result.stdout)
        self.assertTrue(output["busy"])
        self.assertEqual(output["skipped"], [{"date": day, "reason": "worker_busy"}])
        self.assertEqual(output["jobs"][0]["report"]["status"], "pending")

if __name__ == "__main__":
    unittest.main()
