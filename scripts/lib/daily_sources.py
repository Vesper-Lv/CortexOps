"""Validated, resumable daily source collection using only the standard library.

Raw upstream replies are evidence. Mapping helpers never modify those replies.
The caller owns scheduling; a collection pass makes one bounded attempt per
missing source and persists the next eligible attempt instead of sleeping.
"""
from __future__ import annotations

import argparse
from datetime import date as Date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit
import xml.etree.ElementTree as ET
from zoneinfo import ZoneInfo

SHANGHAI = ZoneInfo("Asia/Shanghai")
NAMES = ("aihot", "github", "arxiv")
SUFFIX = {"aihot": "aihot-raw.json", "github": "github-raw.json", "arxiv": "arxiv-raw.xml"}
HOST_GROUPS = ({"aihot.news", "aihot.virxact.com"}, {"api.github.com"}, {"export.arxiv.org"})
TRANSIENT = {"transport", "rate_limit", "server"}


def utc_now():
    return datetime.now(timezone.utc)


def timestamp(value=None):
    return (value or utc_now()).isoformat(timespec="seconds").replace("+00:00", "Z")


def parse_date(value):
    parsed = Date.fromisoformat(value)
    if parsed.isoformat() != value:
        raise ValueError("expected YYYY-MM-DD")
    return parsed


def parse_time(value):
    if not isinstance(value, str):
        raise ValueError("timestamp must be a string")
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def digest(body):
    return hashlib.sha256(body).hexdigest()


def atomic_write(path, body):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix="." + path.name, delete=False) as stream:
        tmp = Path(stream.name)
        try:
            stream.write(body)
            stream.flush()
            os.fsync(stream.fileno())
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def write_json(path, value):
    atomic_write(path, (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode())


def read_json(path, default=None):
    try:
        return json.loads(Path(path).read_bytes())
    except (OSError, ValueError):
        return default


class SourceError(Exception):
    def __init__(self, kind, message, status=0, retry_after=None):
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


def checked_url(url, group=None):
    parsed = urlsplit(url)
    try:
        port = parsed.port
    except ValueError as exc:
        raise SourceError("redirect", "invalid redirect port") from exc
    if parsed.scheme != "https" or parsed.username or parsed.password or port not in (None, 443):
        raise SourceError("redirect", "only credential-free HTTPS source addresses are allowed")
    matched = next((g for g in HOST_GROUPS if parsed.hostname in g), None)
    if not matched or (group is not None and parsed.hostname not in group):
        raise SourceError("redirect", "source or redirect host is not trusted")
    if "/api/public/" in parsed.path:
        raise SourceError("contract", "AIhot /api/public is retired; migrate to /api/v1")
    if parsed.hostname in HOST_GROUPS[0] and not parsed.path.startswith("/api/v1/"):
        raise SourceError("redirect", "AIhot redirect is outside the v1 API")
    return matched


def curl_transport(url, headers):
    # Disable default curl config first so it cannot enable automatic redirects.
    # Deliberately no -L: every redirect must pass checked_url BEFORE sending.
    with tempfile.TemporaryDirectory(prefix="cortexops-http-") as name:
        folder = Path(name)
        args = ["curl", "--disable", "--compressed", "-4", "-sS", "--connect-timeout", "15", "--max-time", "60",
                "-D", str(folder / "headers"), "-o", str(folder / "body"), "-w", "%{http_code}"]
        # Headers use a private config file, keeping an existing optional token
        # out of the subprocess argument list and diagnostic text.
        header_config = folder / "request.conf"
        for key, value in headers.items():
            if "\r" in key + value or "\n" in key + value:
                raise SourceError("contract", "invalid request header")
        header_config.write_text("".join("header = " + json.dumps(k + ": " + v) + "\n" for k, v in headers.items()))
        header_config.chmod(0o600)
        args += ["--config", str(header_config), url]
        result = subprocess.run(args, capture_output=True, text=True)
        if result.returncode:
            raise SourceError("transport", f"curl transport failure (exit {result.returncode})")
        try:
            status = int(result.stdout)
        except ValueError as exc:
            raise SourceError("transport", "curl did not return an HTTP status") from exc
        response_headers = {}
        for line in (folder / "headers").read_text(errors="replace").splitlines():
            if line.upper().startswith("HTTP/"):
                response_headers = {}
            elif ":" in line:
                key, value = line.split(":", 1)
                response_headers[key.lower().strip()] = value.strip()
        return HttpResponse(status, response_headers, (folder / "body").read_bytes(), url)


def retry_seconds(value):
    if value and value.isdigit():
        return max(1, int(value))
    if value:
        try:
            return max(1, int((parsedate_to_datetime(value) - utc_now()).total_seconds()))
        except (ValueError, TypeError):
            return None
    return None


class HttpClient:
    def __init__(self, cache_dir, transport=None):
        self.cache_dir = Path(cache_dir)
        self.transport = transport or curl_transport

    def _cache(self, url):
        key = digest(url.encode())
        meta = read_json(self.cache_dir / (key + ".json"), {})
        body = self.cache_dir / (key + ".body")
        if meta.get("url") == url and meta.get("validated") and body.is_file():
            raw = body.read_bytes()
            if meta.get("sha256") == digest(raw):
                return meta, raw
        return {}, None

    def _reserve(self, url):
        # The quota is shared by this application's source calls, not just one
        # date. Upstream 429/566 remains authoritative for other clients on IP.
        if urlsplit(url).hostname not in HOST_GROUPS[0]:
            return
        path = self.cache_dir / "aihot-request-times.json"
        now = utc_now().timestamp()
        rows = [t for t in read_json(path, []) if isinstance(t, (float, int)) and t > now - 3600]
        if len(rows) >= 100:
            raise SourceError("rate_limit", "local AIhot budget of 100 requests/hour reached", retry_after=int(rows[0] + 3601 - now))
        write_json(path, rows + [now])

    def get(self, url, headers=None):
        group = checked_url(url)
        request_url = url
        meta, cached = self._cache(request_url)
        sent = {"User-Agent": "CortexOps/1.0", "Accept": "application/json, application/atom+xml", **(headers or {})}
        if meta.get("etag"):
            sent["If-None-Match"] = meta["etag"]
        seen = set()
        for hop in range(4):
            checked_url(url, group)
            if url in seen:
                raise SourceError("redirect", "source redirect loop")
            seen.add(url)
            self._reserve(url)
            response = self.transport(url, sent)
            response.request_url = request_url
            if response.status in (301, 302, 307, 308):
                if hop == 3 or not response.headers.get("location"):
                    raise SourceError("redirect", "redirect limit exceeded or Location is missing", response.status)
                target = urljoin(url, response.headers["location"])
                checked_url(target, group)
                if target != url:
                    sent.pop("If-None-Match", None)
                if urlsplit(target).hostname != urlsplit(url).hostname:
                    sent.pop("Authorization", None)
                url = target
                continue
            if response.status == 304:
                if url != request_url or cached is None or "If-None-Match" not in sent:
                    raise SourceError("cache", "304 without exact validated request cache", 304)
                result = HttpResponse(200, meta.get("headers", {}), cached, url)
                result.request_url = request_url
                return result
            if response.status == 200:
                return response
            if response.status in (429, 566, 567):
                raise SourceError("rate_limit", f"source HTTP {response.status}", response.status,
                                  retry_seconds(response.headers.get("retry-after")) or (3600 if response.status in (566, 567) else None))
            kind = "access" if response.status in (401, 403) else "server" if response.status >= 500 else "contract"
            raise SourceError(kind, f"source HTTP {response.status}", response.status, retry_seconds(response.headers.get("retry-after")))
        raise SourceError("redirect", "redirect limit exceeded")

    def remember(self, response):
        # Called by the collector only AFTER validating a source response.
        key = digest(response.request_url.encode())
        atomic_write(self.cache_dir / (key + ".body"), response.body)
        write_json(self.cache_dir / (key + ".json"), {"url": response.request_url, "etag": response.headers.get("etag"),
                   "sha256": digest(response.body), "validated": True, "headers": response.headers})


def json_body(body):
    try:
        value = json.loads(body)
    except (ValueError, UnicodeError) as exc:
        raise SourceError("content", "response is not valid JSON") from exc
    if not isinstance(value, dict):
        raise SourceError("content", "response JSON must be an object")
    return value


def aihot_items(raw, date=None):
    if not isinstance(raw, dict):
        raise SourceError("content", "AIhot response must be an object")
    historical = "report" in raw
    snapshot = raw.get("fetch_mode") == "historical_snapshot_reconstruction"
    if snapshot:
        if (date and raw.get("date") != date) or raw.get("membership_note") != "current_selected_snapshot_not_historical_membership":
            raise SourceError("date", "snapshot reconstruction lacks target/provenance")
        window = _historical_window(raw, date or raw.get("date"))
        if not all(isinstance(raw.get(k), str) and len(raw[k]) == 64 for k in ("digest_sha256", "bootstrap_sha256")):
            raise SourceError("content", "snapshot reconstruction lacks evidence hashes")
    if "pages" in raw:
        if not isinstance(raw["pages"], list):
            raise SourceError("content", "invalid AIhot page archive")
        if date and raw.get("date") != date:
            raise SourceError("date", "AIhot page archive date mismatch")
        values = [item for page in raw["pages"] for item in aihot_items(page)]
    elif historical:
        report = raw["report"]
        if not isinstance(report, dict) or (date and report.get("date") != date):
            raise SourceError("date", "historical AIhot report date mismatch")
        sections = report.get("sections", [])
        if not isinstance(sections, list):
            raise SourceError("content", "invalid AIhot report sections")
        if any(not isinstance(section, dict) or not isinstance(section.get("items", []), list) for section in sections):
            raise SourceError("content", "invalid AIhot report section items")
        values = [item for section in sections for item in section.get("items", [])]
        for key in ("flashes", "highlights"):
            if not isinstance(report.get(key, []), list):
                raise SourceError("content", "invalid AIhot report " + key)
            values += report.get(key, [])
    else:
        values = raw.get("items")
        if not isinstance(values, list):
            raise SourceError("content", "AIhot items must be an array")
        if not isinstance(raw.get("page", {}), dict):
            raise SourceError("content", "AIhot pagination must be an object")
    result, seen = [], set()
    for item in values:
        if not isinstance(item, dict):
            raise SourceError("content", "AIhot item must be an object")
        if snapshot:
            basis = item.get("time_basis")
            if basis not in {"publishedAt", "discoveredAt"} or (basis == "discoveredAt" and item.get("publishedAt")):
                raise SourceError("date", "invalid historical snapshot timestamp basis")
            observed = parse_time(item.get(basis))
            if not window[0] <= observed < window[1]:
                raise SourceError("date", "snapshot item lies outside upstream report window")
        links = item.get("links", {})
        if not isinstance(links, dict):
            raise SourceError("content", "AIhot links must be an object")
        source = item.get("source")
        if source is not None and not isinstance(source, (str, dict)):
            raise SourceError("content", "AIhot source must be a name or object")
        original = links.get("original") or item.get("url")
        for field in ("id", "title"):
            if not isinstance(item.get(field), str) or not item[field].strip():
                raise SourceError("content", "AIhot item missing " + field)
        if not isinstance(original, str) or urlsplit(original).scheme not in ("http", "https"):
            raise SourceError("content", "AIhot item missing original URL")
        if item["id"] in seen:
            continue
        seen.add(item["id"])
        summary = item.get("summary")
        if summary is not None and not isinstance(summary, str):
            raise SourceError("content", "AIhot summary must be text or null")
        summary = summary if isinstance(summary, str) and summary.strip() else ""
        result.append({**item, "summary": summary, "metadata_status": "complete" if summary else "pending", "url": original,
                       "permalink": links.get("aihot") or item.get("permalink") or "https://aihot.news/items/" + item["id"],
                       "source": source.get("name", "AIhot") if isinstance(source, dict) else source,
                       "source_url": links.get("aihot") or item.get("source_url") or item.get("permalink") or "https://aihot.news/items/" + item["id"],
                       "publishedAt": item.get("publishedAt"),
                       **({"summary_origin": "historical_snapshot_reconstruction"} if snapshot else {}),
                       **({"summary_origin": "historical_digest"} if historical else {})})
    return result


extract_aihot_items = aihot_items


def aihot_pending(raw):
    report = raw.get("report")
    if not isinstance(report, dict):
        return []
    values = [item for section in report.get("sections", []) for item in section.get("items", [])]
    values += report.get("flashes", []) + report.get("highlights", [])
    pending = {}
    for item in values:
        if not isinstance(item.get("summary"), str) or not item["summary"].strip():
            pending[item.get("id")] = {"id": item.get("id"), "reason": "missing_upstream_summary"}
    return list(pending.values())


def validate_raw(name, body, date=None):
    if name == "arxiv":
        try:
            root = ET.fromstring(body)
        except ET.ParseError as exc:
            raise SourceError("content", "invalid arXiv XML") from exc
        if root.tag != "{http://www.w3.org/2005/Atom}feed":
            raise SourceError("content", "arXiv response is not an Atom feed")
        entries = root.findall("{http://www.w3.org/2005/Atom}entry")
        for entry in entries:
            identity = entry.findtext("{http://www.w3.org/2005/Atom}id") or ""
            if not identity.startswith(("https://arxiv.org/abs/", "http://arxiv.org/abs/")) or not entry.findtext("{http://www.w3.org/2005/Atom}title"):
                raise SourceError("content", "arXiv entry missing identity or title")
        return len(entries)
    value = json_body(body)
    if name == "aihot":
        count = len(aihot_items(value, date))
        if not count:
            raise SourceError("empty", "AIhot returned no usable items")
        return count
    items = value.get("items")
    if not isinstance(items, list):
        raise SourceError("content", "GitHub items must be an array")
    for item in items:
        if (not isinstance(item, dict) or not isinstance(item.get("full_name"), str) or not item["full_name"]
                or not isinstance(item.get("html_url"), str) or not item["html_url"].startswith("https://github.com/")):
            raise SourceError("content", "GitHub item missing repository identity")
    if value.get("report_date") and value["report_date"] != date:
        raise SourceError("date", "GitHub historical report date mismatch")
    if value.get("fetch_mode") == "historical_release_events":
        if not value.get("report_date") or not isinstance(value.get("repositories_checked"), list):
            raise SourceError("date", "GitHub historical response missing collection scope")
        for item in items:
            if not item.get("published_at") or parse_time(item["published_at"]).astimezone(SHANGHAI).date().isoformat() != date:
                raise SourceError("date", "GitHub release is outside historical date")
    return len(items)


def validate_source(name, path, date=None):
    path = Path(path)
    return validate_raw(name, path.read_bytes(), date or path.name[:10])


def inspect_sources(data_root, date):
    parse_date(date)
    active = Path(data_root) / "state/daily/active"
    manifest = read_json(active / f"{date}-ingest-manifest.json", {})
    if not isinstance(manifest, dict):
        manifest = {}
    result = {}
    for name in NAMES:
        old = manifest.get("sources", {}).get(name, {})
        path = active / f"{date}-{SUFFIX[name]}"
        state = {"required": name == "aihot", "status": "blocked" if old.get("status") == "blocked" else "pending", "item_count": 0,
                 "raw_path": f"state/daily/active/{path.name}", "path": f"state/daily/active/{path.name}",
                 "attempts": old.get("attempts", 0), "next_retry_at": old.get("next_retry_at"), "error": old.get("error"),
                 "error_kind": old.get("error_kind"), "reused": False}
        if not path.is_file():
            result[name] = state
            continue
        try:
            body = path.read_bytes()
            count = validate_raw(name, body, date)
            sha = digest(body)
            if old.get("sha256") and old["sha256"] != sha:
                raise SourceError("checksum", "raw file changed since validation")
            if manifest.get("date") and manifest["date"] != date:
                raise SourceError("date", "manifest date mismatch")
            bound = manifest.get("date") == date and old.get("status") == "ok"
            if name in ("aihot", "github"):
                raw = json_body(body)
                bound = bound or raw.get("date") == date or raw.get("report", {}).get("date") == date or raw.get("report_date") == date
                fetched = raw.get("fetched_at")
                if fetched and raw.get("fetch_mode") not in {"historical_release_events", "historical_snapshot_reconstruction"}:
                    if parse_time(fetched).astimezone(SHANGHAI).date().isoformat() != date:
                        raise SourceError("date", "raw fetch timestamp belongs to another date")
                    bound = True
            if not bound:
                raise SourceError("date", "raw has no verified binding to target date")
            state.update(status="ok", item_count=count, sha256=sha, reused=True, error=None, error_kind=None,
                         next_retry_at=None, http_code=old.get("http_code", 200),
                         fetch_mode=old.get("fetch_mode") or (raw.get("fetch_mode") or ("historical_digest" if "report" in raw else "local_replay") if name in ("aihot", "github") else "local_replay"),
                         fetched_at=old.get("fetched_at") or (raw.get("fetched_at") if name in ("aihot", "github") else None) or manifest.get("prefetch_at"))
        except (SourceError, ValueError, TypeError) as exc:
            state.update(error=str(exc), error_kind=getattr(exc, "kind", "content"))
        result[name] = state
    return result


def _save_response(root, date, name, page, response):
    folder = Path(root) / "state/daily/responses" / date / name
    path = folder / f"{page:03d}-{digest(response.request_url.encode())[:12]}.json"
    # Content address keeps corrections without overwriting the earlier reply.
    path = path.with_name(path.stem + "-" + digest(response.body)[:12] + path.suffix)
    if not path.exists():
        atomic_write(path, response.body)
    write_json(path.with_suffix(".http.json"), {"url": response.request_url, "effective_url": response.url,
               "fetched_at": timestamp(), "http_code": response.status, "etag": response.headers.get("etag"), "sha256": digest(response.body)})


def _historical_window(report, date):
    try:
        start, end = (parse_time(report.get(k)) for k in ("windowStart", "windowEnd"))
        if (start.tzinfo is None or end.tzinfo is None or not start < end
                or end - start > timedelta(days=2) or end.astimezone(SHANGHAI).date().isoformat() != date):
            raise ValueError("invalid date window")
        return start, end
    except (ValueError, TypeError) as exc:
        raise SourceError("date", "historical digest has no trustworthy report window") from exc


def _bootstrap_pages(root, receipt):
    pages = receipt.get("pages")
    if not isinstance(pages, list) or not pages:
        raise SourceError("cache", "snapshot receipt has no original pages")
    items, previous, used_tokens = [], None, set()
    for number, page in enumerate(pages, 1):
        if not isinstance(page, dict):
            raise SourceError("cache", "invalid snapshot page receipt")
        path = (Path(root) / str(page.get("path", ""))).resolve()
        folder = (Path(root) / "state/daily/responses/selected-bootstrap").resolve()
        if not path.is_relative_to(folder):
            raise SourceError("cache", "snapshot receipt path escapes evidence folder")
        try:
            body = path.read_bytes()
        except OSError as exc:
            raise SourceError("cache", "snapshot original page is missing") from exc
        if digest(body) != page.get("sha256"):
            raise SourceError("cache", "snapshot original page checksum mismatch")
        value = json_body(body)
        if (not isinstance(value.get("items"), list) or value.get("asOf") != receipt.get("asOf")
                or value.get("cursor") != receipt.get("cursor") or value.get("fields") != "default"
                or not isinstance(value.get("hasMore"), bool)):
            raise SourceError("cache", "snapshot original page identity mismatch")
        more, next_page = value["hasMore"], value.get("nextPage")
        if ((more and (not isinstance(next_page, str) or not next_page or next_page in used_tokens))
                or (not more and next_page is not None)):
            raise SourceError("cache", "snapshot original page has inconsistent terminal flags")
        if more:
            used_tokens.add(next_page)
        url = page.get("url", "")
        checked_url(url)
        parsed = urlsplit(url)
        query = parse_qsl(parsed.query, keep_blank_values=True)
        expected = [("fields", "default"), ("limit", "1000")]
        if previous:
            if not previous["hasMore"]:
                raise SourceError("cache", "snapshot contains pages after terminal page")
            expected.append(("page", previous["nextPage"]))
        if parsed.path != "/api/v1/selected/snapshot" or sorted(query) != sorted(expected):
            raise SourceError("cache", "snapshot original continuation chain mismatch")
        if number < len(pages) and not more:
            raise SourceError("cache", "snapshot receipt continues after terminal page")
        items.extend(value["items"])
        previous = value
    if receipt.get("complete") and previous["hasMore"]:
        raise SourceError("cache", "snapshot receipt is complete before terminal page")
    if not receipt.get("complete") and receipt.get("nextPage") != previous.get("nextPage"):
        raise SourceError("cache", "snapshot pending continuation does not match original page")
    return items, previous


def _complete_bootstrap(path, receipt_path, receipt, items):
    snapshot = {"schemaVersion": 1, "asOf": receipt["asOf"], "fields": "default", "cursor": receipt["cursor"],
                "count": len(items), "hasMore": False, "nextPage": None, "items": items}
    body = (json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n").encode()
    atomic_write(path, body)
    receipt.update(complete=True, count=len(items), sha256=digest(body))
    write_json(receipt_path, receipt)
    return snapshot, receipt


def _selected_bootstrap(root, client):
    """One complete bootstrap shared across dates, with resumable page receipts."""
    root = Path(root)
    path = root / "state/daily/http-cache/aihot-selected-bootstrap.json"
    receipt_path = path.with_suffix(".receipt.json")
    receipt = read_json(receipt_path)
    if receipt_path.exists() and not isinstance(receipt, dict):
        raise SourceError("cache", "invalid snapshot bootstrap receipt")
    if receipt and receipt.get("complete"):
        try:
            body = path.read_bytes()
        except OSError as exc:
            raise SourceError("cache", "snapshot bootstrap body is missing") from exc
        snapshot = json_body(body)
        if (digest(body) != receipt.get("sha256") or snapshot.get("hasMore") is not False
                or snapshot.get("nextPage") is not None or snapshot.get("fields") != "default"
                or snapshot.get("asOf") != receipt.get("asOf") or snapshot.get("cursor") != receipt.get("cursor")
                or not isinstance(snapshot.get("items"), list) or len(snapshot["items"]) != receipt.get("count")
                or snapshot["items"] != _bootstrap_pages(root, receipt)[0]):
            raise SourceError("cache", "snapshot bootstrap receipt/checksum mismatch")
        return snapshot, receipt
    if path.exists() and not receipt:
        raise SourceError("cache", "snapshot bootstrap has no complete receipt")
    receipt = receipt or {"complete": False, "pages": [], "nextPage": None}
    items, last = _bootstrap_pages(root, receipt) if receipt["pages"] else ([], None)
    if last is not None and not last["hasMore"]:
        return _complete_bootstrap(path, receipt_path, receipt, items)
    seen = set()
    for _ in range(len(receipt["pages"]), 100):
        query = {"fields": "default", "limit": 1000}
        if receipt.get("nextPage"):
            query["page"] = receipt["nextPage"]
        url = "https://aihot.news/api/v1/selected/snapshot?" + urlencode(query)
        if url in seen:
            raise SourceError("content", "snapshot repeated pagination cursor")
        seen.add(url)
        response = client.get(url)
        value = json_body(response.body)
        if (not isinstance(value.get("items"), list) or not isinstance(value.get("asOf"), str)
                or not isinstance(value.get("cursor"), str) or value.get("fields") != "default"
                or not isinstance(value.get("hasMore"), bool)):
            raise SourceError("content", "snapshot response contract mismatch")
        if receipt["pages"] and (value["asOf"] != receipt.get("asOf") or value["cursor"] != receipt.get("cursor")):
            raise SourceError("content", "snapshot pagination identity changed")
        more, next_page = value["hasMore"], value.get("nextPage")
        if more and (not isinstance(next_page, str) or not next_page or next_page == receipt.get("nextPage")):
            raise SourceError("content", "snapshot missing next page")
        if not more and next_page is not None:
            raise SourceError("content", "snapshot terminal page has unexpected continuation")
        number = len(receipt["pages"]) + 1
        original = root / "state/daily/responses/selected-bootstrap" / f"page-{number:04d}.json"
        if original.exists() and original.read_bytes() != response.body:
            raise SourceError("cache", "refusing to overwrite snapshot evidence")
        atomic_write(original, response.body)
        client.remember(response)
        items.extend(value["items"])
        receipt.update(asOf=value["asOf"], cursor=value["cursor"], nextPage=next_page if more else None,
                       fetched_at=timestamp())
        receipt["pages"].append({"path": str(original.relative_to(root)), "sha256": digest(response.body), "url": url})
        write_json(receipt_path, receipt)
        if not more:
            _bootstrap_pages(root, receipt)
            return _complete_bootstrap(path, receipt_path, receipt, items)
    raise SourceError("content", "snapshot bootstrap exceeded 100 pages")


def _fetch_aihot(root, date, historical, client):
    base = "https://aihot.news/api/v1/"
    if historical:
        response = client.get(base + "dailies/" + date)
        raw = json_body(response.body)
        items = aihot_items(raw, date)
        _save_response(root, date, "aihot", 1, response)
        if not items:
            start, end = _historical_window(raw.get("report", {}), date)
            client.remember(response)
            snapshot, receipt = _selected_bootstrap(root, client)
            selected = []
            for item in snapshot["items"]:
                if not isinstance(item, dict):
                    continue
                basis = "publishedAt" if item.get("publishedAt") else "discoveredAt"
                try:
                    when = parse_time(item.get(basis))
                    if not start <= when < end:
                        continue
                    aihot_items({"items": [item]})
                except (SourceError, ValueError, TypeError):
                    continue
                selected.append({**item, "time_basis": basis})
            archive = {"schema_version": 1, "date": date, "fetch_mode": "historical_snapshot_reconstruction",
                       "fetched_at": timestamp(), "windowStart": timestamp(start), "windowEnd": timestamp(end),
                       "digest_sha256": digest(response.body), "bootstrap_sha256": receipt["sha256"],
                       "bootstrap_as_of": receipt["asOf"], "membership_note": "current_selected_snapshot_not_historical_membership",
                       "items": selected}
            body = (json.dumps(archive, ensure_ascii=False, indent=2) + "\n").encode()
            validate_raw("aihot", body, date)
            return body, "historical_snapshot_reconstruction"
        validate_raw("aihot", response.body, date)
        client.remember(response)
        return response.body, "historical_digest"
    if date != utc_now().astimezone(SHANGHAI).date().isoformat():
        raise SourceError("date", "live AIhot collection requires the current Shanghai date; use historical mode")
    pages, cursor, seen = [], None, set()
    for page in range(1, 101):
        query = {"mode": "selected", "window": "24h", "by": "published", "limit": 100}
        if cursor:
            query["cursor"] = cursor
        response = client.get(base + "items?" + urlencode(query))
        data = json_body(response.body)
        # Empty final page is a valid terminator, but never valid as the full collection.
        aihot_items(data)
        client.remember(response)
        _save_response(root, date, "aihot", page, response)
        pages.append(data)
        pagination = data.get("page", {})
        if not pagination.get("hasMore"):
            break
        cursor = pagination.get("nextCursor")
        if not isinstance(cursor, str) or not cursor or cursor in seen:
            raise SourceError("content", "AIhot pagination cursor is missing or repeated")
        seen.add(cursor)
    else:
        raise SourceError("content", "AIhot pagination exceeded 100 pages")
    archive = {"date": date, "fetched_at": timestamp(), "pages": pages}
    body = (json.dumps(archive, ensure_ascii=False, indent=2) + "\n").encode()
    validate_raw("aihot", body, date)
    return body, "v1_items"


def _fetch_arxiv(root, date, historical, client):
    query = "cat:cs.AI OR cat:cs.LG OR cat:cs.CL"
    if historical:
        day = parse_date(date)
        start = datetime.combine(day, datetime.min.time(), SHANGHAI).astimezone(timezone.utc)
        end = start + timedelta(days=1) - timedelta(minutes=1)
        query = f"({query}) AND submittedDate:[{start:%Y%m%d%H%M} TO {end:%Y%m%d%H%M}]"
    url = "https://export.arxiv.org/api/query?" + urlencode({"search_query": query, "sortBy": "submittedDate", "sortOrder": "descending", "max_results": 20})
    response = client.get(url)
    validate_raw("arxiv", response.body, date)
    if historical:
        for entry in ET.fromstring(response.body).findall("{http://www.w3.org/2005/Atom}entry"):
            published = entry.findtext("{http://www.w3.org/2005/Atom}published")
            if not published or parse_time(published).astimezone(SHANGHAI).date().isoformat() != date:
                raise SourceError("date", "arXiv historical entry is outside the requested date")
    client.remember(response)
    _save_response(root, date, "arxiv", 1, response)
    return response.body, "historical_export_api" if historical else "export_api"


def _fetch_github(root, date, historical, client, code_root):
    token = os.environ.get("GITHUB_TOKEN")
    headers = {"Accept": "application/vnd.github+json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if historical:
        # Release histories for repositories already observed before the target
        # date; present-day search rankings are never relabeled as historic.
        active = Path(root) / "state/daily/active"
        candidates = sorted(p for p in active.glob("*-github-raw.json") if p.name[:10] < date)
        previous = json_body(candidates[-1].read_bytes()) if candidates else {}
        repositories = [i.get("full_name") for i in previous.get("items", []) if isinstance(i, dict) and i.get("full_name")][:5]
        if not repositories:
            raise SourceError("historical", "no previously observed repositories available for historical release lookup")
        items = []
        for page, repository in enumerate(repositories, 1):
            if repository.count("/") != 1 or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./" for c in repository):
                raise SourceError("content", "invalid repository identity")
            url = f"https://api.github.com/repos/{repository}/releases?per_page=100"
            response = client.get(url, headers)
            try:
                releases = json.loads(response.body)
            except ValueError as exc:
                raise SourceError("content", "GitHub releases is not JSON") from exc
            if not isinstance(releases, list):
                raise SourceError("content", "GitHub releases must be an array")
            for release in releases:
                if not isinstance(release, dict) or (release.get("published_at") is not None and not isinstance(release["published_at"], str)):
                    raise SourceError("content", "invalid GitHub release item")
            client.remember(response)
            _save_response(root, date, "github", page, response)
            if len(releases) == 100 and releases[-1].get("published_at") and parse_time(releases[-1]["published_at"]).astimezone(SHANGHAI).date().isoformat() >= date:
                raise SourceError("historical", "release history needs pagination to reach target date")
            for release in releases:
                published = release.get("published_at")
                if published and parse_time(published).astimezone(SHANGHAI).date().isoformat() == date:
                    items.append({"full_name": repository, "html_url": release.get("html_url"),
                                  "description": release.get("body") or release.get("name") or release.get("tag_name") or "",
                                  "published_at": published, "tag_name": release.get("tag_name"), "source_event": "release"})
        value = {"fetched_at": timestamp(), "report_date": date, "fetch_mode": "historical_release_events", "repositories_checked": repositories, "items": items}
    else:
        import tomllib
        config = tomllib.loads((Path(code_root) / "config/github-prefetch.toml").read_text())["search"]
        query = config["query"]
        days = int(config.get("since_days", 7))
        if days:
            query += " pushed:>" + (utc_now() - timedelta(days=days)).date().isoformat()
        created_days = int(config.get("created_within_days", 0))
        if created_days:
            query += " created:>" + (utc_now() - timedelta(days=created_days)).date().isoformat()
        sort_by = str(config.get("sort", "updated"))
        exclude_repos = {str(repo).strip().lower() for repo in config.get("exclude_repos", []) if isinstance(repo, str)}
        url = "https://api.github.com/search/repositories?" + urlencode({"q": query, "sort": sort_by, "order": "desc", "per_page": int(config.get("per_page", 15))})
        response = client.get(url, headers)
        source = json_body(response.body)
        validate_raw("github", response.body, date)
        filtered = [
            {k: item.get(k) for k in ("full_name", "html_url", "description", "stargazers_count", "pushed_at", "topics")}
            for item in source["items"]
            if str(item.get("full_name") or "").strip().lower() not in exclude_repos
        ]
        value = {"fetched_at": timestamp(), "query": url, "items": filtered}
        validate_raw("github", json.dumps(value).encode(), date)
        client.remember(response)
        _save_response(root, date, "github", 1, response)
    body = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()
    validate_raw("github", body, date)
    return body, "historical_release_events" if historical else "search_api"


def prefetch(data_root, date, historical=None, client=None, code_root=None, force=False):
    day = parse_date(date)
    if day > utc_now().astimezone(SHANGHAI).date():
        raise ValueError("cannot prefetch a future date")
    if historical is None:
        historical = day < utc_now().astimezone(SHANGHAI).date()
    root = Path(data_root)
    active = root / "state/daily/active"
    code_root = Path(code_root or Path(__file__).resolve().parents[2])
    client = client or HttpClient(root / "state/daily/http-cache")
    sources = inspect_sources(root, date)
    for name in NAMES:
        state = sources[name]
        if state["status"] == "ok":
            continue
        if not force and state["status"] == "blocked":
            continue
        if not force and state.get("next_retry_at") and parse_time(state["next_retry_at"]) > utc_now():
            state["status"] = "retry_wait"
            continue
        state["attempts"] += 1
        try:
            if name == "aihot":
                body, mode = _fetch_aihot(root, date, historical, client)
            elif name == "arxiv":
                body, mode = _fetch_arxiv(root, date, historical, client)
            else:
                body, mode = _fetch_github(root, date, historical, client, code_root)
            count = validate_raw(name, body, date)
            path = active / f"{date}-{SUFFIX[name]}"
            if path.exists():
                old = path.read_bytes()
                backup = root / "state/daily/backups/source-replacements" / f"{path.name}.{digest(old)[:12]}"
                if not backup.exists():
                    atomic_write(backup, old)
            atomic_write(path, body)
            state.update(status="ok", item_count=count, sha256=digest(body), http_code=200, error=None,
                         error_kind=None, next_retry_at=None, fetched_at=timestamp(), fetch_mode=mode)
        except (SourceError, ValueError, TypeError, OSError) as exc:
            kind = getattr(exc, "kind", "content")
            delay = getattr(exc, "retry_after", None) or min(14400, 60 * 2 ** min(state["attempts"] - 1, 8))
            retry = kind in TRANSIENT
            state.update(status="retry_wait" if retry else "blocked", http_code=getattr(exc, "status", 0),
                         error=str(exc), error_kind=kind,
                         next_retry_at=timestamp(utc_now() + timedelta(seconds=delay)) if retry else None)
    if sources["aihot"]["status"] == "ok":
        raw = json_body((active / f"{date}-aihot-raw.json").read_bytes())
        write_json(active / f"{date}-aihot-items.json", {"date": date, "raw_sha256": sources["aihot"]["sha256"],
                   "items": aihot_items(raw, date), "pending_items": aihot_pending(raw), "excluded_items": []})
    manifest = {"schema_version": 2, "date": date, "ingest_mode": "strict", "ready": sources["aihot"]["status"] == "ok",
                "all_complete": all(s["status"] == "ok" for s in sources.values()), "prefetch_at": timestamp(),
                "prefetch_host": "terminal", "min_aihot_items": 1,
                "data_mode": "historical_reconstruction" if historical else "live", "sources": sources}
    write_json(active / f"{date}-ingest-manifest.json", manifest)
    errors = [f"{name}: {s['error']}" for name, s in sources.items() if s["status"] != "ok"]
    if errors:
        write_json(active / f"{date}-ingest-error.json", {"date": date, "ready": manifest["ready"], "reasons": errors})
        atomic_write(active / f"{date}-ingest-error.md", (f"# Daily ingest incomplete ({date})\n\n" + "\n".join("- " + e for e in errors) + "\n").encode())
    else:
        for suffix in ("ingest-error.json", "ingest-error.md"):
            (active / f"{date}-{suffix}").unlink(missing_ok=True)
    return manifest


def verify(data_root, date):
    root = Path(data_root)
    manifest = read_json(root / "state/daily/active" / f"{date}-ingest-manifest.json", {})
    if manifest.get("date") != date or not manifest.get("ready"):
        raise SourceError("manifest", "missing or unready manifest for " + date)
    states = inspect_sources(root, date)
    if states["aihot"]["status"] != "ok":
        raise SourceError("content", "AIhot raw did not pass validation: " + str(states["aihot"].get("error")))
    # Missing optional source is allowed, but a source declared successful may
    # not pass the gate with corrupted or mismatched bytes.
    for name in ("github", "arxiv"):
        if manifest.get("sources", {}).get(name, {}).get("status") == "ok" and states[name]["status"] != "ok":
            raise SourceError("content", name + " declared ok but raw did not pass validation")
    return states


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("date", nargs="?", default=utc_now().astimezone(SHANGHAI).date().isoformat())
    parser.add_argument("--data-root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--historical", action="store_true", default=None)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--inspect", action="store_true")
    parser.add_argument("--force-retry", action="store_true")
    args = parser.parse_args(argv)
    try:
        parse_date(args.date)
        if args.verify:
            states = verify(args.data_root, args.date)
            print("OK: ingest ready for", args.date, ", ".join(f"{k}={v['item_count']}/{v['status']}" for k, v in states.items()))
            return 0
        if args.inspect:
            print(json.dumps(inspect_sources(args.data_root, args.date), ensure_ascii=False, indent=2))
            return 0
        manifest = prefetch(args.data_root, args.date, historical=args.historical, force=args.force_retry)
        print(json.dumps(manifest, ensure_ascii=False, indent=2))
        return 0 if manifest["ready"] else 1
    except (SourceError, ValueError, OSError) as exc:
        print("FAIL:", str(exc))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
