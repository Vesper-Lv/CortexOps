import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest

CODE = Path(__file__).resolve().parents[1]


def load_script(name, rel_path):
    spec = importlib.util.spec_from_file_location(name, CODE / rel_path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class OptionalSyncAndRunnerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_optional_sync_freezes_grok_x_by_default_and_isolates_failures(self):
        sync = load_script("daily_optional_sync", "scripts/daily-optional-sync.py")
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append(cmd)
            script = Path(cmd[1]).name
            if script == "podwise-sync.py":
                raise subprocess.TimeoutExpired(cmd, 120)
            if script == "models-sync.py":
                return SimpleNamespace(returncode=1, stdout="", stderr="upstream 503")
            return SimpleNamespace(returncode=0, stdout=json.dumps({"status": "ok", "archived": 2}), stderr="")

        report = sync.run_all(code_root=CODE, data_root=self.root, date="2026-12-18", runner=fake_run)
        by_name = {s["name"]: s for s in report["steps"]}
        self.assertEqual(by_name["grok_x"]["status"], "frozen")
        self.assertEqual(by_name["grok_x"]["reason"], "v2_on_demand_only")
        self.assertEqual(by_name["podwise"]["status"], "error")
        self.assertIn("timeout", by_name["podwise"]["error"])
        self.assertEqual(by_name["models"]["status"], "error")
        self.assertEqual(by_name["raw_retention"]["status"], "ok")
        self.assertEqual(len(calls), 3)
        self.assertFalse(any("grok-x-prefetch.py" in str(c[1]) for c in calls))

    def test_optional_sync_allows_explicit_enable_grok_x_override(self):
        sync = load_script("daily_optional_sync", "scripts/daily-optional-sync.py")
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append(cmd)
            script = Path(cmd[1]).name
            if script == "grok-x-prefetch.py":
                return SimpleNamespace(returncode=0, stdout=json.dumps({"status": "skipped", "reason": "missing_key"}), stderr="")
            return SimpleNamespace(returncode=0, stdout=json.dumps({"status": "ok"}), stderr="")

        report = sync.run_all(
            code_root=CODE,
            data_root=self.root,
            date="2026-12-18",
            runner=fake_run,
            enable_grok_x=True,
        )
        by_name = {s["name"]: s for s in report["steps"]}
        self.assertEqual(by_name["grok_x"]["status"], "skipped")
        self.assertEqual(len(calls), 4)

    def test_schedule_supports_agy_bin_and_disables_auto_update_in_plist(self):
        schedule = load_script("daily_schedule", "scripts/daily-schedule.py")
        args = SimpleNamespace(
            code_root=CODE,
            data_root=self.root,
            workbench_root=self.root / "wb",
            database=self.root / "db.sqlite",
            python_bin=Path("/usr/bin/python3"),
            node_bin=Path("/usr/bin/true"),
            codex_bin=Path("/usr/bin/true"),
            agy_bin=Path("/opt/homebrew/bin/agy"),
            provider="antigravity",
            launch_agents=self.root / "LaunchAgents",
        )
        jobs = schedule.build_jobs(args)
        for job in jobs:
            self.assertEqual(job["EnvironmentVariables"]["AGY_CLI_DISABLE_AUTO_UPDATE"], "true")
            self.assertIn("--agy-bin", job["ProgramArguments"])
            self.assertIn("/opt/homebrew/bin/agy", job["ProgramArguments"])
            self.assertIn("--provider", job["ProgramArguments"])
            self.assertIn("antigravity", job["ProgramArguments"])
        cmd = schedule.worker_command(args, "daily")
        self.assertIn("--agy-bin", cmd)
        self.assertIn("/opt/homebrew/bin/agy", cmd)
        self.assertIn("--provider", cmd)
        self.assertIn("antigravity", cmd)

    def test_weekly_and_monthly_shell_runners_default_to_agy_with_auto_update_disabled(self):
        fake_agy = self.root / "fake-agy"
        args_capture = self.root / "captured-args.txt"
        env_capture = self.root / "captured-env.txt"
        fake_agy.write_text(
            "#!/usr/bin/env bash\n"
            f"printf '%s\\n' \"$@\" > {json.dumps(str(args_capture))}\n"
            f"printf '%s' \"${{AGY_CLI_DISABLE_AUTO_UPDATE:-}}\" > {json.dumps(str(env_capture))}\n"
            "echo '{\"status\":\"SUCCESS\",\"response\":\"OK\"}'\n",
            encoding="utf-8",
        )
        fake_agy.chmod(0o755)
        log_file = self.root / "run.log"
        cmd = (
            f"source {json.dumps(str(CODE / 'scripts/lib/codex-automation-common.sh'))} && "
            f"AGY_BIN={json.dumps(str(fake_agy))} AGY_MODEL=gemini-4-neon-high "
            f"run_selected_automation {json.dumps(str(self.root))} 'TEST PROMPT' {json.dumps(str(log_file))} local"
        )
        res = subprocess.run(["bash", "-lc", cmd], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(res.stdout.strip().splitlines()[-1], "0")
        captured_args = args_capture.read_text(encoding="utf-8")
        self.assertIn("--model\ngemini-4-neon-high", captured_args)
        self.assertIn('"permissions":{"allow":["read_file(*)","write_file(*)","edit_file(*)"]}', captured_args)
        self.assertIn("--print=TEST PROMPT", captured_args)
        self.assertEqual(env_capture.read_text(encoding="utf-8"), "true")


if __name__ == "__main__":
    unittest.main()
