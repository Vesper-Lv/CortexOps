#!/usr/bin/env python3
"""Install approved launchd jobs or execute one fixed daily/recovery wake."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
from uuid import uuid4
from zoneinfo import ZoneInfo

_SCRIPTS = Path(__file__).resolve().parent
if str(_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS))
from lib.daily_sources import atomic_write as _atomic_write

LABELS = ("com.cortexops.daily-ai-pm", "com.cortexops.daily-recovery")


def worker_command(args, mode, now=None):
    command = [str(args.python_bin), str(args.code_root / "scripts/daily-jobs.py"),
               "--data-root", str(args.data_root), "--workbench-root", str(args.workbench_root),
               "--database", str(args.database)]
    agy_bin = getattr(args, "agy_bin", None)
    provider = getattr(args, "provider", None)
    if agy_bin:
        command += ["--agy-bin", str(agy_bin)]
    else:
        command += ["--codex-bin", str(args.codex_bin)]
    if provider:
        command += ["--provider", str(provider)]
    if mode == "daily":
        day = (now or datetime.now(timezone.utc)).astimezone(ZoneInfo("Asia/Shanghai")).date().isoformat()
        return command + ["run", "--date", day]
    if mode == "recovery":
        return command + ["recover"]
    raise ValueError("unknown wake mode")


def options(args):
    values = []
    for name in ("code_root", "data_root", "workbench_root", "database", "python_bin", "node_bin", "codex_bin"):
        values += ["--" + name.replace("_", "-"), str(getattr(args, name))]
    if getattr(args, "agy_bin", None):
        values += ["--agy-bin", str(args.agy_bin)]
    if getattr(args, "provider", None):
        values += ["--provider", str(args.provider)]
    return values


def build_jobs(args):
    logs = args.data_root / "state/daily/scheduler-logs"
    cli_dirs = [args.node_bin.parent, args.python_bin.parent, args.codex_bin.parent]
    if getattr(args, "agy_bin", None):
        cli_dirs.append(args.agy_bin.parent)
    search_path = ":".join(dict.fromkeys(str(p) for p in (*cli_dirs, Path("/usr/bin"), Path("/bin"),
                                                       Path("/usr/sbin"), Path("/sbin"))))
    jobs = []
    for label, mode in zip(LABELS, ("daily", "recovery")):
        job = {"Label": label, "ProgramArguments": [str(args.python_bin), str(args.code_root / "scripts/daily-schedule.py"), mode, *options(args)],
               "WorkingDirectory": str(args.code_root), "RunAtLoad": True,
               "EnvironmentVariables": {"TZ": "Asia/Shanghai", "PATH": search_path, "AGY_CLI_DISABLE_AUTO_UPDATE": "true"},
               "StandardOutPath": str(logs / (mode + ".stdout.log")),
               "StandardErrorPath": str(logs / (mode + ".stderr.log"))}
        job.update({"StartCalendarInterval": {"Hour": 9, "Minute": 0}} if mode == "daily" else {"StartInterval": 900})
        jobs.append(job)
    return jobs


def install(args, run=subprocess.run):
    required = [args.code_root / "scripts/daily-jobs.py", args.code_root / "scripts/daily-schedule.py", args.workbench_root / "scripts/import-recovery.ts",
                args.workbench_root / "node_modules/.bin/tsx", args.database, args.python_bin, args.node_bin, args.codex_bin]
    if any(not p.is_absolute() or not p.is_file() for p in required):
        raise ValueError("all code, importer, database and executable paths must exist and be absolute")
    if any(not os.access(p, os.X_OK) for p in (args.python_bin, args.node_bin, args.codex_bin, args.workbench_root / "node_modules/.bin/tsx")):
        raise ValueError("runtime tools must be executable")
    args.launch_agents.mkdir(parents=True, exist_ok=True)
    daily = args.data_root / "state/daily"
    (daily / "scheduler-logs").mkdir(parents=True, exist_ok=True)
    backup = daily / "backups" / ("schedule-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid4().hex[:8])
    backup.mkdir(parents=True)
    domain = "gui/" + str(os.getuid())

    def launch(*arguments, required=True):
        result = run(["/bin/launchctl", *arguments], capture_output=True, text=True, timeout=30)
        if required and result.returncode:
            raise RuntimeError("launchctl " + arguments[0] + " failed")
        return result

    originals, loaded = {}, {}
    marker = daily / "scheduler.json"
    old_marker = marker.read_bytes() if marker.exists() else None
    if old_marker is not None:
        (backup / "scheduler.json").write_bytes(old_marker)
    for label in LABELS:
        file = args.launch_agents / (label + ".plist")
        originals[label] = file.read_bytes() if file.exists() else None
        if originals[label] is not None:
            (backup / file.name).write_bytes(originals[label])
        loaded[label] = launch("print", domain + "/" + label, required=False).returncode == 0
    metadata = {"previous_loaded": loaded, "previous_files": {k: v is not None for k, v in originals.items()}}
    (backup / "rollback.json").write_text(json.dumps(metadata, indent=2) + "\n")
    try:
        for job in build_jobs(args):
            label = job["Label"]
            if loaded[label]:
                launch("bootout", domain + "/" + label)
            file = args.launch_agents / (label + ".plist")
            _atomic_write(file, plistlib.dumps(job), mode=0o600)
            launch("bootstrap", domain, str(file))
            launch("enable", domain + "/" + label)
            launch("print", domain + "/" + label)
        receipt = {"enabled": True, "installed_at": datetime.now(timezone.utc).isoformat(), "labels": list(LABELS),
                   "code_root": str(args.code_root), "workbench_root": str(args.workbench_root),
                   "codex_bin": str(args.codex_bin), "backup_dir": str(backup), "recovery_interval_seconds": 900,
                   "daily_time": "09:00 Asia/Shanghai", "model_confirmation_required": True}
        _atomic_write(marker, (json.dumps(receipt, indent=2) + "\n").encode(), mode=0o600)
        return receipt
    except Exception:
        rollback_errors = []

        def restore_launch(label, operation, *arguments):
            try:
                result = launch(operation, *arguments, required=False)
                if result.returncode and not (operation == "bootout" and result.returncode in (3, 113)):
                    rollback_errors.append(label + ":" + operation)
            except (OSError, subprocess.SubprocessError):
                rollback_errors.append(label + ":" + operation)

        for label in LABELS:
            restore_launch(label, "bootout", domain + "/" + label)
            file = args.launch_agents / (label + ".plist")
            try:
                if originals[label] is None:
                    file.unlink(missing_ok=True)
                else:
                    _atomic_write(file, originals[label], mode=0o600)
                    if loaded[label]:
                        restore_launch(label, "bootstrap", domain, str(file))
                        restore_launch(label, "print", domain + "/" + label)
            except OSError:
                rollback_errors.append(label + ":restore_file")
        if rollback_errors:
            _atomic_write(marker, (json.dumps({"enabled": False, "error": "Previous service restore failed", "restore_service_errors": rollback_errors, "backup_dir": str(backup)}) + "\n").encode(), mode=0o600)
        elif old_marker is None:
            marker.unlink(missing_ok=True)
        else:
            _atomic_write(marker, old_marker, mode=0o600)
        (backup / "rollback-result.json").write_text(json.dumps({"restore_service_errors": rollback_errors}) + "\n")
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("install", "render", "daily", "recovery"))
    for name in ("code-root", "data-root", "workbench-root", "database", "python-bin", "node-bin", "codex-bin"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--agy-bin", type=Path)
    parser.add_argument("--provider", choices=("antigravity", "openai"))
    parser.add_argument("--launch-agents", type=Path, default=Path.home() / "Library/LaunchAgents")
    args = parser.parse_args()
    if args.mode == "render":
        print(json.dumps(build_jobs(args), indent=2))
    elif args.mode == "install":
        print(json.dumps(install(args), indent=2))
    else:
        if args.mode == "daily":
            optional_sync = args.code_root / "scripts/daily-optional-sync.py"
            if optional_sync.is_file():
                day = datetime.now(timezone.utc).astimezone(ZoneInfo("Asia/Shanghai")).date().isoformat()
                try:
                    subprocess.run(
                        [str(args.python_bin), str(optional_sync), "--data-root", str(args.data_root), "--code-root", str(args.code_root), "--date", day],
                        timeout=300,
                    )
                except (OSError, subprocess.SubprocessError) as exc:
                    print("WARN: optional daily sync skipped: " + str(exc), file=sys.stderr)
        return subprocess.run(worker_command(args, args.mode)).returncode
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print("FAIL: " + str(error), file=sys.stderr)
        raise SystemExit(1)
