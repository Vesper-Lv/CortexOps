"""Pinned official Codex runtime, durable compatibility incidents and approvals."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from . import daily_sources as src

ENDPOINT = "builtin:openai-official-default"
PROBE = "Reply exactly READY. Do not use tools, network, or write files."


def clean_env():
    # Auth remains available, but endpoint/config overrides cannot redirect it.
    return {k: v for k, v in os.environ.items()
            if k not in {"OPENAI_BASE_URL", "OPENAI_API_BASE", "CHATGPT_BASE_URL", "CODEX_BASE_URL", "CODEX_CONFIG"}
            and not k.startswith("CODEX_CONFIG_")}


def classify_failure(output):
    value = output.lower()
    if any(term in value for term in ("model_not_found", "model_not_in_accessible_catalog", "unsupported model")):
        return "model"
    if any(term in value for term in ("unauthorized", "authentication", "invalid_api_key", "401", "not logged in")):
        return "auth"
    if any(term in value for term in ("quota", "usage limit", "rate_limit", "429", "credits")):
        return "quota"
    return "transport"


def execution_model(config, output):
    """Require the CLI to report one actual, approved model and provider."""
    models = {value.strip() for value in re.findall(r"(?m)^model:[ \t]*(.*)$", output)}
    providers = {value.strip() for value in re.findall(r"(?m)^provider:[ \t]*(.*)$", output)}
    if len(models) != 1 or providers != {"openai"} or config.get("provider") != "openai":
        return None
    model = next(iter(models))
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,150}", model):
        return None
    if config.get("model") and model != config["model"]:
        return None
    return model


def mac_notification(message):
    script = "display notification " + json.dumps(message, ensure_ascii=False) + ' with title "CortexOps"'
    try:
        result = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=15)
        return {"ok": result.returncode == 0, "exit_code": result.returncode}
    except (OSError, subprocess.SubprocessError):
        return {"ok": False, "error": "Mac notification unavailable"}


class Runtime:
    def __init__(self, root, cli=None, model=None, run=None, notify=None):
        self.root = Path(root)
        self.path = self.root / "state/daily/runtime.json"
        self.cli = str(cli or os.environ.get("CODEX_BIN") or ("codex" if shutil.which("codex") else Path.home() / ".local/bin/codex"))
        self.model = model
        self.run = run or subprocess.run
        self.notify = notify or mac_notification

    def read(self):
        return src.read_json(self.path, {"schema_version": 1, "active": None, "candidate": None, "status": "uninitialized"})

    def save(self, state):
        state["updated_at"] = src.timestamp()
        state["active_fingerprint"] = (state.get("active") or {}).get("fingerprint")
        state["candidate_fingerprint"] = (state.get("candidate") or {}).get("fingerprint")
        src.write_json(self.path, state)

    def configuration(self, model=None):
        if model is not None and (not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,150}", model)):
            raise ValueError("invalid explicit model name")
        selected = shutil.which(self.cli) if os.sep not in self.cli else self.cli
        binary = Path(selected).resolve() if selected else None
        identity = {"path": str(binary) if binary else None}
        try:
            if binary is None:
                raise FileNotFoundError("Codex CLI unavailable on PATH")
            stat = binary.stat()
            identity.update(size=stat.st_size, mtime_ns=stat.st_mtime_ns)
        except OSError:
            identity["missing"] = True
        try:
            if binary is None:
                raise FileNotFoundError("Codex CLI unavailable on PATH")
            result = self.run([str(binary), "--version"], capture_output=True, text=True, timeout=15, env=clean_env())
            match = re.search(r"\d+\.\d+\.\d+(?:[-+][\w.]+)?", result.stdout) if result.returncode == 0 else None
            version = match.group(0) if match else "unavailable"
        except (OSError, subprocess.SubprocessError):
            version = "unavailable"
        config = {"model": model, "provider": "openai", "endpoint": ENDPOINT,
                  "cli_version": version, "cli_identity": identity}
        config["fingerprint"] = src.digest(json.dumps(config, sort_keys=True).encode())
        return config

    def arguments(self, config, workspace, sandbox="workspace-write"):
        binary = config["cli_identity"]["path"]
        if binary is None:
            raise FileNotFoundError("Codex CLI unavailable on PATH")
        args = [binary, "exec", "--ignore-user-config", "-C", str(workspace), "--sandbox", sandbox,
                "--ephemeral", "--skip-git-repo-check", "-c", 'model_provider="openai"',
                "-c", 'web_search="disabled"', "-c", "sandbox_workspace_write.network_access=false"]
        if config.get("model"):
            args += ["--model", config["model"]]
        return args + ["-"]

    def _probe(self, config):
        try:
            with tempfile.TemporaryDirectory(prefix="cortexops-model-probe-") as folder:
                marker = Path(folder) / "last-message.txt"
                args = self.arguments(config, folder, "read-only")
                args[-1:-1] = ["--output-last-message", str(marker)]
                result = self.run(args, input=PROBE,
                                  capture_output=True, text=True, timeout=90, env=clean_env())
                output = result.stdout + "\n" + result.stderr
                resolved = execution_model(config, output)
                if result.returncode == 0 and not resolved:
                    return False, "model", None
                if result.returncode == 0 and marker.is_file() and marker.read_text().strip() == "READY" and resolved:
                    return True, None, resolved
            return False, classify_failure(output), resolved
        except (OSError, subprocess.SubprocessError):
            return False, "transport", None

    def _incident(self, state, kind):
        candidate = state.get("candidate") or state.get("active")
        fp = candidate["fingerprint"]
        incident_id = src.digest((fp + ":" + kind).encode())
        incident_path = self.root / "state/daily/runtime-incidents" / (incident_id + ".json")
        saved = src.read_json(incident_path)
        state.update(status="waiting_model_confirmation", message="Daily model runtime requires explicit confirmation (" + kind + ")")
        state["incident"] = saved or {"id": incident_id, "kind": kind, "fingerprint": fp, "created_at": src.timestamp()}
        if saved is None:
            # Persist before side effect: a crash cannot send another notice for this incident.
            state["incident"]["notified_at"] = src.timestamp()
            src.write_json(incident_path, state["incident"])
            self.save(state)
            try:
                notice = self.notify(state["message"])
                state["incident"]["notification"] = notice if isinstance(notice, dict) else {"ok": bool(notice)}
            except Exception:
                state["incident"]["notification"] = {"ok": False, "error": "notification failed"}
            src.write_json(incident_path, state["incident"])
        state["notified_at"] = state["incident"].get("notified_at")
        state["notification"] = state["incident"].get("notification", {"ok": False, "error": "interrupted before notification result"})
        self.save(state)
        return False

    def ensure(self):
        state = self.read()
        selected = state.get("candidate") if state.get("status") != "ready" else state.get("active")
        model = self.model if self.model is not None else (selected or {}).get("model")
        config = self.configuration(model)
        if state.get("status") == "paused" and config["fingerprint"] == (state.get("candidate") or {}).get("fingerprint"):
            return False
        if state.get("status") == "waiting_model_confirmation" and config["fingerprint"] == (state.get("candidate") or {}).get("fingerprint"):
            return False
        active = state.get("active")
        if active and active["fingerprint"] == config["fingerprint"] and state.get("status") == "ready":
            return True
        state["candidate"] = config
        if active:
            return self._incident(state, "configuration_drift")
        # Initial default is an independent read-only probe, never inherited user config.
        # Persist 'probing' first, so a crash is held for confirmation on restart.
        if state.get("status") != "uninitialized":
            return self._incident(state, "interrupted_probe")
        state["status"] = "probing"
        self.save(state)
        ok, kind, resolved = self._probe(config)
        if resolved and not config.get("model"):
            config = self.configuration(resolved)
            state["candidate"] = config
        if not ok:
            return self._incident(state, kind)
        state.update(active=config, candidate=None, status="ready", incident=None, message=None)
        self.save(state)
        return True

    def propose(self, model, provider="openai"):
        if provider != "openai":
            raise ValueError("only the known official openai provider is supported")
        config = self.configuration(model)
        state = self.read()
        state["candidate"] = config
        self._incident(state, "explicit_proposal")
        return self.read()

    def approve(self, fingerprint, choice, request_id=None):
        state = self.read()
        approval = state.get("approval") or {}
        if request_id and all(approval.get(k) == v for k, v in (("request_id", request_id), ("fingerprint", fingerprint), ("choice", choice))):
            if approval.get("outcome") == "probing":
                return self._incident(state, "interrupted_probe")
            return approval.get("outcome") == "ready" and state.get("status") == "ready"
        candidate = state.get("candidate")
        if (state.get("status") not in {"waiting_model_confirmation", "paused"} or not candidate
                or candidate["fingerprint"] != fingerprint):
            raise ValueError("stale or unknown runtime fingerprint")
        observed = self.configuration(candidate.get("model"))
        if observed["fingerprint"] != fingerprint:
            state["candidate"] = observed
            self._incident(state, "configuration_drift")
            raise ValueError("runtime changed since approval was prepared")
        if choice == "pause":
            state.update(status="paused", approval={"fingerprint": fingerprint, "choice": choice, "request_id": request_id, "outcome": "paused", "at": src.timestamp()})
            self.save(state)
            return False
        if choice not in {"candidate", "previous"}:
            raise ValueError("unknown model approval choice")
        if choice == "previous":
            if not state.get("active"):
                raise ValueError("no previous approved model")
            candidate = self.configuration(state["active"].get("model"))
        state.update(candidate=candidate, status="probing", approval={"fingerprint": fingerprint, "choice": choice, "request_id": request_id, "outcome": "probing", "at": src.timestamp()})
        self.save(state)
        ok, kind, resolved = self._probe(candidate)
        if resolved and not candidate.get("model"):
            candidate = self.configuration(resolved)
            state["candidate"] = candidate
        if not ok:
            state["approval"]["outcome"] = "failed"
            return self._incident(state, kind)
        state["approval"]["outcome"] = "ready"
        state.update(active=candidate, candidate=None, status="ready", incident=None, message=None)
        self.model = candidate.get("model")
        self.save(state)
        return True

    def failure(self, kind):
        state = self.read()
        state["candidate"] = state.get("active") or state.get("candidate") or self.configuration(self.model)
        return self._incident(state, kind)
