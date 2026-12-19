"""Pinned AI CLI runtime (Antigravity CLI `agy` + legacy Codex), durable compatibility incidents and approvals."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from . import daily_sources as src

OPENAI_ENDPOINT = "builtin:openai-official-default"
ANTIGRAVITY_ENDPOINT = "builtin:google-antigravity-cli"
ENDPOINT = OPENAI_ENDPOINT
DEFAULT_AGY_MODEL = "gemini-4-neon-medium"
PROVIDERS = {
    "openai": OPENAI_ENDPOINT,
    "antigravity": ANTIGRAVITY_ENDPOINT,
}
PROBE = "Reply exactly READY. Do not use tools, network, or write files."


def clean_env(provider=None):
    # Auth remains available, but endpoint/config overrides cannot redirect it.
    env = {
        k: v
        for k, v in os.environ.items()
        if k not in {
            "OPENAI_BASE_URL",
            "OPENAI_API_BASE",
            "CHATGPT_BASE_URL",
            "CODEX_BASE_URL",
            "CODEX_CONFIG",
            "AGY_BASE_URL",
            "ANTIGRAVITY_BASE_URL",
        }
        and not k.startswith("CODEX_CONFIG_")
    }
    env["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true"
    return env


def classify_failure(output):
    value = output.lower()
    if any(term in value for term in ("model_not_found", "model_not_in_accessible_catalog", "unsupported model", "unknown model:")):
        return "model"
    if any(term in value for term in ("unauthorized", "authentication", "invalid_api_key", "401", "not logged in", "unauthenticated")):
        return "auth"
    if any(term in value for term in ("quota", "usage limit", "rate_limit", "429", "credits", "resource_exhausted")):
        return "quota"
    return "transport"


def _agy_events(output):
    if not isinstance(output, str):
        return []
    try:
        payload = json.loads(output)
    except ValueError:
        events = []
        for line in output.splitlines():
            try:
                payload = json.loads(line)
            except ValueError:
                continue
            if isinstance(payload, dict):
                events.append(payload)
        return events
    return [payload] if isinstance(payload, dict) else []


def parse_agy_json(output):
    """Unwrap the final stream result or a legacy flat JSON status envelope."""
    for payload in reversed(_agy_events(output)):
        if payload.get("event") == "result":
            result = payload.get("result")
            return result if isinstance(result, dict) else None
        if "status" in payload:
            return payload
    return None


def agy_metrics(output):
    """Retain reported token counters and completed stream tool steps."""
    payload = parse_agy_json(output) or {}
    def count(value):
        return value if type(value) is int and value >= 0 else None
    usage = payload.get("usage")
    counters = None
    if isinstance(usage, dict):
        counters = {field: count(usage.get(field)) for field in
                    ("input_tokens", "output_tokens", "thinking_tokens", "cache_read_tokens", "total_tokens")}
        if "cache_read_tokens" not in usage:
            counters["cache_read_tokens"] = count(usage.get("cached_tokens"))
    tool_calls = count(payload.get("tool_calls"))
    if payload.get("tool_calls") is None:
        steps = [event for event in _agy_events(output) if event.get("event") == "step_update"]
        if steps:
            tool_calls = 0
            for event in steps:
                step = event.get("step_update", event)
                if isinstance(step, dict) and step.get("step_type") == "tool" and step.get("state") == "DONE":
                    tool_calls += 1
    return {"usage": counters, "num_turns": count(payload.get("num_turns")), "tool_calls": tool_calls}


def agy_annotations(output):
    """Decode the final CLI envelope, retaining legacy response JSON support."""
    payload = parse_agy_json(output)
    if not payload or payload.get("status") != "SUCCESS":
        raise ValueError("unsuccessful CLI response")
    result = payload.get("structured_output")
    if result is None:
        result = payload.get("response")
    if isinstance(result, str):
        result = json.loads(result)
    if not isinstance(result, dict):
        raise ValueError("annotations must be an object")
    return result


def execution_model(config, output):
    """Require the CLI to report one actual, approved model and provider."""
    provider = config.get("provider")
    if provider == "antigravity":
        payload = parse_agy_json(output)
        if not isinstance(payload, dict) or payload.get("status") != "SUCCESS":
            return None
        model = config.get("model")
        if not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,150}", model):
            return None
        for event in _agy_events(output):
            if event.get("event") == "init":
                init = event.get("init")
                if not isinstance(init, dict) or init.get("model") != model:
                    return None
        return model
    models = {value.strip() for value in re.findall(r"(?m)^model:[ \t]*(.*)$", output)}
    providers = {value.strip() for value in re.findall(r"(?m)^provider:[ \t]*(.*)$", output)}
    if len(models) != 1 or providers != {"openai"} or provider != "openai":
        return None
    model = next(iter(models))
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,150}", model):
        return None
    if config.get("model") and model != config["model"]:
        return None
    return model


def is_minor_cli_update(active, candidate):
    """True when only the CLI version/binary refreshed with identical provider/endpoint/model/path."""
    if not isinstance(active, dict) or not isinstance(candidate, dict):
        return False
    if active.get("provider") != candidate.get("provider"):
        return False
    if active.get("endpoint") != candidate.get("endpoint"):
        return False
    if not active.get("model") or active.get("model") != candidate.get("model"):
        return False
    active_id = active.get("cli_identity") or {}
    cand_id = candidate.get("cli_identity") or {}
    active_path = active_id.get("path")
    cand_path = cand_id.get("path")
    if not active_path or not cand_path:
        return False
    if cand_id.get("missing") or candidate.get("cli_version") == "unavailable":
        return False
    if cand_path == active_path:
        return True
    # Support Homebrew Caskroom versioned target paths when the symlink path stays identical.
    active_link = active_id.get("symlink_path")
    cand_link = cand_id.get("symlink_path")
    cask_prefix = "/opt/homebrew/Caskroom/antigravity-cli/"
    if (
        active.get("provider") == "antigravity"
        and active_link
        and active_link == cand_link
        and active_path.startswith(cask_prefix)
        and cand_path.startswith(cask_prefix)
    ):
        return True
    return False


def mac_notification(message):
    script = "display notification " + json.dumps(message, ensure_ascii=False) + ' with title "CortexOps"'
    try:
        result = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=15)
        return {"ok": result.returncode == 0, "exit_code": result.returncode}
    except (OSError, subprocess.SubprocessError):
        return {"ok": False, "error": "Mac notification unavailable"}


def _detect_provider(cli, provider):
    if provider is not None:
        if provider not in PROVIDERS:
            raise ValueError("unsupported provider: " + str(provider))
        return provider
    env_provider = (os.environ.get("CORTEXOPS_DAILY_PROVIDER") or "").strip().lower()
    if env_provider in PROVIDERS:
        return env_provider
    if cli is not None:
        base = Path(str(cli)).name.lower()
        if "agy" in base or "antigravity" in base:
            return "antigravity"
        if "codex" in base:
            return "openai"
    if os.environ.get("AGY_BIN") or shutil.which("agy") or Path("/opt/homebrew/bin/agy").is_file():
        return "antigravity"
    return "openai"


def _default_cli(provider):
    if provider == "antigravity":
        if os.environ.get("AGY_BIN"):
            return os.environ["AGY_BIN"]
        if shutil.which("agy"):
            return "agy"
        for candidate in (Path("/opt/homebrew/bin/agy"), Path.home() / ".local/bin/agy"):
            if candidate.is_file():
                return str(candidate)
        return "agy"
    return str(os.environ.get("CODEX_BIN") or ("codex" if shutil.which("codex") else Path.home() / ".local/bin/codex"))


class Runtime:
    def __init__(self, root, cli=None, model=None, run=None, notify=None, provider=None, auto_approve_cli_updates=None):
        self.root = Path(root)
        self.path = self.root / "state/daily/runtime.json"
        self.provider = _detect_provider(cli, provider)
        self.cli = str(cli or _default_cli(self.provider))
        if model is None and self.provider == "antigravity":
            self.model = os.environ.get("AGY_MODEL") or DEFAULT_AGY_MODEL
        else:
            self.model = model
        self.run = run or subprocess.run
        self.notify = notify or mac_notification
        self.auto_approve_cli_updates = (
            (self.provider == "antigravity") if auto_approve_cli_updates is None else bool(auto_approve_cli_updates)
        )

    def read(self):
        return src.read_json(self.path, {"schema_version": 1, "active": None, "candidate": None, "status": "uninitialized"})

    def save(self, state):
        state["updated_at"] = src.timestamp()
        state["active_fingerprint"] = (state.get("active") or {}).get("fingerprint")
        state["candidate_fingerprint"] = (state.get("candidate") or {}).get("fingerprint")
        src.write_json(self.path, state)

    def configuration(self, model=None, provider=None):
        active_provider = provider or self.provider
        if active_provider not in PROVIDERS:
            raise ValueError("only known official providers (openai, antigravity) are supported")
        if model is not None and (not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,150}", model)):
            raise ValueError("invalid explicit model name")
        selected = shutil.which(self.cli) if os.sep not in self.cli else self.cli
        binary = Path(selected).resolve() if selected else None
        identity = {"path": str(binary) if binary else None}
        if active_provider == "antigravity" and selected:
            identity["symlink_path"] = str(Path(selected))
        try:
            if binary is None:
                raise FileNotFoundError("CLI unavailable on PATH")
            stat = binary.stat()
            identity.update(size=stat.st_size, mtime_ns=stat.st_mtime_ns)
        except OSError:
            identity["missing"] = True
        try:
            if binary is None:
                raise FileNotFoundError("CLI unavailable on PATH")
            result = self.run([str(binary), "--version"], capture_output=True, text=True, timeout=15, env=clean_env(active_provider))
            match = re.search(r"\d+\.\d+\.\d+(?:[-+][\w.]+)?", result.stdout) if result.returncode == 0 else None
            version = match.group(0) if match else "unavailable"
        except (OSError, subprocess.SubprocessError):
            version = "unavailable"
        config = {
            "model": model,
            "provider": active_provider,
            "endpoint": PROVIDERS[active_provider],
            "cli_version": version,
            "cli_identity": identity,
        }
        config["fingerprint"] = src.digest(json.dumps(config, sort_keys=True).encode())
        return config

    def arguments(self, config, workspace, sandbox="workspace-write", prompt=None, schema_path=None):
        binary = config["cli_identity"]["path"]
        if binary is None:
            raise FileNotFoundError("CLI unavailable on PATH")
        if config.get("provider") == "antigravity":
            allow = [] if sandbox == "read-only" else ["read_file(*)", "write_file(*)"]
            permissions = {"allow": allow}
            if schema_path is not None:
                permissions = {"allow": ["read_file(*)"], "deny": ["write_file(*)", "command(*)", "read_url(*)", "mcp(*)"]}
            settings = json.dumps(
                {"permissions": permissions},
                separators=(",", ":"),
            )
            timeout = "90s" if sandbox == "read-only" else "900s"
            args = [
                binary,
                "--output-format",
                "stream-json" if schema_path is not None else "json",
                "--disable-slash-commands",
                "--no-server",
                "--sandbox",
                "--settings",
                settings,
                "--print-timeout",
                timeout,
            ]
            if config.get("model"):
                args += ["--model", config["model"]]
            if schema_path is not None:
                args += ["--input-format", "stream-json", "--json-schema", str(schema_path)]
            elif prompt is not None:
                args.append("--print=" + prompt)
            return args
        args = [binary, "exec", "--ignore-user-config", "-C", str(workspace), "--sandbox", sandbox,
                "--ephemeral", "--skip-git-repo-check", "-c", 'model_provider="openai"',
                "-c", 'web_search="disabled"', "-c", "sandbox_workspace_write.network_access=false"]
        if config.get("model"):
            args += ["--model", config["model"]]
        return args + ["-"]

    def _probe(self, config):
        try:
            with tempfile.TemporaryDirectory(prefix="cortexops-model-probe-") as folder:
                if config.get("provider") == "antigravity":
                    args = self.arguments(config, folder, "read-only", prompt=PROBE)
                    result = self.run(
                        args,
                        cwd=folder,
                        capture_output=True,
                        text=True,
                        timeout=90,
                        env=clean_env("antigravity"),
                    )
                    output = result.stdout + "\n" + result.stderr
                    payload = parse_agy_json(result.stdout)
                    resolved = execution_model(config, result.stdout)
                    if (
                        result.returncode == 0
                        and isinstance(payload, dict)
                        and payload.get("status") == "SUCCESS"
                        and (payload.get("response") or "").strip() == "READY"
                        and resolved
                    ):
                        return True, None, resolved
                    if result.returncode == 0 and not resolved:
                        return False, "model", None
                    return False, classify_failure(output), resolved
                marker = Path(folder) / "last-message.txt"
                args = self.arguments(config, folder, "read-only")
                args[-1:-1] = ["--output-last-message", str(marker)]
                result = self.run(args, input=PROBE,
                                  capture_output=True, text=True, timeout=90, env=clean_env("openai"))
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
            if self.auto_approve_cli_updates and state.get("status") == "ready" and is_minor_cli_update(active, config):
                state["status"] = "probing"
                self.save(state)
                ok, kind, resolved = self._probe(config)
                if ok:
                    state["approval"] = {
                        "choice": "auto_approved_cli_update",
                        "previous_fingerprint": active["fingerprint"],
                        "fingerprint": config["fingerprint"],
                        "previous_cli_version": active.get("cli_version"),
                        "new_cli_version": config.get("cli_version"),
                        "outcome": "ready",
                        "at": src.timestamp(),
                    }
                    state.update(active=config, candidate=None, status="ready", incident=None, message=None)
                    self.save(state)
                    return True
                return self._incident(state, kind)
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

    def propose(self, model, provider=None):
        target_provider = provider or self.provider
        if target_provider not in PROVIDERS:
            raise ValueError("only the known official openai or antigravity provider is supported")
        config = self.configuration(model, provider=target_provider)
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
        observed = self.configuration(candidate.get("model"), provider=candidate.get("provider"))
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
            candidate = self.configuration(state["active"].get("model"), provider=state["active"].get("provider"))
        state.update(candidate=candidate, status="probing", approval={"fingerprint": fingerprint, "choice": choice, "request_id": request_id, "outcome": "probing", "at": src.timestamp()})
        self.save(state)
        ok, kind, resolved = self._probe(candidate)
        if resolved and not candidate.get("model"):
            candidate = self.configuration(resolved, provider=candidate.get("provider"))
            state["candidate"] = candidate
        if not ok:
            state["approval"]["outcome"] = "failed"
            return self._incident(state, kind)
        state["approval"]["outcome"] = "ready"
        state.update(active=candidate, candidate=None, status="ready", incident=None, message=None)
        self.model = candidate.get("model")
        self.provider = candidate.get("provider") or self.provider
        self.save(state)
        return True

    def failure(self, kind):
        state = self.read()
        state["candidate"] = state.get("active") or state.get("candidate") or self.configuration(self.model)
        return self._incident(state, kind)
