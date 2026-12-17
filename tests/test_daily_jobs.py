"""Recovery lifecycle tests use temporary data, fake source transport and CLI."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from datetime import timedelta

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from lib import daily_sources as sources

try:
    from lib import daily_jobs as jobs
except ImportError:
    jobs = None

DATE = "2026-12-02"

class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.code = Path(__file__).resolve().parents[1]
    def tearDown(self):
        self.temp.cleanup()
    def worker(self, **kwargs):
        self.assertIsNotNone(jobs, "persistent recovery worker must exist")
        kwargs.setdefault("evidence_collector", lambda *_: None)
        return jobs.Worker(self.root, self.code, **kwargs)
    def raw(self, day=DATE, supplement=True):
        active = self.root / "state/daily/active"
        active.mkdir(parents=True, exist_ok=True)
        rows = {"aihot": {"date": day, "items": [{"id": "a1", "title": "Agent release", "url": "https://example.com/agent?utm_source=x", "source_url": "https://aihot.news/items/a1", "summary": "原文摘要\n保留所有事实", "publishedAt": day + "T08:00:00Z"}]}, "github": {"report_date": day, "items": []}}
        states = {}
        for name in sources.NAMES:
            if name != "aihot" and not supplement:
                continue
            raw = (b'<feed xmlns="http://www.w3.org/2005/Atom"/>' if name == "arxiv" else json.dumps(rows[name], ensure_ascii=False).encode())
            path = active / (day + "-" + sources.SUFFIX[name])
            path.write_bytes(raw)
            states[name] = {"status": "ok", "sha256": sources.digest(raw), "attempts": 0}
        sources.write_json(active / (day + "-ingest-manifest.json"), {"date": day, "sources": states, "ready": True, "all_complete": supplement, "data_mode": "historical_reconstruction"})
    def test_backfill_is_bounded_idempotent_and_not_discovery(self):
        w = self.worker()
        self.assertEqual(len(w.backfill()), 14)
        before = {p.name: p.read_bytes() for p in w.jobs_dir.glob("*.json")}
        self.assertEqual(len(w.backfill()), 14)
        self.assertEqual(before, {p.name: p.read_bytes() for p in w.jobs_dir.glob("*.json")})
        with self.assertRaises(ValueError):
            w.enqueue("2026-11-29")
        self.assertFalse((w.jobs_dir / "2026-11-29.json").exists())
    def test_control_requires_known_date_action_and_target(self):
        w = self.worker()
        w.enqueue(DATE)
        for values in [("pause", "2026-12-03", "job"), ("delete", DATE, "job"), ("retry", DATE, "everything")]:
            with self.assertRaises(ValueError):
                w.control(*values)
        request = w.control("pause", DATE, "job")
        self.assertTrue((w.control_dir / (request["id"] + ".json")).exists())
        w.recover(source_only=True)
        self.assertTrue(w.load(DATE)["paused"])
        self.assertFalse(list(w.control_dir.glob("*.json")))
    def test_paused_date_and_model_hold_do_not_starve_source_work(self):
        calls = []
        def fetch(root, day, **kwargs):
            calls.append(day)
            self.raw(day)
            return {"sources": sources.inspect_sources(root, day), "ready": True, "all_complete": True}
        w = self.worker(fetch=fetch, runtime=HeldRuntime())
        w.enqueue(DATE)
        w.enqueue("2026-12-03")
        w.recover()
        self.assertEqual(calls, [DATE, "2026-12-03"])
        self.assertEqual(w.load(DATE)["report"]["status"], "waiting_model_confirmation")
        calls.clear()
        w.recover()
        self.assertEqual(calls, [])
    def test_report_only_refuses_network_and_requires_verified_aihot(self):
        def fetch(*args, **kwargs):
            self.fail("report-only must not fetch")
        w = self.worker(fetch=fetch, runtime=HeldRuntime())
        w.enqueue(DATE)
        w.recover(day=DATE, report_only=True)
        self.assertEqual(w.load(DATE)["report"]["status"], "failed")
        self.raw()
        w.recover(day=DATE, report_only=True)
        self.assertEqual(w.load(DATE)["report"]["status"], "waiting_model_confirmation")
    def test_live_priority_and_stale_locks(self):
        calls = []
        today = sources.utc_now().astimezone(sources.SHANGHAI).date().isoformat()
        def fetch(root, day, **kwargs):
            calls.append(day)
            self.raw(day)
            return {"sources": sources.inspect_sources(root, day), "ready": True}
        w = self.worker(fetch=fetch, runtime=HeldRuntime())
        w.enqueue(DATE)
        w.enqueue(today)
        w.locks_dir.mkdir(parents=True, exist_ok=True)
        sources.write_json(w.locks_dir / "worker.lock", {"pid": 999999999, "token": "dead"})
        w.recover(source_only=True)
        self.assertEqual(calls, [today, DATE])
        with jobs.FileLock(w.locks_dir / "worker.lock"):
            self.assertEqual(w.recover(source_only=True), {"busy": True})

    def test_live_job_enqueued_during_recovery_takes_the_next_slot(self):
        calls = []
        today = sources.utc_now().astimezone(sources.SHANGHAI).date().isoformat()
        def fetch(root, day, **kwargs):
            calls.append(day)
            self.raw(day)
            if day == DATE:
                w.enqueue(today)
            return {"sources": sources.inspect_sources(root, day), "ready": True}
        w = self.worker(fetch=fetch, runtime=HeldRuntime())
        w.enqueue(DATE)
        w.enqueue("2026-12-03")
        result = w.recover()
        self.assertEqual(calls, [DATE, today, "2026-12-03"])
        self.assertEqual(result["processed"], calls)
        self.assertTrue(all(w.load(day)["report"]["status"] == "waiting_model_confirmation" for day in calls))

    def test_pause_submitted_during_one_job_applies_before_the_next_job(self):
        calls = []
        def fetch(root, day, **kwargs):
            calls.append(day)
            self.raw(day)
            if day == DATE:
                w.control("pause", "2026-12-03", "job")
            return {"sources": sources.inspect_sources(root, day), "ready": True}
        w = self.worker(fetch=fetch)
        w.enqueue(DATE)
        w.enqueue("2026-12-03")
        result = w.recover(source_only=True)
        self.assertEqual(calls, [DATE])
        self.assertTrue(w.load("2026-12-03")["paused"])
        self.assertEqual(result["skipped"], [{"date": "2026-12-03", "reason": "paused"}])

    def test_replayed_control_result_is_not_applied_again(self):
        w = self.worker()
        w.enqueue(DATE)
        request = w.control("pause", DATE, "job")
        w.recover(source_only=True)
        w.control("resume", DATE, "job")
        # Consume resume without fetching: paused state control logic is independent.
        with jobs.FileLock(w.locks_dir / "worker.lock"):
            w._consume_controls()
        self.assertFalse(w.load(DATE)["paused"])
        sources.write_json(w.control_dir / (request["id"] + ".json"), request)
        with jobs.FileLock(w.locks_dir / "worker.lock"):
            w._consume_controls()
        self.assertFalse(w.load(DATE)["paused"])

    def test_importer_uses_fixed_argv_and_explicit_database(self):
        from unittest.mock import patch
        from types import SimpleNamespace
        workbench = self.root / "ui"
        (workbench / "scripts").mkdir(parents=True)
        (workbench / "node_modules/.bin").mkdir(parents=True)
        (workbench / "scripts/import-recovery.ts").write_text("// importer")
        (workbench / "node_modules/.bin/tsx").write_text("fake")
        database = self.root / "safe db.sqlite"
        w = self.worker(workbench_root=workbench, database=database)
        with patch.object(jobs.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout='{"ok":true}')) as run:
            self.assertEqual(w._invoke_importer({"date": DATE}), {"ok": True})
        args = run.call_args.args[0]
        self.assertEqual(args[-6:], ["--data-root", str(self.root.resolve()), "--date", DATE, "--database", str(database.resolve())])
        self.assertEqual(run.call_args.kwargs["cwd"], workbench.resolve())
        self.assertNotIn("shell", run.call_args.kwargs)

    def test_known_live_job_remains_recoverable_after_midnight(self):
        from datetime import datetime, timezone
        from unittest.mock import patch
        calls = []
        def fetch(root, day, **kwargs):
            calls.append(day)
            self.raw(day)
            return {"sources": sources.inspect_sources(root, day), "ready": True}
        w = self.worker(fetch=fetch)
        with patch.object(sources, "utc_now", return_value=datetime(2026, 12, 15, 4, tzinfo=timezone.utc)):
            w.enqueue("2026-12-15")
        with patch.object(sources, "utc_now", return_value=datetime(2026, 12, 16, 4, tzinfo=timezone.utc)):
            self.assertEqual(w.enqueue("2026-12-15")["date"], "2026-12-15")
            with self.assertRaises(ValueError):
                w.enqueue("2026-12-14")
            w.control("pause", "2026-12-15", "job")
            w.recover(source_only=True)
            self.assertEqual(calls, [])
            w.control("resume", "2026-12-15", "job")
            w.recover(source_only=True)
            self.assertEqual(calls, ["2026-12-15"])

    def test_enqueue_cannot_replace_a_job_while_date_lock_is_owned(self):
        w = self.worker()
        with jobs.FileLock(w.locks_dir / (DATE + ".lock")):
            with self.assertRaises(jobs.Busy):
                w.enqueue(DATE)
        self.assertFalse((w.jobs_dir / (DATE + ".json")).exists())
        job = w.enqueue(DATE)
        job["report"].update(status="published", revision=7, links_sha256="published-hash")
        w.save(job)
        path = w.jobs_dir / (DATE + ".json")
        before = path.read_bytes()
        with jobs.FileLock(w.locks_dir / (DATE + ".lock")):
            self.assertEqual(w.enqueue(DATE)["report"]["revision"], 7)
        self.assertEqual(path.read_bytes(), before)

    def test_opposing_controls_apply_in_submission_order_not_uuid_order(self):
        w = self.worker()
        w.enqueue(DATE)
        for identity, action, created in (("zzpause", "pause", "2026-12-15T00:00:00Z"),
                                          ("aaresume", "resume", "2026-12-15T00:00:01Z")):
            sources.write_json(w.control_dir / (identity + ".json"), {"schema_version": 1, "id": identity, "date": DATE, "action": action, "target": "job", "created_at": created})
        with jobs.FileLock(w.locks_dir / "worker.lock"):
            w._consume_controls()
        self.assertFalse(w.load(DATE)["paused"])

    def test_interrupted_control_preserves_order_and_equal_timestamp_uses_received_time(self):
        import os
        w = self.worker()
        w.enqueue(DATE)
        rows = (("zzpause", "pause", ".processing", 1000000000), ("aaresume", "resume", ".json", 2000000000))
        for identity, action, suffix, received in rows:
            path = w.control_dir / (identity + suffix)
            sources.write_json(path, {"schema_version": 1, "id": identity, "date": DATE, "action": action, "target": "job", "created_at": "2026-12-15T00:00:00Z"})
            os.utime(path, ns=(received, received))
        with jobs.FileLock(w.locks_dir / "worker.lock"):
            w._consume_controls()
        self.assertFalse(w.load(DATE)["paused"])

class HeldRuntime:
    def ensure(self):
        return False
    def failure(self, kind):
        return None

if __name__ == "__main__":
    unittest.main()
