"""Dual-track X signal collector via xAI Responses API (`x_search`), stdlib only.

Design invariants:
- Track A uses `allowed_x_handles` (<= 20 handles) + tight `from_date`/`to_date`
  window to maximize signal-to-noise and control per-post billing.
- Track B runs a focused Commercialization/GTM/Workflow topic search to capture
  high-signal founder/operator teardowns outside the 20-handle list.
- Produces `evidence_type = "source_api_evidence"` so downstream daily generation
  can trust Grok's cited summaries without trying to scrape X login walls.
- Strictly optional/degradable: missing key or upstream error never crashes.
"""
from __future__ import annotations

from datetime import date as Date, datetime, timedelta
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import tomllib
from urllib.parse import urlsplit, urlunsplit

from . import daily_sources as src
from .podwise_client import _parse_env_file

XAI_ALLOWED_HOSTS = {"api.x.ai"}
XAI_DEFAULT_ENDPOINT = "https://api.x.ai/v1/responses"
DEFAULT_XAI_ENV_PATH = Path.home() / ".cortexops" / "xai.env"
MAX_HANDLES_PER_CALL = 20

SYSTEM_PROMPT = (
    "You are an AI Product Manager & Commercialization research analyst. "
    "Use x_search to find ONLY genuinely substantive, first-hand posts or threads "
    "(product insights, pricing/GTM teardowns, 2B adoption/ROI data, engineering/eval workflows). "
    "Exclude memes, politics, crypto hype, generic '10 AI tools' listicles, and low-content retweets. "
    "Return ONLY a strict JSON object with schema: "
    '{"items":[{"title":"concise Chinese headline","author_handle":"handle without @",'
    '"original_url":"https://x.com/<handle>/status/<id>","published_at":"YYYY-MM-DD",'
    '"summary":"2-3 factual Chinese sentences with concrete numbers/claims",'
    '"commercialization_angle":"1 short Chinese sentence on product/GTM/PM implication or empty string",'
    '"topic_tags":["1-2 short tags"]}]}. '
    "Every item MUST have a real https://x.com/.../status/... URL found via x_search. "
    "If no strong posts exist in the window, return {\"items\":[]}."
)


def load_xai_api_key(env_path: Path | None = None) -> str:
    for key in ("XAI_API_KEY", "GROK_API_KEY"):
        val = (os.environ.get(key) or "").strip()
        if val:
            return val
    path = Path(env_path) if env_path is not None else DEFAULT_XAI_ENV_PATH
    env_vals = _parse_env_file(path)
    for key in ("XAI_API_KEY", "GROK_API_KEY"):
        val = (env_vals.get(key) or "").strip()
        if val:
            return val
    return ""


def checked_xai_url(url: str) -> str:
    parsed = urlsplit(url)
    try:
        port = parsed.port
    except ValueError as exc:
        raise src.SourceError("redirect", "invalid xAI URL port") from exc
    if parsed.scheme != "https" or parsed.username or parsed.password or port not in (None, 443):
        raise src.SourceError("redirect", "xAI requires credential-free HTTPS")
    if parsed.hostname not in XAI_ALLOWED_HOSTS:
        raise src.SourceError("redirect", f"untrusted xAI host: {parsed.hostname}")
    if not parsed.path.startswith("/v1/"):
        raise src.SourceError("redirect", "xAI request outside /v1/")
    return url


def curl_post_json(url: str, headers: dict[str, str], payload: dict) -> src.HttpResponse:
    checked_xai_url(url)
    body_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    with tempfile.TemporaryDirectory(prefix="cortexops-xai-") as name:
        folder = Path(name)
        header_config = folder / "request.conf"
        payload_file = folder / "payload.json"
        payload_file.write_bytes(body_bytes)
        payload_file.chmod(0o600)
        for key, value in headers.items():
            if "\r" in key + value or "\n" in key + value:
                raise src.SourceError("contract", "invalid request header")
        header_config.write_text(
            "".join("header = " + json.dumps(f"{k}: {v}") + "\n" for k, v in headers.items()),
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
            "20",
            "--max-time",
            "90",
            "-X",
            "POST",
            "--data-binary",
            f"@{payload_file}",
            "-D",
            str(folder / "headers"),
            "-o",
            str(folder / "body"),
            "-w",
            "%{http_code}",
            "--config",
            str(header_config),
            url,
        ]
        result = subprocess.run(args, capture_output=True, text=True)
        if result.returncode:
            raise src.SourceError("transport", f"xAI curl transport failure (exit {result.returncode})")
        try:
            status = int(result.stdout)
        except ValueError as exc:
            raise src.SourceError("transport", "xAI curl did not return HTTP status") from exc
        response_headers: dict[str, str] = {}
        for line in (folder / "headers").read_text(errors="replace").splitlines():
            if line.upper().startswith("HTTP/"):
                response_headers = {}
            elif ":" in line:
                k, v = line.split(":", 1)
                response_headers[k.lower().strip()] = v.strip()
        return src.HttpResponse(status, response_headers, (folder / "body").read_bytes(), url)


def normalize_x_url(url: object) -> str | None:
    if not isinstance(url, str) or not url.strip():
        return None
    parsed = urlsplit(url.strip())
    host = (parsed.hostname or "").lower().removeprefix("www.").removeprefix("mobile.")
    if parsed.scheme != "https" or host not in {"x.com", "twitter.com"}:
        return None
    match = re.match(r"^/([A-Za-z0-9_]{1,30})/status/(\d+)", parsed.path)
    if not match:
        return None
    handle, status_id = match.group(1), match.group(2)
    return urlunsplit(("https", "x.com", f"/{handle}/status/{status_id}", "", ""))


def extract_response_text(api_payload: dict) -> str:
    if isinstance(api_payload.get("output_text"), str) and api_payload["output_text"].strip():
        return api_payload["output_text"]
    chunks: list[str] = []
    for item in api_payload.get("output", []) if isinstance(api_payload.get("output"), list) else []:
        if not isinstance(item, dict):
            continue
        if isinstance(item.get("text"), str):
            chunks.append(item["text"])
        for content in item.get("content", []) if isinstance(item.get("content"), list) else []:
            if isinstance(content, dict) and isinstance(content.get("text"), str):
                chunks.append(content["text"])
    return "\n".join(chunks).strip()


def extract_citations(api_payload: dict) -> list[str]:
    urls: list[str] = []
    for c in api_payload.get("citations", []) if isinstance(api_payload.get("citations"), list) else []:
        if isinstance(c, str):
            norm = normalize_x_url(c)
            if norm:
                urls.append(norm)
        elif isinstance(c, dict):
            norm = normalize_x_url(c.get("url"))
            if norm:
                urls.append(norm)
    for item in api_payload.get("output", []) if isinstance(api_payload.get("output"), list) else []:
        if not isinstance(item, dict):
            continue
        for content in item.get("content", []) if isinstance(item.get("content"), list) else []:
            if not isinstance(content, dict):
                continue
            for ann in content.get("annotations", []) if isinstance(content.get("annotations"), list) else []:
                if isinstance(ann, dict):
                    norm = normalize_x_url(ann.get("url"))
                    if norm:
                        urls.append(norm)
    return list(dict.fromkeys(urls))


def parse_items_json(text: str) -> list[dict]:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start == -1 or end == -1 or end < start:
        return []
    try:
        obj = json.loads(cleaned[start : end + 1])
    except ValueError:
        return []
    items = obj.get("items") if isinstance(obj, dict) else None
    if not isinstance(items, list):
        return []
    return [row for row in items if isinstance(row, dict)]


def build_track_a_payload(
    *,
    model: str,
    handles: list[str],
    from_date: str,
    to_date: str,
    max_items: int,
) -> dict:
    clean_handles = [h.lstrip("@").strip() for h in handles if h and h.strip()][:MAX_HANDLES_PER_CALL]
    return {
        "model": model,
        "input": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    f"Search X posts from the allowed curated accounts between {from_date} and {to_date}. "
                    f"Select up to {max_items} highest-signal posts (at most 2 posts per author_handle so "
                    "multiple voices are represented) with concrete AI product, commercialization/GTM, "
                    "enterprise adoption, or engineering/eval takeaways."
                ),
            },
        ],
        "tools": [
            {
                "type": "x_search",
                "allowed_x_handles": clean_handles,
                "from_date": from_date,
                "to_date": to_date,
            }
        ],
    }


def build_track_b_payload(
    *,
    model: str,
    topics: list[str],
    from_date: str,
    to_date: str,
    max_items: int,
) -> dict:
    topic_block = "; ".join(topics)
    return {
        "model": model,
        "input": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    f"Search public X posts between {from_date} and {to_date} for high-signal founder/operator "
                    f"teardowns and real user discussions on: {topic_block}. "
                    f"Select up to {max_items} concrete posts with numbers, pricing/retention insights, or "
                    "reproducible workflow lessons. Ignore spam and generic listicles."
                ),
            },
        ],
        "tools": [
            {
                "type": "x_search",
                "from_date": from_date,
                "to_date": to_date,
            }
        ],
    }


class GrokXClient:
    def __init__(self, api_key: str, transport=None, endpoint: str = XAI_DEFAULT_ENDPOINT):
        self.api_key = api_key
        self.transport = transport or curl_post_json
        self.endpoint = endpoint

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "CortexOps/1.0",
        }

    def query(self, payload: dict) -> dict:
        checked_xai_url(self.endpoint)
        resp = self.transport(self.endpoint, self._headers(), payload)
        if resp.status == 200:
            try:
                data = json.loads(resp.body)
            except (ValueError, UnicodeError) as exc:
                raise src.SourceError("content", "xAI returned invalid JSON", 200) from exc
            if not isinstance(data, dict):
                raise src.SourceError("content", "xAI response must be JSON object", 200)
            return data
        if resp.status == 429:
            raise src.SourceError(
                "rate_limit",
                "xAI HTTP 429 rate limited",
                429,
                src.retry_seconds(resp.headers.get("retry-after")),
            )
        if resp.status in (401, 403):
            raise src.SourceError("access", f"xAI HTTP {resp.status} unauthorized", resp.status)
        kind = "server" if resp.status >= 500 else "contract"
        detail = resp.body.decode("utf-8", errors="replace")[:240]
        raise src.SourceError(kind, f"xAI HTTP {resp.status}: {detail}", resp.status)


def load_grok_config(config_path: str | Path) -> dict:
    return tomllib.loads(Path(config_path).read_text(encoding="utf-8"))


def collect_grok_x(
    data_root: str | Path,
    config_path: str | Path,
    *,
    api_key: str | None = None,
    env_path: Path | None = None,
    client: GrokXClient | None = None,
    reference_date: Date | None = None,
    tracks: set[str] | None = None,
    model_override: str | None = None,
    output_subdir: str = "state/x-radar",
) -> dict:
    """Run configured Grok X dual-track queries and persist normalized + raw evidence."""
    root = Path(data_root)
    out_dir = root / output_subdir
    ref = reference_date or datetime.now(src.SHANGHAI).date()
    day_str = ref.isoformat()

    cfg = load_grok_config(config_path)
    api_cfg = cfg.get("api", {})
    track_a_cfg = cfg.get("track_a_curated_handles", {})
    track_b_cfg = cfg.get("track_b_topic_radar", {})

    endpoint = str(api_cfg.get("base_url", XAI_DEFAULT_ENDPOINT))
    model = model_override or os.environ.get("XAI_MODEL") or str(api_cfg.get("model", "grok-4-1-fast-non-reasoning"))
    lookback_days = int(api_cfg.get("lookback_days", 2))
    max_per_track = int(api_cfg.get("max_items_per_track", 4))
    max_total = int(api_cfg.get("max_total_items", 6))

    from_date = (ref - timedelta(days=lookback_days)).isoformat()
    to_date = ref.isoformat()

    if client is None:
        resolved_key = api_key if api_key is not None else load_xai_api_key(env_path)
    else:
        resolved_key = ""

    if client is None and not resolved_key:
        report = {
            "date": day_str,
            "fetched_at": src.timestamp(),
            "status": "skipped",
            "reason": "missing_xai_api_key",
            "item_count": 0,
            "items": [],
            "errors": [],
        }
        src.write_json(out_dir / f"{day_str}-grok-x-manifest.json", report)
        return report

    api = client or GrokXClient(resolved_key, endpoint=endpoint)
    wanted_tracks = tracks or {"a", "b"}
    raw_tracks: dict[str, dict] = {}
    errors: list[dict] = []
    merged_by_url: dict[str, dict] = {}

    def _ingest_track(track_name: str, payload: dict) -> None:
        try:
            response = api.query(payload)
        except src.SourceError as exc:
            errors.append({"track": track_name, "kind": exc.kind, "error": str(exc)})
            return
        text = extract_response_text(response)
        citations = extract_citations(response)
        raw_items = parse_items_json(text)
        raw_tracks[track_name] = {
            "model": model,
            "citations": citations,
            "server_side_tool_usage": response.get("server_side_tool_usage"),
            "usage": response.get("usage"),
            "raw_text": text,
        }
        for row in raw_items:
            norm_url = normalize_x_url(row.get("original_url"))
            if not norm_url:
                continue
            if norm_url in merged_by_url:
                continue
            handle = str(row.get("author_handle") or "").lstrip("@").strip()
            if not handle:
                handle = urlsplit(norm_url).path.strip("/").split("/")[0]
            summary = str(row.get("summary") or "").strip()
            title = str(row.get("title") or "").strip()
            if not title or not summary:
                continue
            merged_by_url[norm_url] = {
                "id": f"x:{src.digest(norm_url.encode())[:16]}",
                "date": day_str,
                "track": track_name,
                "title": title,
                "author_handle": handle,
                "original_url": norm_url,
                "source_url": norm_url,
                "published_at": row.get("published_at") if isinstance(row.get("published_at"), str) else None,
                "summary": summary,
                "display_summary": summary,
                "commercialization_angle": str(row.get("commercialization_angle") or "").strip(),
                "topic_tags": [str(t).strip() for t in (row.get("topic_tags") or []) if str(t).strip()][:3],
                "cited_in_response": norm_url in citations,
                "source_type": "x_post",
                "source_origin": "primary",
                "source_name": f"X (@{handle})",
                "source_mix_note": "grok_x_supplement",
                "evidence_type": "source_api_evidence",
            }

    if "a" in wanted_tracks and track_a_cfg.get("enabled", True):
        handles = list(track_a_cfg.get("handles", []))
        if handles:
            _ingest_track(
                "track_a_curated_handles",
                build_track_a_payload(
                    model=model,
                    handles=handles,
                    from_date=from_date,
                    to_date=to_date,
                    max_items=max_per_track,
                ),
            )

    if "b" in wanted_tracks and track_b_cfg.get("enabled", True):
        topics = list(track_b_cfg.get("topics", []))
        if topics:
            _ingest_track(
                "track_b_topic_radar",
                build_track_b_payload(
                    model=model,
                    topics=topics,
                    from_date=from_date,
                    to_date=to_date,
                    max_items=max_per_track,
                ),
            )

    items = list(merged_by_url.values())[:max_total]
    raw_doc = {
        "date": day_str,
        "fetched_at": src.timestamp(),
        "model": model,
        "window": {"from_date": from_date, "to_date": to_date},
        "tracks": raw_tracks,
        "items": items,
    }
    raw_bytes = (json.dumps(raw_doc, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    raw_sha = src.digest(raw_bytes)
    for item in items:
        item["raw_sha256"] = raw_sha
    raw_doc["raw_sha256"] = raw_sha
    raw_path = out_dir / f"{day_str}-grok-x-raw.json"
    src.atomic_write(raw_path, (json.dumps(raw_doc, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))

    status = "ok" if (raw_tracks or not errors) else "error"
    manifest = {
        "date": day_str,
        "fetched_at": raw_doc["fetched_at"],
        "status": status,
        "model": model,
        "window": raw_doc["window"],
        "item_count": len(items),
        "raw_path": str(raw_path.relative_to(root)),
        "raw_sha256": raw_sha,
        "errors": errors,
    }
    src.write_json(out_dir / f"{day_str}-grok-x-manifest.json", manifest)
    return {**manifest, "items": items}
