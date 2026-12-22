"""Shared HTTPS URL checks and curl transport using only the standard library.

Callers keep their own host allow-lists. This module owns credential-free HTTPS
validation, private header/payload files, and curl invocation without redirects.
"""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import tempfile
from urllib.parse import SplitResult, urlsplit


class SourceError(Exception):
    def __init__(self, kind: str, message: str, status: int = 0, retry_after: int | None = None):
        super().__init__(message)
        self.kind = kind
        self.status = status
        self.retry_after = retry_after


class HttpResponse:
    def __init__(self, status, headers, body, url):
        self.status = status
        self.headers = {str(k).lower(): str(v) for k, v in headers.items()}
        self.body = body
        self.url = url
        self.request_url = url


def validate_https_url(
    url: str,
    *,
    allowed_hosts: set[str] | frozenset[str],
    path_prefixes: tuple[str, ...] | None = None,
    forbidden_substrings: tuple[str, ...] = (),
    label: str = "source",
) -> SplitResult:
    parsed = urlsplit(url)
    try:
        port = parsed.port
    except ValueError as exc:
        raise SourceError("redirect", f"invalid {label} URL port") from exc
    if parsed.scheme != "https" or parsed.username or parsed.password or port not in (None, 443):
        raise SourceError("redirect", f"{label} requires credential-free HTTPS")
    if parsed.hostname not in allowed_hosts:
        raise SourceError("redirect", f"untrusted {label} host: {parsed.hostname}")
    if any(token in url for token in forbidden_substrings):
        raise SourceError("contract", f"{label} URL contains a forbidden path")
    if path_prefixes is not None and not any(parsed.path.startswith(prefix) for prefix in path_prefixes):
        raise SourceError("redirect", f"{label} request outside allowed path prefixes")
    return parsed


def curl_request(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    method: str = "GET",
    json_payload: dict | list | None = None,
    connect_timeout: int = 15,
    max_time: int = 60,
    temp_prefix: str = "cortexops-http-",
) -> HttpResponse:
    req_headers = headers or {}
    with tempfile.TemporaryDirectory(prefix=temp_prefix) as name:
        folder = Path(name)
        for key, value in req_headers.items():
            if "\r" in key + value or "\n" in key + value:
                raise SourceError("contract", "invalid request header")
        header_config = folder / "request.conf"
        header_config.write_text(
            "".join("header = " + json.dumps(k + ": " + v) + "\n" for k, v in req_headers.items()),
            encoding="utf-8",
        )
        header_config.chmod(0o600)
        args = [
            "curl",
            "--disable",
            "--compressed",
            "-4",
            "-sS",
            "--connect-timeout",
            str(connect_timeout),
            "--max-time",
            str(max_time),
            "-D",
            str(folder / "headers"),
            "-o",
            str(folder / "body"),
            "-w",
            "%{http_code}",
        ]
        if json_payload is not None:
            payload_file = folder / "payload.json"
            payload_file.write_text(json.dumps(json_payload, ensure_ascii=False), encoding="utf-8")
            payload_file.chmod(0o600)
            args += ["--data-binary", f"@{payload_file}"]
        if method.upper() != "GET":
            args += ["-X", method.upper()]
        args += ["--config", str(header_config), url]
        result = subprocess.run(args, capture_output=True, text=True)
        if result.returncode:
            raise SourceError("transport", f"curl transport failure (exit {result.returncode})")
        try:
            status = int(result.stdout)
        except ValueError as exc:
            raise SourceError("transport", "curl did not return an HTTP status") from exc
        response_headers: dict[str, str] = {}
        for line in (folder / "headers").read_text(errors="replace").splitlines():
            if line.upper().startswith("HTTP/"):
                response_headers = {}
            elif ":" in line:
                key, value = line.split(":", 1)
                response_headers[key.lower().strip()] = value.strip()
        body_path = folder / "body"
        body = body_path.read_bytes() if body_path.exists() else b""
        return HttpResponse(status, response_headers, body, url)
