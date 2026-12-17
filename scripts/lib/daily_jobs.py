"""Persistent bounded daily recovery. This worker is the only job-state writer."""
from __future__ import annotations

from datetime import timedelta
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import uuid

from . import daily_sources as src
from . import daily_evidence as ev

FIRST = src.parse_date("2026-11-30")
LAST = src.parse_date("2026-12-13")
TARGETS = {"retry": {"job", "sources", "aihot", "github", "arxiv", "report", "import"},
           "pause": {"job"}, "resume": {"job"}, "model_approve": {"runtime"}}


class Busy(Exception):
    pass


class FileLock:
    """Kernel locks release on process death; stale metadata never blocks restart."""
    def __init__(self, path):
        self.path = Path(path)
        self.stream = None

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.stream = self.path.open("a+")
        try:
            fcntl.flock(self.stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            self.stream.close()
            raise Busy(str(self.path)) from exc
        self.stream.seek(0)
        self.stream.truncate()
        self.stream.write(json.dumps({"pid": os.getpid(), "started_at": src.timestamp()}))
        self.stream.flush()
        return self

    def __exit__(self, *_):
        fcntl.flock(self.stream.fileno(), fcntl.LOCK_UN)
        self.stream.close()
        # Never unlink: deleting a locked inode allows a competing lock file.


def allowed_date(day):
    parsed = src.parse_date(day)
    today = src.utc_now().astimezone(src.SHANGHAI).date()
    if not FIRST <= parsed <= LAST and parsed != today:
        raise ValueError("only 2026-11-30..2026-12-13 or the current Shanghai date is allowed")
    return parsed


def due(state):
    value = state.get("next_retry_at")
    return not value or src.parse_time(value) <= src.utc_now()


def fingerprint(states):
    payload = {name: {"status": s["status"], "sha256": s.get("sha256")} for name, s in sorted(states.items())}
    return src.digest(json.dumps(payload, sort_keys=True).encode())


def retry_failure(state, error):
    attempts = state.get("attempts", 0)
    state.update(status="failed", error=error,
                 next_retry_at=src.timestamp(src.utc_now() + timedelta(seconds=min(14400, 60 * 2 ** min(attempts, 8)))))


class Worker:
    def __init__(self, data_root, code_root=None, workbench_root=None, database=None,
                 fetch=None, runtime=None, generator=None, importer=None, evidence_collector=None):
        self.root = Path(data_root).resolve()
        self.code = Path(code_root or Path(__file__).resolve().parents[2]).resolve()
        self.workbench = Path(workbench_root).resolve() if workbench_root else None
        self.database = Path(database).resolve() if database else None
        self.daily = self.root / "state/daily"
        self.jobs_dir = self.daily / "jobs"
        self.control_dir = self.daily / "control"
        self.locks_dir = self.daily / "locks"
        self.fetch = fetch or src.prefetch
        self.evidence_collector = evidence_collector or ev.collect
        if runtime is None:
            from .daily_runtime import Runtime
            runtime = Runtime(self.root)
        self.runtime = runtime
        self.generator = generator
        self.importer = importer or self._invoke_importer

    def load(self, day):
        src.parse_date(day)
        job = src.read_json(self.jobs_dir / (day + ".json"))
        if not isinstance(job, dict) or job.get("date") != day or job.get("schema_version") != 1:
            raise ValueError("unknown or invalid daily job")
        return job

    def save(self, job):
        job["updated_at"] = src.timestamp()
        src.write_json(self.jobs_dir / (job["date"] + ".json"), job)

    def enqueue(self, day):
        src.parse_date(day)
        path = self.jobs_dir / (day + ".json")
        if path.exists():
            return self.load(day)
        parsed = allowed_date(day)
        with FileLock(self.locks_dir / (day + ".lock")):
            if path.exists():
                return self.load(day)
            job = {"schema_version": 1, "date": day,
                   "data_mode": "live" if parsed == src.utc_now().astimezone(src.SHANGHAI).date() else "historical_reconstruction",
                   "sources": src.inspect_sources(self.root, day), "report": {"status": "pending", "attempts": 0},
                   "import": {"status": "pending", "attempts": 0}, "paused": False}
            self.save(job)
            return job

    def backfill(self):
        return [self.enqueue((FIRST + timedelta(days=i)).isoformat()) for i in range((LAST - FIRST).days + 1)]

    def inventory(self):
        days = [(FIRST + timedelta(days=i)).isoformat() for i in range((LAST - FIRST).days + 1)]
        return [{"date": day, "sources": src.inspect_sources(self.root, day),
                 "job": src.read_json(self.jobs_dir / (day + ".json"))} for day in days]

    def status(self):
        return {"jobs": [self.load(p.stem) for p in sorted(self.jobs_dir.glob("*.json"))],
                "runtime": src.read_json(self.daily / "runtime.json"),
                "control_results": [src.read_json(p) for p in sorted((self.daily / "control-results").glob("*.json"))[-20:]]}

    def validate_control(self, request):
        if not isinstance(request, dict) or request.get("schema_version") != 1:
            raise ValueError("invalid control schema")
        if set(request) - {"schema_version", "id", "action", "date", "target", "fingerprint", "choice", "created_at"}:
            raise ValueError("unknown control fields")
        if not isinstance(request.get("id"), str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", request["id"]):
            raise ValueError("invalid control id")
        if "created_at" in request:
            try:
                created = src.parse_time(request["created_at"])
                if created.tzinfo is None:
                    raise ValueError("control timestamp needs timezone")
            except (ValueError, TypeError) as exc:
                raise ValueError("invalid control timestamp") from exc
        action, day, target = (request.get(k) for k in ("action", "date", "target"))
        if action not in TARGETS or target not in TARGETS[action]:
            raise ValueError("invalid action/target")
        self.load(day)
        if action == "model_approve":
            if request.get("choice") not in {"candidate", "previous", "pause"} or not re.fullmatch(r"[a-f0-9]{64}", str(request.get("fingerprint", ""))):
                raise ValueError("model approval requires exact fingerprint and choice")
        elif "fingerprint" in request or "choice" in request:
            raise ValueError("model fields require model_approve")

    def control(self, action, day, target, **extra):
        request = {"schema_version": 1, "id": uuid.uuid4().hex, "action": action,
                   "date": day, "target": target, "created_at": src.timestamp(), **extra}
        self.validate_control(request)
        src.write_json(self.control_dir / (request["id"] + ".json"), request)
        return request

    def _consume_controls(self):
        paths = list(self.control_dir.glob("*.processing")) + list(self.control_dir.glob("*.json"))
        def order(path):
            received = path.stat().st_mtime_ns
            request = src.read_json(path, {}) if path.stat().st_size <= 16384 else {}
            try:
                created = src.parse_time(request.get("created_at"))
                if created.tzinfo is None:
                    raise ValueError("missing timezone")
                submitted = created.timestamp()
            except (ValueError, TypeError, AttributeError):
                submitted = received / 1_000_000_000
            # rename to .processing preserves mtime, including after a crash.
            return submitted, received, path.stem
        paths.sort(key=order)
        for path in paths:
            result_path = self.daily / "control-results" / (path.stem + ".json")
            if result_path.exists():
                path.unlink()
                continue
            processing = path.with_suffix(".processing")
            if path != processing:
                os.replace(path, processing)
            result = {"id": path.stem, "processed_at": src.timestamp()}
            try:
                if processing.stat().st_size > 16384:
                    raise ValueError("control too large")
                request = json.loads(processing.read_bytes())
                self.validate_control(request)
                if request["id"] != path.stem:
                    raise ValueError("control id must match filename")
                self._apply_control(request)
                result["status"] = "ok"
            except (ValueError, OSError, TypeError) as exc:
                result.update(status="rejected", error=str(exc))
            src.write_json(result_path, result)
            processing.unlink()

    def _apply_control(self, request):
        day, action, target = (request[k] for k in ("date", "action", "target"))
        job = self.load(day)
        if action == "model_approve":
            self.runtime.approve(request["fingerprint"], request["choice"], request_id=request["id"])
        elif action in {"pause", "resume"}:
            job["paused"] = action == "pause"
        else:
            if target == "job":
                job["retry_failed_evidence"] = True
            if target in {"job", "sources", *src.NAMES}:
                manifest_path = self.daily / "active" / (day + "-ingest-manifest.json")
                manifest = src.read_json(manifest_path, {"date": day, "sources": {}})
                for name in src.NAMES:
                    if target in {"job", "sources", name} and job["sources"][name]["status"] != "ok":
                        for container in (job["sources"], manifest.setdefault("sources", {})):
                            container.setdefault(name, {}).update(status="pending", next_retry_at=None, error=None)
                src.write_json(manifest_path, manifest)
            for name in ("report", "import"):
                if target in {"job", name}:
                    job[name].update(status="pending", next_retry_at=None, error=None)
        self.save(job)

    def recover(self, day=None, source_only=False, report_only=False):
        if source_only and report_only:
            raise ValueError("source-only and report-only conflict")
        try:
            with FileLock(self.locks_dir / "worker.lock"):
                processed = []
                skipped = []
                attempted = set()
                while True:
                    self._consume_controls()
                    paths = [self.jobs_dir / (day + ".json")] if day else list(self.jobs_dir.glob("*.json"))
                    paths = [path for path in paths if path.stem not in attempted]
                    if not paths:
                        break
                    today = src.utc_now().astimezone(src.SHANGHAI).date().isoformat()
                    path = min(paths, key=lambda p: (p.stem != today, p.stem))
                    attempted.add(path.stem)
                    try:
                        with FileLock(self.locks_dir / (path.stem + ".lock")):
                            job = self.load(path.stem)
                            if job["paused"]:
                                skipped.append({"date": job["date"], "reason": "paused"})
                            else:
                                self._recover_job(job, source_only, report_only)
                                processed.append(job["date"])
                    except Busy:
                        skipped.append({"date": path.stem, "reason": "locked"})
                return {"processed": processed, "skipped": skipped}
        except Busy:
            return {"busy": True}

    def _recover_job(self, job, source_only, report_only):
        day = job["date"]
        job["sources"] = src.inspect_sources(self.root, day)
        if not report_only and any(s["status"] != "ok" and s["status"] != "blocked" and due(s) for s in job["sources"].values()):
            manifest = self.fetch(self.root, day, code_root=self.code)
            job["sources"] = manifest["sources"]
            job["data_mode"] = manifest.get("data_mode", job["data_mode"])
        self.save(job)
        if source_only:
            return
        try:
            states = src.verify(self.root, day)
            if not report_only:
                options = {"retry_failed": True} if job.get("retry_failed_evidence") else {}
                self.evidence_collector(self.root, day, **options)
            evidence_fingerprint = ev.fingerprint(self.root, day)
            if not report_only and job.pop("retry_failed_evidence", False):
                self.save(job)
        except (ValueError, src.SourceError, OSError):
            job["report"].update(status="failed" if report_only else "pending", error="verified sources and intact evidence required")
            self.save(job)
            return
        self._consume_controls()
        job = self.load(day)
        if job["paused"]:
            return
        current = fingerprint(states)
        report = job["report"]
        if report.get("source_fingerprint") == current and report.get("evidence_fingerprint") == evidence_fingerprint and self._published_valid(job):
            self._import(job)
            return
        if report.get("status") == "failed" and not due(report):
            return
        if not self.runtime.ensure():
            report.update(status="waiting_model_confirmation", error="daily runtime requires model confirmation")
            self.save(job)
            return
        report.update(status="running", attempts=report.get("attempts", 0) + 1, error=None, next_retry_at=None)
        self.save(job)
        try:
            if self.generator is None:
                from .daily_generation import generate
                generate(self, job, states, current)
            else:
                self.generator(self, job, states, current)
        except Exception as exc:
            # Runtime diagnostics are deliberately categorical, never echo CLI/config credentials.
            report = job["report"]
            kind = getattr(exc, "kind", "generation")
            if kind in {"model", "auth", "quota"}:
                self.runtime.failure(kind)
                report.update(status="waiting_model_confirmation", error="runtime " + kind + " failure")
            else:
                retry_failure(report, "generation failed: " + kind)
            self.save(job)
            return
        if self._published_valid(job):
            self._import(job)

    def prepare_publication(self, job, config):
        # A model step is non-preemptive; controls take effect before live writes.
        self._consume_controls()
        latest = self.load(job["date"])
        job.clear()
        job.update(latest)
        report = job["report"]
        if job["paused"]:
            report.update(status="pending", error="paused before publication")
        elif not self.runtime.ensure():
            report.update(status="waiting_model_confirmation", error="daily runtime requires model confirmation")
        elif self.runtime.read().get("active") != config:
            report.update(status="pending", error="approved runtime changed during generation")
        else:
            return True
        self.save(job)
        return False

    def _published_valid(self, job):
        report = job["report"]
        if report.get("status") != "published":
            return False
        for suffix, field in (("links.jsonl", "links_sha256"), ("report.md", "report_sha256")):
            path = self.daily / "active" / (job["date"] + "-" + suffix)
            if not path.is_file() or src.digest(path.read_bytes()) != report.get(field):
                return False
        return True

    def _invoke_importer(self, job):
        if self.workbench is None:
            raise ValueError("workbench root is not configured")
        script = self.workbench / "scripts/import-recovery.ts"
        executable = self.workbench / "node_modules/.bin/tsx"
        if not script.is_file() or not executable.is_file():
            raise ValueError("workbench recovery importer is unavailable")
        args = [str(executable), str(script), "--data-root", str(self.root), "--date", job["date"]]
        if self.database:
            args += ["--database", str(self.database)]
        result = subprocess.run(args, cwd=self.workbench, capture_output=True, text=True, timeout=300)
        if result.returncode:
            raise ValueError("workbench importer failed")
        try:
            return json.loads(result.stdout)
        except ValueError as exc:
            raise ValueError("workbench importer returned no JSON receipt") from exc

    def _import(self, job):
        state = job["import"]
        report = job["report"]
        if state.get("status") == "ok" and state.get("revision") == report.get("revision"):
            return
        if not due(state):
            return
        state["attempts"] = state.get("attempts", 0) + 1
        try:
            receipt = self.importer(job)
            if (not isinstance(receipt, dict) or receipt.get("date") != job["date"]
                    or any(receipt.get(key) != report.get(key) for key in ("revision", "links_sha256", "report_sha256"))
                    or receipt.get("errors") not in (0, []) or not isinstance(receipt.get("importedSignals"), int)
                    or receipt["importedSignals"] < 1):
                raise ValueError("import receipt does not acknowledge the published revision")
            state.update(status="ok", imported_at=src.timestamp(), error=None, next_retry_at=None,
                         revision=report["revision"], receipt=receipt)
        except (ValueError, OSError, subprocess.SubprocessError):
            retry_failure(state, "importer unavailable, failed, or receipt did not match publication")
        self.save(job)
