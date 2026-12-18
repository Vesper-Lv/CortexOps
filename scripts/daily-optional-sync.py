#!/usr/bin/env python3
"""Fault-isolated runner for optional v1.1 auxiliary sync jobs.

Runs Podwise podcast sync, OpenRouter+LiteLLM model monitor sync, and 30d/1y
raw archival. Grok X daily batch prefetch is frozen by default (ADR-009:
AIhot covers daily X discovery; Grok X is reserved for V2 on-demand deep
sentiment validation in Candidate Pools) unless explicitly opted in via
``--enable-grok-x``. Every task is strictly optional and fault-isolated
(ADR-007): missing credentials, timeouts, or upstream failures are recorded
in JSON output and never block AIhot daily generation.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import sys
from zoneinfo import ZoneInfo

SHANGHAI = ZoneInfo("Asia/Shanghai")


def _today_shanghai() -> str:
    return datetime.now(timezone.utc).astimezone(SHANGHAI).date().isoformat()


def run_step(name: str, cmd: list[str], *, timeout: int = 120, runner=subprocess.run) -> dict:
    try:
        result = runner(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return {"name": name, "status": "error", "error": f"timeout after {timeout}s"}
    except OSError as exc:
        return {"name": name, "status": "error", "error": str(exc)}
    payload = None
    for line in reversed(result.stdout.splitlines()):
        stripped = line.strip()
        if stripped.startswith("{") and stripped.endswith("}"):
            try:
                payload = json.loads(stripped)
                break
            except ValueError:
                pass
    if payload is None and result.stdout.strip().startswith("{"):
        try:
            payload = json.loads(result.stdout)
        except ValueError:
            payload = None
    if result.returncode == 0:
        status = payload.get("status", "ok") if isinstance(payload, dict) else "ok"
        return {"name": name, "status": status, "returncode": 0, "summary": payload}
    return {
        "name": name,
        "status": "error",
        "returncode": result.returncode,
        "error": (result.stderr or result.stdout).strip()[:400],
    }


def run_all(
    *,
    code_root: Path,
    data_root: Path,
    date: str,
    python_bin: str = sys.executable,
    runner=subprocess.run,
    include_archive: bool = True,
    enable_grok_x: bool = False,
) -> dict:
    results = []
    steps_spec = []
    if enable_grok_x:
        steps_spec.append(
            (
                "grok_x",
                [python_bin, str(code_root / "scripts/grok-x-prefetch.py"), "--data-root", str(data_root), "--date", date],
                120,
            )
        )
    else:
        results.append({"name": "grok_x", "status": "frozen", "reason": "v2_on_demand_only"})
    steps_spec.extend(
        [
            (
                "podwise",
                [python_bin, str(code_root / "scripts/podwise-sync.py"), "--data-root", str(data_root)],
                120,
            ),
            (
                "models",
                [python_bin, str(code_root / "scripts/models-sync.py"), "--data-root", str(data_root)],
                120,
            ),
        ]
    )
    if include_archive:
        steps_spec.append(
            (
                "raw_retention",
                [python_bin, str(code_root / "scripts/archive-daily-raw.py"), "--data-root", str(data_root)],
                60,
            )
        )
    for name, cmd, timeout in steps_spec:
        script_path = Path(cmd[1])
        if not script_path.is_file():
            results.append({"name": name, "status": "skipped", "reason": "script_missing"})
            continue
        results.append(run_step(name, cmd, timeout=timeout, runner=runner))
    return {
        "date": date,
        "ran_at": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "steps": results,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--code-root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--date", default=_today_shanghai())
    parser.add_argument("--skip-archive", action="store_true")
    parser.add_argument(
        "--enable-grok-x",
        action="store_true",
        help="Explicitly run frozen Grok X prefetch for manual debugging (disabled by default per ADR-009).",
    )
    args = parser.parse_args(argv)
    report = run_all(
        code_root=args.code_root.resolve(),
        data_root=args.data_root.resolve(),
        date=args.date,
        include_archive=not args.skip_archive,
        enable_grok_x=args.enable_grok_x,
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
