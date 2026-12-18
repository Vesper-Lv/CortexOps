"""Standalone Podwise Open API v1 client and podcast feed sync (stdlib only).

Design invariants:
- Independent stream under `state/podcasts/` so weekly podcasts never crowd daily
  8-10 shortlist slots or touch Codex's `state/daily/active/` artifacts.
- Optional / fault-isolated: missing token or single-show upstream error never
  crashes the sync pass.
- Never auto-triggers paid `/process` jobs; skips unprocessed episodes by default.
- Never passes Bearer tokens on CLI argv (uses private 0o600 curl config file).
"""
from __future__ import annotations

from datetime import date as Date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import subprocess
import tempfile
import tomllib
from urllib.parse import urlencode, urlsplit

from . import daily_sources as src

PODWISE_BASE_URL = "https://app.podwise.ai/api/open/v1"
PODWISE_ALLOWED_HOSTS = {"app.podwise.ai"}
DEFAULT_ENV_PATH = Path.home() / ".cortexops" / "podwise.env"


def _parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    try:
        if not path.is_file():
            return values
        content = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return values
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export "):].strip()
        if "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key:
            values[key] = val
    return values


def load_podwise_token(env_path: Path | None = None) -> str:
    for key in ("PODWISE_API_TOKEN", "PODWISE_TOKEN"):
        val = (os.environ.get(key) or "").strip()
        if val:
            return val
    path = Path(env_path) if env_path is not None else DEFAULT_ENV_PATH
    env_vals = _parse_env_file(path)
    for key in ("PODWISE_API_TOKEN", "PODWISE_TOKEN"):
        val = (env_vals.get(key) or "").strip()
        if val:
            return val
    return ""


def checked_podwise_url(url: str) -> str:
    parsed = urlsplit(url)
    try:
        port = parsed.port
    except ValueError as exc:
        raise src.SourceError("redirect", "invalid Podwise URL port") from exc
    if parsed.scheme != "https" or parsed.username or parsed.password or port not in (None, 443):
        raise src.SourceError("redirect", "Podwise requires credential-free HTTPS")
    if parsed.hostname not in PODWISE_ALLOWED_HOSTS:
        raise src.SourceError("redirect", f"untrusted Podwise host: {parsed.hostname}")
    if not parsed.path.startswith("/api/open/v1/"):
        raise src.SourceError("redirect", "Podwise request outside /api/open/v1/")
    return url


def curl_get(url: str, headers: dict[str, str]) -> src.HttpResponse:
    checked_podwise_url(url)
    with tempfile.TemporaryDirectory(prefix="cortexops-podwise-") as name:
        folder = Path(name)
        header_config = folder / "request.conf"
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
            "15",
            "--max-time",
            "45",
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
            raise src.SourceError("transport", f"podwise curl transport failure (exit {result.returncode})")
        try:
            status = int(result.stdout)
        except ValueError as exc:
            raise src.SourceError("transport", "podwise curl did not return HTTP status") from exc
        response_headers: dict[str, str] = {}
        for line in (folder / "headers").read_text(errors="replace").splitlines():
            if line.upper().startswith("HTTP/"):
                response_headers = {}
            elif ":" in line:
                k, v = line.split(":", 1)
                response_headers[k.lower().strip()] = v.strip()
        return src.HttpResponse(status, response_headers, (folder / "body").read_bytes(), url)


def _unwrap_list(payload: object, *keys: str) -> list[dict]:
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if not isinstance(payload, dict):
        return []
    for key in ("result", *keys, "data"):
        val = payload.get(key)
        if isinstance(val, list):
            return [item for item in val if isinstance(item, dict)]
        if isinstance(val, dict):
            nested = _unwrap_list(val, *keys, "list", "items", "results")
            if nested:
                return nested
    return []


def _unwrap_dict(payload: object) -> dict:
    if not isinstance(payload, dict):
        return {}
    for key in ("result", "data"):
        val = payload.get(key)
        if isinstance(val, dict):
            return val
    return payload


def _parse_iso_dt(value: object) -> datetime | None:
    if isinstance(value, (int, float)):
        ts = float(value)
        if ts > 1e12:
            ts /= 1000.0
        return datetime.fromtimestamp(ts, tz=timezone.utc)
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


class PodwiseClient:
    def __init__(self, token: str, transport=None, base_url: str = PODWISE_BASE_URL):
        self.token = token
        self.transport = transport or curl_get
        self.base_url = base_url.rstrip("/")

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.token}",
            "Accept": "application/json",
            "User-Agent": "CortexOps/1.0",
        }

    def _get_json(self, path: str, params: dict[str, str] | None = None) -> dict | list:
        url = f"{self.base_url}/{path.lstrip('/')}"
        if params:
            url += "?" + urlencode(params)
        checked_podwise_url(url)
        resp = self.transport(url, self._headers())
        if resp.status == 200:
            try:
                return json.loads(resp.body)
            except (ValueError, UnicodeError) as exc:
                raise src.SourceError("content", "Podwise returned invalid JSON", 200) from exc
        if resp.status == 429:
            raise src.SourceError(
                "rate_limit",
                "Podwise HTTP 429 rate limited",
                429,
                src.retry_seconds(resp.headers.get("retry-after")),
            )
        if resp.status in (401, 403):
            raise src.SourceError("access", f"Podwise HTTP {resp.status} unauthorized", resp.status)
        if resp.status == 404:
            raise src.SourceError("not_found", f"Podwise HTTP 404 for {path}", 404)
        kind = "server" if resp.status >= 500 else "contract"
        raise src.SourceError(kind, f"Podwise HTTP {resp.status}", resp.status)

    def search_podcasts(self, query: str) -> list[dict]:
        for path, param_key in (
            ("podcasts/search", "q"),
            ("discovery/podcasts/search", "q"),
        ):
            try:
                payload = self._get_json(path, {param_key: query})
                return _unwrap_list(payload, "podcasts", "shows", "items", "results")
            except src.SourceError as exc:
                if exc.kind == "not_found":
                    continue
                raise
        return []

    def list_podcast_episodes(self, podcast_id: str, limit: int = 5) -> list[dict]:
        for path in (
            f"podcasts/{podcast_id}/episodes",
            f"discovery/podcasts/{podcast_id}/episodes",
        ):
            try:
                payload = self._get_json(path, {"limit": str(limit)})
                return _unwrap_list(payload, "episodes", "items", "results")
            except src.SourceError as exc:
                if exc.kind == "not_found":
                    continue
                raise
        return []

    def get_episode_info(self, seq: str | int) -> dict:
        payload = self._get_json(f"episodes/{seq}")
        return _unwrap_dict(payload)

    def get_episode_summary(self, seq: str | int, language: str = "zh") -> dict | None:
        try:
            payload = self._get_json(f"episodes/{seq}/summary")
            return _unwrap_dict(payload)
        except src.SourceError as exc:
            if exc.kind == "not_found":
                return None
            raise


def is_episode_processed(episode: dict) -> bool:
    for flag in ("transcribed", "processed", "hasSummary", "has_summary", "summarized"):
        if flag in episode:
            return bool(episode[flag])
    status = str(
        episode.get("status")
        or episode.get("processStatus")
        or episode.get("process_status")
        or ""
    ).strip().lower()
    if status in {"processed", "done", "completed", "ready", "success", "finished"}:
        return True
    if status in {"unprocessed", "pending", "processing", "queued", "failed", "none"}:
        return False
    return bool(episode.get("summary"))


def extract_summary_fields(summary_payload: dict | None) -> dict:
    if not isinstance(summary_payload, dict) or not summary_payload:
        return {"overview": "", "key_takeaways": [], "chapters": [], "quotes": []}

    overview = ""
    for key in ("overview", "summary", "abstract", "tldr", "executive_summary", "content"):
        val = summary_payload.get(key)
        if isinstance(val, str) and val.strip():
            overview = val.strip()
            break

    takeaways: list[str] = []
    for key in ("key_takeaways", "keyTakeaways", "takeaways", "highlights", "key_points", "bullets"):
        val = summary_payload.get(key)
        if isinstance(val, list):
            for entry in val:
                if isinstance(entry, str) and entry.strip():
                    takeaways.append(entry.strip())
                elif isinstance(entry, dict):
                    txt = entry.get("text") or entry.get("content") or entry.get("title") or ""
                    if isinstance(txt, str) and txt.strip():
                        takeaways.append(txt.strip())
            if takeaways:
                break

    chapters: list[dict] = []
    raw_chapters = summary_payload.get("chapters") or summary_payload.get("outlines") or []
    if isinstance(raw_chapters, list):
        for ch in raw_chapters:
            if isinstance(ch, dict):
                chapters.append(
                    {
                        "timestamp": str(ch.get("timestamp") or ch.get("start") or ch.get("time") or ""),
                        "title": str(ch.get("title") or ch.get("headline") or "").strip(),
                        "summary": str(ch.get("summary") or ch.get("content") or "").strip(),
                    }
                )

    quotes: list[str] = []
    raw_quotes = (
        summary_payload.get("quotes")
        or summary_payload.get("notable_quotes")
        or summary_payload.get("highlights")
        or []
    )
    if isinstance(raw_quotes, list):
        for q in raw_quotes:
            if isinstance(q, str) and q.strip():
                quotes.append(q.strip())
            elif isinstance(q, dict):
                txt = q.get("quote") or q.get("text") or q.get("content") or ""
                if isinstance(txt, str) and txt.strip():
                    quotes.append(txt.strip())

    qas: list[dict] = []
    raw_qas = summary_payload.get("qas") or []
    if isinstance(raw_qas, list):
        for qa in raw_qas:
            if isinstance(qa, dict):
                question = str(qa.get("question") or qa.get("q") or "").strip()
                answer = str(qa.get("answer") or qa.get("a") or "").strip()
                if question or answer:
                    qas.append({"question": question, "answer": answer})

    keywords = [
        str(k).strip()
        for k in (summary_payload.get("keywords") or [])
        if isinstance(k, str) and k.strip()
    ][:12]

    if not overview and takeaways:
        overview = " ".join(takeaways[:3])

    return {
        "overview": overview,
        "key_takeaways": takeaways[:8],
        "chapters": chapters[:12],
        "quotes": quotes[:5],
        "qas": qas[:8],
        "keywords": keywords,
    }


def score_episode_preference(title: str, overview: str, preferences: dict) -> dict:
    haystack = f"{title}\n{overview}".lower()
    exclude = [kw for kw in preferences.get("exclude_keywords", []) if kw and kw.lower() in haystack]
    matched = [kw for kw in preferences.get("boost_keywords", []) if kw and kw.lower() in haystack]
    return {
        "excluded": bool(exclude),
        "excluded_keywords": exclude,
        "matched_keywords": matched,
        "preference_score": len(matched),
    }


def _pick_best_podcast_match(query: str, candidates: list[dict]) -> str | None:
    if not candidates:
        return None
    q_norm = query.strip().lower()
    for item in candidates:
        name = str(item.get("title") or item.get("name") or "").strip().lower()
        pid = item.get("seq") or item.get("id") or item.get("podcastId") or item.get("podcast_id")
        if pid is not None and (name == q_norm or q_norm in name):
            return str(pid)
    first = candidates[0]
    pid = first.get("seq") or first.get("id") or first.get("podcastId") or first.get("podcast_id")
    return str(pid) if pid is not None else None


def load_feeds_config(config_path: str | Path) -> dict:
    return tomllib.loads(Path(config_path).read_text(encoding="utf-8"))


def _read_jsonl(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            rows.append(json.loads(line))
    return rows


def _write_jsonl(path: Path, rows: list[dict]) -> None:
    body = "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows).encode("utf-8")
    src.atomic_write(path, body)


def sync_podcasts(
    data_root: str | Path,
    config_path: str | Path,
    *,
    token: str | None = None,
    env_path: Path | None = None,
    client: PodwiseClient | None = None,
    reference_date: Date | None = None,
    show_slugs: set[str] | None = None,
    resolve_only: bool = False,
) -> dict:
    """Sync configured Podwise shows into `state/podcasts/episodes.jsonl`."""
    root = Path(data_root)
    podcast_dir = root / "state/podcasts"
    raw_dir = podcast_dir / "raw"
    resolved_path = podcast_dir / "resolved-feeds.json"
    episodes_path = podcast_dir / "episodes.jsonl"
    manifest_path = podcast_dir / "sync-manifest.json"

    ref = reference_date or datetime.now(src.SHANGHAI).date()
    day_str = ref.isoformat()
    cfg = load_feeds_config(config_path)
    sync_cfg = cfg.get("sync", {})
    prefs = cfg.get("preferences", {})
    shows = cfg.get("podcasts", [])
    if show_slugs:
        shows = [s for s in shows if s.get("slug") in show_slugs]

    if client is None:
        resolved_token = token if token is not None else load_podwise_token(env_path)
    else:
        resolved_token = ""
    if client is None and not resolved_token:
        report = {
            "date": day_str,
            "synced_at": src.timestamp(),
            "status": "skipped",
            "reason": "missing_podwise_token",
            "shows_total": len(shows),
            "new_episodes": 0,
            "reused_episodes": 0,
            "skipped_unprocessed": 0,
            "errors": [],
        }
        src.write_json(manifest_path, report)
        return report

    api = client or PodwiseClient(resolved_token)
    resolved_cache: dict[str, str] = src.read_json(resolved_path, {}) or {}
    existing_rows = _read_jsonl(episodes_path)
    existing_by_id = {row["id"]: row for row in existing_rows if isinstance(row, dict) and row.get("id")}

    lookback_days = int(sync_cfg.get("lookback_days", 14))
    max_per_show = int(sync_cfg.get("max_episodes_per_show", 3))
    processed_only = bool(sync_cfg.get("processed_only", True))
    preferred_lang = str(sync_cfg.get("preferred_language", "zh"))
    cutoff_dt = datetime(ref.year, ref.month, ref.day, tzinfo=timezone.utc) - timedelta(days=lookback_days)

    raw_snapshot = {
        "date": day_str,
        "synced_at": src.timestamp(),
        "shows": {},
    }
    errors: list[dict] = []
    new_count = 0
    reused_count = 0
    skipped_unprocessed = 0
    skipped_excluded = 0

    for show in shows:
        slug = show["slug"]
        show_name = show["name"]
        pid = str(show.get("podwise_id") or resolved_cache.get(slug) or "").strip()
        try:
            if not pid:
                matches = api.search_podcasts(show.get("search_query") or show_name)
                pid = _pick_best_podcast_match(show_name, matches) or ""
                if pid:
                    resolved_cache[slug] = pid
            if not pid:
                errors.append({"slug": slug, "stage": "resolve", "error": "podcast_not_found"})
                continue
            if resolve_only:
                raw_snapshot["shows"][slug] = {"podwise_id": pid, "resolved": True}
                continue

            ep_list = api.list_podcast_episodes(pid, limit=max_per_show)
            show_raw = {"podwise_id": pid, "episodes": []}
            for ep in ep_list[:max_per_show]:
                seq = ep.get("seq") or ep.get("episodeSeq") or ep.get("id")
                if seq is None:
                    continue
                ep_id = f"podwise:{seq}"
                pub_dt = _parse_iso_dt(
                    ep.get("publishedAt") or ep.get("published_at") or ep.get("pubDate") or ep.get("publishTime")
                )
                if pub_dt is not None and pub_dt < cutoff_dt:
                    continue

                if ep_id in existing_by_id:
                    reused_count += 1
                    continue

                if processed_only and not is_episode_processed(ep):
                    skipped_unprocessed += 1
                    continue

                summary_payload = api.get_episode_summary(seq, language=preferred_lang)
                if processed_only and not summary_payload:
                    skipped_unprocessed += 1
                    continue

                extracted = extract_summary_fields(summary_payload)
                title = str(ep.get("title") or ep.get("name") or "").strip()
                pref_eval = score_episode_preference(title, extracted["overview"], prefs)
                if pref_eval["excluded"]:
                    skipped_excluded += 1
                    continue

                show_raw["episodes"].append({"episode": ep, "summary": summary_payload})
                episode_url = (
                    ep.get("url")
                    or ep.get("podwiseUrl")
                    or ep.get("webUrl")
                    or f"https://podwise.ai/dashboard/episodes/{seq}"
                )
                record = {
                    "id": ep_id,
                    "seq": str(seq),
                    "podcast_slug": slug,
                    "podcast_name": show_name,
                    "podcast_language": show.get("language", "zh"),
                    "category": show.get("category", "general"),
                    "title": title,
                    "published_at": pub_dt.isoformat().replace("+00:00", "Z") if pub_dt else None,
                    "duration_seconds": ep.get("duration") or ep.get("durationSeconds"),
                    "original_url": str(episode_url),
                    "source_url": f"https://podwise.ai/dashboard/episodes/{seq}",
                    "source_type": "podcast",
                    "source_origin": "primary",
                    "source_mix_note": "podwise_podcast_supplement",
                    "evidence_type": "source_api_evidence",
                    "summary_overview": extracted["overview"],
                    "key_takeaways": extracted["key_takeaways"],
                    "chapters": extracted["chapters"],
                    "quotes": extracted["quotes"],
                    "qas": extracted.get("qas", []),
                    "podwise_keywords": extracted.get("keywords", []),
                    "matched_keywords": pref_eval["matched_keywords"],
                    "preference_score": pref_eval["preference_score"],
                    "synced_at": src.timestamp(),
                }
                existing_by_id[ep_id] = record
                new_count += 1
            raw_snapshot["shows"][slug] = show_raw
        except src.SourceError as exc:
            errors.append({"slug": slug, "stage": "fetch", "kind": exc.kind, "error": str(exc)})

    raw_bytes = (json.dumps(raw_snapshot, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    raw_sha = src.digest(raw_bytes)
    raw_path = raw_dir / f"{day_str}-podwise-raw.json"
    src.atomic_write(raw_path, raw_bytes)
    src.write_json(resolved_path, resolved_cache)

    ordered_rows = sorted(
        existing_by_id.values(),
        key=lambda r: (r.get("published_at") or "", r.get("id") or ""),
        reverse=True,
    )
    for row in ordered_rows:
        if row.get("raw_sha256") is None:
            row["raw_sha256"] = raw_sha
    _write_jsonl(episodes_path, ordered_rows)

    status = "ok" if (not errors or new_count > 0 or reused_count > 0 or resolve_only) else "error"
    report = {
        "date": day_str,
        "synced_at": src.timestamp(),
        "status": status,
        "resolve_only": resolve_only,
        "shows_total": len(shows),
        "shows_resolved": sum(1 for s in shows if (s.get("podwise_id") or resolved_cache.get(s["slug"]))),
        "new_episodes": new_count,
        "reused_episodes": reused_count,
        "skipped_unprocessed": skipped_unprocessed,
        "skipped_excluded": skipped_excluded,
        "total_stored_episodes": len(ordered_rows),
        "raw_path": str(raw_path.relative_to(root)),
        "raw_sha256": raw_sha,
        "errors": errors,
    }
    src.write_json(manifest_path, report)
    return report
