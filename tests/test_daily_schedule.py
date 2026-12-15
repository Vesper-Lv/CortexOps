import importlib.util
import json
from pathlib import Path
import plistlib
import subprocess
import tempfile
from types import SimpleNamespace
import unittest

CODE = Path(__file__).resolve().parents[1]


def module():
    spec = importlib.util.spec_from_file_location("daily_schedule", CODE / "scripts/daily-schedule.py")
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


class ScheduleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.code = self.root / "reviewed code"
        self.web = self.root / "reviewed web"
        self.data = self.root / "data"
        self.agents = self.root / "LaunchAgents"
        for p in (self.code / "scripts", self.web / "scripts", self.web / "node_modules/.bin", self.data, self.agents):
            p.mkdir(parents=True)
        (self.code / "scripts/daily-jobs.py").touch()
        (self.code / "scripts/daily-schedule.py").touch()
        (self.web / "scripts/import-recovery.ts").touch()
        (self.web / "node_modules/.bin/tsx").touch()
        (self.web / "node_modules/.bin/tsx").chmod(0o700)
        self.database = self.root / "existing.db"
        self.database.touch()
        self.args = SimpleNamespace(code_root=self.code, data_root=self.data, workbench_root=self.web,
                                    database=self.database, python_bin=Path("/usr/bin/python3"),
                                    node_bin=Path("/usr/bin/true"), codex_bin=Path("/usr/bin/true"),
                                    launch_agents=self.agents)

    def tearDown(self):
        self.temp.cleanup()

    def test_exact_schedules_fixed_argv_and_no_shell(self):
        jobs = module().build_jobs(self.args)
        daily, recovery = jobs
        self.assertEqual(daily["StartCalendarInterval"], {"Hour": 9, "Minute": 0})
        self.assertEqual(recovery["StartInterval"], 900)
        for job in jobs:
            self.assertTrue(job["RunAtLoad"])
            argv = job["ProgramArguments"]
            self.assertEqual(argv[0], "/usr/bin/python3")
            self.assertNotIn("/bin/bash", argv)
            self.assertIn(str(self.database), argv)
            self.assertIn(str(self.code / "scripts/daily-schedule.py"), argv)
            self.assertEqual(job["EnvironmentVariables"]["TZ"], "Asia/Shanghai")

    def test_daily_date_is_bound_to_shanghai_and_recovery_never_enqueues_history(self):
        from datetime import datetime, timezone
        schedule = module()
        now = datetime(2026, 12, 15, 17, 0, tzinfo=timezone.utc)
        self.assertEqual(schedule.worker_command(self.args, "daily", now)[-3:], ["run", "--date", "2026-12-16"])
        self.assertEqual(schedule.worker_command(self.args, "recovery", now)[-1:], ["recover"])
        self.assertNotIn("backfill", schedule.worker_command(self.args, "recovery", now))

    def test_install_backs_up_existing_config_and_acknowledges_only_verified_services(self):
        schedule = module()
        old = self.agents / "com.cortexops.daily-ai-pm.plist"
        old.write_bytes(plistlib.dumps({"Label": "old"}))
        before = old.read_bytes()
        calls = []
        def run(argv, **kwargs):
            calls.append(argv)
            return SimpleNamespace(returncode=0, stdout="ok", stderr="")
        receipt = schedule.install(self.args, run=run)
        self.assertEqual((Path(receipt["backup_dir"]) / old.name).read_bytes(), before)
        self.assertTrue(receipt["enabled"])
        self.assertEqual(len([c for c in calls if c[1] == "bootstrap"]), 2)
        saved = json.loads((self.data / "state/daily/scheduler.json").read_text())
        self.assertEqual(saved["code_root"], str(self.code))

    def test_bootstrap_failure_restores_old_files_and_does_not_claim_enabled(self):
        schedule = module()
        old = self.agents / "com.cortexops.daily-ai-pm.plist"
        old.write_bytes(plistlib.dumps({"Label": "old"}))
        before = old.read_bytes()
        def run(argv, **kwargs):
            return SimpleNamespace(returncode=1 if argv[1] == "bootstrap" else 0, stdout="", stderr="")
        with self.assertRaisesRegex(RuntimeError, "launchctl"):
            schedule.install(self.args, run=run)
        self.assertEqual(old.read_bytes(), before)
        self.assertFalse((self.agents / "com.cortexops.daily-recovery.plist").exists())
        marker = self.data / "state/daily/scheduler.json"
        self.assertTrue(not marker.exists() or not json.loads(marker.read_text())["enabled"])

    def test_failed_service_restore_does_not_republish_old_enabled_marker(self):
        schedule = module()
        old = self.agents / "com.cortexops.daily-ai-pm.plist"
        old.write_bytes(plistlib.dumps({"Label": "old"}))
        marker = self.data / "state/daily/scheduler.json"
        marker.parent.mkdir(parents=True)
        marker.write_text('{"enabled":true}')
        def run(argv, **kwargs):
            return SimpleNamespace(returncode=1 if argv[1] == "bootstrap" else 0, stdout="", stderr="")
        with self.assertRaises(RuntimeError):
            schedule.install(self.args, run=run)
        self.assertFalse(json.loads(marker.read_text())["enabled"])

    def test_missing_wake_entrypoint_is_rejected_before_launchctl(self):
        schedule = module()
        (self.code / "scripts/daily-schedule.py").unlink()
        def run(*args, **kwargs):
            self.fail("must not mutate launchd for an absent entrypoint")
        with self.assertRaises(ValueError):
            schedule.install(self.args, run=run)

    def test_non_executable_importer_is_rejected_before_launchctl(self):
        schedule = module()
        (self.web / "node_modules/.bin/tsx").chmod(0o600)
        def run(*args, **kwargs):
            self.fail("must not install a worker with a non-executable importer")
        with self.assertRaises(ValueError):
            schedule.install(self.args, run=run)

    def test_rollback_timeout_still_restores_files_and_records_disabled_state(self):
        schedule = module()
        old = self.agents / "com.cortexops.daily-ai-pm.plist"
        old.write_bytes(plistlib.dumps({"Label": "old"}))
        before = old.read_bytes()
        bootouts = 0
        def run(argv, **kwargs):
            nonlocal bootouts
            if argv[1] == "bootout":
                bootouts += 1
                if bootouts > 1:
                    raise subprocess.TimeoutExpired(argv, 30)
            return SimpleNamespace(returncode=1 if argv[1] == "bootstrap" else 0, stdout="", stderr="")
        with self.assertRaises(RuntimeError):
            schedule.install(self.args, run=run)
        self.assertEqual(old.read_bytes(), before)
        self.assertFalse(json.loads((self.data / "state/daily/scheduler.json").read_text())["enabled"])


if __name__ == "__main__":
    unittest.main()
