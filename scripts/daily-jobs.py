#!/usr/bin/env python3
"""Bounded daily recovery CLI. Always name the data root explicitly."""
import argparse
import json
from pathlib import Path
import sys

from lib import daily_sources as src
from lib.daily_jobs import Busy, FileLock, Worker
from lib.daily_runtime import Runtime


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--workbench-root", type=Path)
    parser.add_argument("--database", type=Path)
    parser.add_argument("--codex-bin")
    parser.add_argument("--agy-bin")
    parser.add_argument("--provider", choices=("antigravity", "openai"))
    parser.add_argument("--model", help="explicit model proposal; no automatic substitution")
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("inventory", "backfill", "status"):
        commands.add_parser(name)
    enqueue = commands.add_parser("enqueue")
    enqueue.add_argument("date")
    for name in ("recover", "run"):
        command = commands.add_parser(name)
        command.add_argument("--date", required=name == "run")
        mode = command.add_mutually_exclusive_group()
        mode.add_argument("--source-only", action="store_true")
        mode.add_argument("--report-only", action="store_true")
    control = commands.add_parser("control")
    control.add_argument("action", choices=("retry", "pause", "resume", "model_approve"))
    control.add_argument("--date", required=True)
    control.add_argument("--target", required=True)
    control.add_argument("--fingerprint")
    control.add_argument("--choice", choices=("candidate", "previous", "pause"))
    propose = commands.add_parser("model-propose")
    propose.add_argument("model")
    propose.add_argument("--provider", choices=("antigravity", "openai"), default="antigravity")
    approve = commands.add_parser("model-approve")
    approve.add_argument("--date", required=True)
    approve.add_argument("--fingerprint", required=True)
    approve.add_argument("--choice", choices=("candidate", "previous", "pause"), required=True)
    args = parser.parse_args(argv)
    cli_bin = args.agy_bin if args.agy_bin else args.codex_bin
    runtime = Runtime(args.data_root, cli=cli_bin, model=args.model, provider=args.provider)
    worker = Worker(args.data_root, workbench_root=args.workbench_root, database=args.database, runtime=runtime)
    try:
        if args.command == "inventory":
            result = worker.inventory()
        elif args.command == "status":
            result = worker.status()
        elif args.command == "enqueue":
            result = worker.enqueue(args.date)
        elif args.command == "backfill":
            with FileLock(worker.locks_dir / "worker.lock"):
                result = worker.backfill()
        elif args.command in {"recover", "run"}:
            if args.date:
                src.parse_date(args.date)
                if args.command == "run":
                    worker.enqueue(args.date)
                else:
                    worker.load(args.date)
            result = worker.recover(args.date, source_only=args.source_only, report_only=args.report_only)
            if result.get("busy") and args.date:
                result["skipped"] = [{"date": args.date, "reason": "worker_busy"}]
            dates = [args.date] if args.date else list(dict.fromkeys(
                result.get("processed", []) + [row["date"] for row in result.get("skipped", [])]))
            states = [worker.load(day) for day in dates]
            result["jobs"] = states
            print(json.dumps(result, ensure_ascii=False, indent=2))
            if result.get("busy") and not args.date:
                return 0
            if args.source_only:
                return 0 if all(job["sources"]["aihot"]["status"] == "ok" for job in states) else 1
            return 0 if all(job["report"]["status"] == "published" and job["import"]["status"] == "ok" for job in states) else 1
        elif args.command == "model-propose":
            with FileLock(worker.locks_dir / "worker.lock"):
                result = runtime.propose(args.model, args.provider)
        elif args.command == "model-approve":
            result = worker.control("model_approve", args.date, "runtime", fingerprint=args.fingerprint, choice=args.choice)
        else:
            extra = {key: getattr(args, key) for key in ("fingerprint", "choice") if getattr(args, key) is not None}
            result = worker.control(args.action, args.date, args.target, **extra)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except Busy:
        print(json.dumps({"busy": True}))
        return 1
    except (ValueError, OSError, src.SourceError) as exc:
        print("FAIL: " + str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
