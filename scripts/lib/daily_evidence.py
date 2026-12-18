"""Receipted original-content probes, separate from source API validation.

Only this explicit pre-model collection step uses the network. Model stages read
bounded extracted text and receipts. Every article destination resolves to public
addresses before the HTTPS transport pins that address for the TLS connection.
"""
from __future__ import annotations

from datetime import timedelta
from html.parser import HTMLParser
import http.client
import ipaddress
import json
from pathlib import Path
import re
import socket
import ssl
from urllib.parse import urlencode, urljoin, urlsplit

from . import daily_sources as src

MAX_BODY = 2_000_000
MAX_DNS_BODY = 16_384
PUBLIC_DNS_HOST = "cloudflare-dns.com"
PUBLIC_DNS_ADDRESS = "1.1.1.1"
RETRYABLE = {"transport_error", "rate_limit", "server_error"}
LIMITATION = "present_day_content_check_does_not_establish_historical_availability_or_selected_membership"


def manifest_path(root, day):
    return Path(root) / "state/daily/active" / (day + "-evidence.json")


def value_hash(value):
    return src.digest(json.dumps(value, ensure_ascii=False, sort_keys=True).encode())


def host_identity(url):
    try:
        return (urlsplit(url).hostname or "").encode("idna").decode("ascii").lower().removesuffix(".").removeprefix("www.")
    except (ValueError, UnicodeError) as exc:
        raise src.SourceError("redirect", "invalid original hostname") from exc


def aggregator_destination(url):
    host = host_identity(url)
    return any(host == known or host.endswith("." + known) for known in src.HOST_GROUPS[0])


def public_a_addresses(addresses):
    try:
        parsed = [ipaddress.ip_address(address) for address in addresses]
    except ValueError as exc:
        raise src.SourceError("transport", "public DNS returned a malformed address") from exc
    if not parsed or any(not address.is_global or address.version != 4 for address in parsed):
        raise src.SourceError("transport", "public DNS returned no usable all-public addresses")
    return list(dict.fromkeys(str(address) for address in parsed))


def checked_destination(url, resolver=socket.getaddrinfo, public_lookup=None, resolution=None):
    parsed = urlsplit(url)
    try:
        port = parsed.port
        host = (parsed.hostname or "").encode("idna").decode("ascii").lower().removesuffix(".")
    except (ValueError, UnicodeError) as exc:
        raise src.SourceError("redirect", "invalid original URL") from exc
    if (parsed.scheme != "https" or parsed.username or parsed.password or port not in (None, 443)
            or not host or any(c.isspace() or ord(c) < 32 for c in url)):
        raise src.SourceError("redirect", "original content requires credential-free public HTTPS")
    if host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
        raise src.SourceError("redirect", "original destination is local")
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None and not literal.is_global:
        raise src.SourceError("redirect", "original destination is not public")
    if literal is None and (len(host) > 253 or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in host.split("."))):
        raise src.SourceError("redirect", "invalid original hostname")
    evidence = resolution if resolution is not None else {}
    evidence.update(url=url, method="system", system_addresses=[], resolved_addresses=[])
    try:
        rows = resolver(host, 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise src.SourceError("transport", "original destination DNS lookup failed") from exc
    addresses = list(dict.fromkeys(row[4][0] for row in rows))
    evidence["system_addresses"] = addresses
    try:
        parsed_addresses = [ipaddress.ip_address(address) for address in addresses]
    except ValueError as exc:
        raise src.SourceError("transport", "system DNS returned a malformed address") from exc
    if not addresses:
        raise src.SourceError("transport", "original destination DNS lookup returned no addresses")
    if any(not address.is_global for address in parsed_addresses):
        evidence.update(method="https_public_dns_a", provider="https://" + PUBLIC_DNS_HOST + "/dns-query")
        addresses = public_a_addresses((public_lookup or public_dns_a)(host))
    evidence["resolved_addresses"] = addresses
    return addresses


class PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, host, address):
        super().__init__(host, timeout=20, context=ssl.create_default_context())
        self.address = address

    def connect(self):
        connection = socket.create_connection((self.address, 443), self.timeout)
        try:
            self.sock = self._context.wrap_socket(connection, server_hostname=self.host)
        except BaseException:
            connection.close()
            raise


def public_dns_a(host):
    """One bounded JSON A lookup over TLS to a fixed public provider address."""
    connection = PinnedHTTPSConnection(PUBLIC_DNS_HOST, PUBLIC_DNS_ADDRESS)
    try:
        connection.request("GET", "/dns-query?" + urlencode({"name": host, "type": "A"}),
                           headers={"Accept": "application/dns-json", "Accept-Encoding": "identity", "User-Agent": "CortexOps/1.0"})
        response = connection.getresponse()
        body = response.read(MAX_DNS_BODY + 1)
        if response.status != 200 or len(body) > MAX_DNS_BODY or response.getheader("Content-Type", "").split(";", 1)[0].lower() != "application/dns-json":
            raise src.SourceError("transport", "public DNS response is unavailable or exceeds its bounded JSON contract")
        value = src.json_body(body)
        answers = value.get("Answer", [])
        if value.get("Status") != 0 or value.get("TC") or not isinstance(answers, list) or not 1 <= len(answers) <= 32:
            raise src.SourceError("transport", "public DNS returned no complete bounded A answer")
        if any(not isinstance(answer, dict) or answer.get("type") not in {1, 5} or not isinstance(answer.get("data"), str) for answer in answers):
            raise src.SourceError("transport", "public DNS returned malformed A answers")
        return public_a_addresses([answer["data"] for answer in answers if answer["type"] == 1])
    except (OSError, http.client.HTTPException, src.SourceError) as exc:
        raise src.SourceError("transport", "public DNS lookup failed: " + str(exc)) from exc
    finally:
        connection.close()


def original_transport(url, addresses):
    parsed = urlsplit(url)
    connection = PinnedHTTPSConnection(parsed.hostname.encode("idna").decode("ascii"), addresses[0])
    try:
        path = parsed.path or "/"
        if parsed.query:
            path += "?" + parsed.query
        connection.request("GET", path, headers={"User-Agent": "CortexOps/1.0", "Accept": "text/html,text/plain,application/xhtml+xml", "Accept-Encoding": "identity"})
        response = connection.getresponse()
        body = response.read(MAX_BODY + 1)
        if len(body) > MAX_BODY:
            raise src.SourceError("content", "original response exceeds the bounded content limit", response.status)
        return src.HttpResponse(response.status, dict(response.getheaders()), body, url)
    except (OSError, http.client.HTTPException) as exc:
        raise src.SourceError("transport", "original HTTPS request failed") from exc
    finally:
        connection.close()


class ArticleText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hidden = 0
        self.focus = 0
        self.title_depth = 0
        self.parts = []
        self.focus_parts = []
        self.title = []
        self.password = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in {"script", "style", "nav", "footer", "header", "noscript", "svg"}:
            self.hidden += 1
        if tag in {"article", "main"}:
            self.focus += 1
        if tag == "title":
            self.title_depth += 1
        if tag == "input" and (attrs.get("type") or "").lower() == "password":
            self.password = True

    def handle_endtag(self, tag):
        if tag in {"script", "style", "nav", "footer", "header", "noscript", "svg"}:
            self.hidden = max(0, self.hidden - 1)
        if tag in {"article", "main"}:
            self.focus = max(0, self.focus - 1)
        if tag == "title":
            self.title_depth = max(0, self.title_depth - 1)

    def handle_data(self, data):
        if self.title_depth:
            self.title.append(data)
        if not self.hidden and not self.title_depth and data.strip():
            self.parts.append(data.strip())
            if self.focus:
                self.focus_parts.append(data.strip())


def extract_content(response):
    kind = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if kind not in {"text/html", "application/xhtml+xml", "text/plain"}:
        return "content_unavailable", "unsupported_original_content_type", "", ""
    charset = re.search(r"charset=([\w-]+)", response.headers.get("content-type", ""), re.I)
    try:
        text = response.body.decode(charset.group(1) if charset else "utf-8", errors="replace")
    except LookupError:
        return "content_unavailable", "unsupported_original_charset", "", ""
    except UnicodeError:
        return "content_unavailable", "malformed_original_content", "", ""
    title, password = "", False
    if kind != "text/plain":
        parser = ArticleText()
        try:
            parser.feed(text)
            # At EOF HTMLParser.close() can emit unfinished markup as text.
            if parser.rawdata.startswith("<"):
                return "content_unavailable", "malformed_original_content", "", ""
            parser.close()
        except (AssertionError, ValueError):
            return "content_unavailable", "malformed_original_content", "", ""
        title = " ".join(parser.title).strip()
        password = parser.password
        text = " ".join(parser.focus_parts or parser.parts)
    text = " ".join(text.split())
    if password or re.search(r"^(sign in|log in|login|登录|登入)(\b|\s|$)", title.lower()) or re.search(r"^(sign in|log in) to (continue|view|access)", text.lower()):
        return "login_required", "original_requires_login", "", title
    if re.search(r"access denied|page not found|^404\b|^403\b|just a moment|attention required|captcha|verify you are human", title.lower() or text[:200].lower()):
        return "content_unavailable", "original_error_or_challenge_page", "", title
    if len(re.sub(r"\s", "", text)) < 200:
        return "content_unavailable", "insufficient_extractable_original_content", "", title
    return "verified_content", "useful_original_content_extracted", text[:12000], title


class OriginalClient:
    def __init__(self, transport=None, resolver=None, public_lookup=None):
        self.transport = transport or original_transport
        self.resolver = resolver or socket.getaddrinfo
        self.public_lookup = public_lookup or public_dns_a
        self.last_body = None

    def probe(self, requested_url):
        self.last_body = None
        result = {"status": "unverified", "requested_url": requested_url, "final_url": None,
                  "checked_at": src.timestamp(), "http_status": None, "content_type": None,
                  "response_sha256": None, "page_title": "", "extracted_text": "", "extracted_sha256": None,
                  "redirect_chain": [], "resolution_evidence": [], "blocked_redirect_url": None, "historical_availability": "unknown", "historical_limitation": LIMITATION,
                  "next_retry_at": None}
        url, seen = requested_url, set()
        retry_after = None
        try:
            if aggregator_destination(requested_url):
                raise src.SourceError("content", "aggregator_permalink_is_not_original_content")
            for hop in range(4):
                resolution = {}
                result["resolution_evidence"].append(resolution)
                addresses = checked_destination(url, self.resolver, self.public_lookup, resolution)
                if url in seen:
                    raise src.SourceError("redirect", "original redirect loop")
                seen.add(url)
                response = self.transport(url, addresses)
                self.last_body = response.body
                result.update(final_url=url, http_status=response.status,
                              content_type=response.headers.get("content-type"), response_sha256=src.digest(response.body))
                result["redirect_chain"].append({"url": url, "status": response.status, "location": response.headers.get("location"), "resolved_addresses": addresses})
                retry_after = src.retry_seconds(response.headers.get("retry-after"))
                if response.status in {301, 302, 303, 307, 308}:
                    if hop == 3 or not response.headers.get("location"):
                        raise src.SourceError("redirect", "original redirect limit or missing Location")
                    target = urljoin(url, response.headers["location"])
                    if aggregator_destination(target):
                        result["blocked_redirect_url"] = target
                        raise src.SourceError("content", "aggregator_redirect_is_not_original_content")
                    initial_host = host_identity(requested_url)
                    target_host = host_identity(target)
                    arxiv_aliases = {"arxiv.org", "export.arxiv.org"}
                    if target_host != initial_host and not {initial_host, target_host} <= arxiv_aliases:
                        result["blocked_redirect_url"] = target
                        raise src.SourceError("redirect", "untrusted_original_redirect_host")
                    url = target
                    continue
                if response.status == 200:
                    status, reason, text, title = extract_content(response)
                    result.update(status=status, reason=reason, extracted_text=text, page_title=title,
                                  extracted_sha256=src.digest(text.encode()) if text else None)
                else:
                    status = "login_required" if response.status == 401 else "access_denied" if response.status == 403 else "rate_limit" if response.status in {429, 566, 567} else "server_error" if response.status >= 500 else "content_unavailable"
                    result.update(status=status, reason="original_http_" + str(response.status))
                break
        except (src.SourceError, OSError, ValueError) as exc:
            status = {"redirect": "redirect_error", "transport": "transport_error", "content": "content_unavailable"}.get(getattr(exc, "kind", "transport"), "transport_error")
            result.update(status=status, reason=str(exc))
        if result["status"] in RETRYABLE:
            result["next_retry_at"] = src.timestamp(src.utc_now() + timedelta(seconds=retry_after or 60))
        return result


def _safe_path(root, relative):
    path = (Path(root) / str(relative)).resolve()
    if not path.is_relative_to((Path(root) / "state/daily/evidence").resolve()):
        raise src.SourceError("evidence", "evidence receipt path escapes evidence directory")
    return path


def _validate_receipt(root, checked):
    path = checked.get("receipt_path")
    if not path:
        if checked.get("status") == "verified_content" or checked.get("response_sha256") is not None:
            raise src.SourceError("evidence", "original response requires a receipt")
        return
    receipt = src.read_json(_safe_path(root, path))
    if not isinstance(receipt, dict) or receipt.get("verification") != {k: v for k, v in checked.items() if k != "receipt_path"}:
        raise src.SourceError("evidence", "original verification receipt mismatch")
    if receipt.get("body_path"):
        body = _safe_path(root, receipt["body_path"]).read_bytes()
        if src.digest(body) != checked.get("response_sha256"):
            raise src.SourceError("evidence", "original receipt body checksum mismatch")
    elif checked.get("response_sha256") is not None:
        raise src.SourceError("evidence", "original receipt body is missing")
    if checked.get("status") == "verified_content" and (not receipt.get("body_path") or not checked.get("extracted_text")
            or src.digest(checked["extracted_text"].encode()) != checked.get("extracted_sha256")):
        raise src.SourceError("evidence", "verified original has no matching extracted evidence")


def _metadata_url_matches(candidate_url, original_url):
    from .daily_generation import canonical

    return (isinstance(original_url, str)
            and canonical(candidate_url, keep_arxiv_version=True)
            == canonical(original_url, keep_arxiv_version=True))


def load(root, day, *, repairing=False):
    path = manifest_path(root, day)
    if not path.exists():
        return {"schema_version": 1, "date": day, "items": {}}
    value = src.read_json(path)
    if not isinstance(value, dict) or value.get("schema_version") != 1 or value.get("date") != day or not isinstance(value.get("items"), dict):
        raise src.SourceError("evidence", "invalid date evidence manifest")
    snapshot, snapshot_receipt, snapshot_error = {}, None, None
    if any(item.get("metadata_evidence", {}).get("status") == "verified" for item in value["items"].values() if isinstance(item, dict)):
        snapshot, snapshot_receipt, snapshot_error = _optional_metadata_snapshot(root)
    for item in value["items"].values():
        if not isinstance(item, dict) or item.get("evidence_sha256") != value_hash({k: v for k, v in item.items() if k != "evidence_sha256"}):
            raise src.SourceError("evidence", "evidence item checksum mismatch")
        checked = item["original_verification"]
        _validate_receipt(root, checked)
        if not repairing and checked.get("requested_url") != item.get("original_url"):
            raise src.SourceError("evidence", "original verification URL binding mismatch")
        metadata = item.get("metadata_evidence", {})
        if metadata.get("status") == "verified":
            try:
                if snapshot_receipt is None:
                    raise src.SourceError("cache", snapshot_error or "local_snapshot_metadata_unavailable")
                path = (Path(root) / metadata["snapshot_path"]).resolve()
                expected = (Path(root) / "state/daily/http-cache/aihot-selected-bootstrap.json").resolve()
                if path != expected or snapshot_receipt.get("sha256") != metadata.get("snapshot_sha256"):
                    raise src.SourceError("evidence", "metadata snapshot checksum mismatch")
                candidate = snapshot.get(metadata.get("aihot_id"))
                normalized = _normalize_metadata(candidate)
                if (not normalized or metadata.get("aihot_id") != item.get("aihot_id")
                        or normalized["summary"] != metadata.get("summary") or normalized["url"] != metadata.get("original_url")
                        or not _metadata_url_matches(normalized["url"], item.get("original_url"))
                        or normalized["publishedAt"] != metadata.get("published_at")
                        or snapshot_receipt.get("asOf") != metadata.get("snapshot_as_of")
                        or snapshot_receipt.get("fetched_at") != metadata.get("checked_at")):
                    raise src.SourceError("evidence", "metadata does not match receipted upstream item")
            except (src.SourceError, KeyError, TypeError, ValueError) as exc:
                item["metadata_evidence"] = _unavailable_metadata(str(exc))
                item["evidence_sha256"] = value_hash({k: v for k, v in item.items() if k != "evidence_sha256"})
    return value


def fingerprint(root, day):
    if not manifest_path(root, day).exists():
        return None
    value = load(root, day)
    meaningful = {}
    for key, item in value["items"].items():
        verification = item["original_verification"]
        keys = ("status", "requested_url", "final_url", "http_status", "reason", "blocked_redirect_url")
        # Body bytes remain in receipts. Selection uses the extracted title and text.
        if verification["status"] == "verified_content":
            keys += ("page_title", "extracted_sha256")
        checked = {k: verification.get(k) for k in keys}
        meaningful[key] = {"original_url": item["original_url"], "raw_sha256": item["raw_sha256"],
                           "metadata_evidence": item["metadata_evidence"], "original_verification": checked}
    return value_hash(meaningful)


def receipt_fingerprint(root, day):
    path = manifest_path(root, day)
    return src.digest(path.read_bytes()) if path.exists() else None


def fields(fact, item=None):
    metadata = {"status": "complete" if fact["display_summary"] else "pending", "reason": "upstream_summary_available" if fact["display_summary"] else "missing_upstream_summary",
                "checked_at": None, "attempts": 0, "next_retry_at": None}
    checked = {"status": "unverified", "reason": "original_evidence_not_collected", "requested_url": fact["original_url"],
               "checked_at": None, "attempts": 0, "next_retry_at": None, "historical_availability": "unknown", "historical_limitation": LIMITATION}
    if item:
        if item.get("original_url") != fact["original_url"] or item.get("raw_sha256") != fact["raw_sha256"] or item.get("aihot_id") != fact.get("aihot_id"):
            raise src.SourceError("evidence", "evidence source binding mismatch")
        metadata = item["metadata_evidence"]
        checked = item["original_verification"]
        if checked.get("requested_url") != fact["original_url"]:
            raise src.SourceError("evidence", "original verification URL binding mismatch")
    complete = bool(fact["display_summary"] or metadata.get("summary"))
    result = {"metadata_status": "complete" if complete else "pending", "metadata_evidence": metadata,
              "original_verification": checked, "evidence_sha256": item.get("evidence_sha256") if item else None,
              "url_status": "reachable" if checked["status"] == "verified_content" else "verification_unavailable",
              "url_checked_at": checked.get("checked_at"), "requires_manual_review": not complete or checked["status"] != "verified_content"}
    if not fact["display_summary"] and metadata.get("status") == "verified":
        result.update(aihot_summary=metadata["summary"], display_summary=metadata["summary"], aihot_summary_status="verified",
                      summary_origin="current_selected_metadata", published_at=fact.get("published_at") or metadata.get("published_at"))
    return result


def _metadata_snapshot(root):
    path = Path(root) / "state/daily/http-cache/aihot-selected-bootstrap.json"
    receipt_path = path.with_suffix(".receipt.json")
    receipt = src.read_json(receipt_path)
    if receipt is None and not receipt_path.exists() and not path.exists():
        return {}, None
    if not isinstance(receipt, dict):
        raise src.SourceError("cache", "invalid or missing local snapshot metadata receipt")
    if not receipt.get("complete"):
        return {}, None
    try:
        snapshot, receipt = src._selected_bootstrap(root, None)  # Complete-only local validation never fetches.
        return {item.get("id"): item for item in snapshot["items"] if isinstance(item, dict)}, receipt
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
        raise src.SourceError("cache", "invalid local snapshot metadata structure") from exc


def _optional_metadata_snapshot(root):
    try:
        snapshot, receipt = _metadata_snapshot(root)
        return snapshot, receipt, None
    except (src.SourceError, OSError, ValueError, TypeError) as exc:
        return {}, None, "local_snapshot_metadata_invalid;" + str(exc)


def _normalize_metadata(candidate):
    if candidate is None:
        return None
    normalized = src.aihot_items({"items": [candidate]})[0]
    published = normalized["publishedAt"]
    if published is not None:
        if not isinstance(published, str) or not re.fullmatch(
                r"[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[Tt][0-9]{2}:[0-9]{2}:[0-9]{2}"
                r"(?:\.[0-9]+)?(?:[Zz]|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9]))?", published):
            raise src.SourceError("date", "expected YYYY-MM-DD or an RFC 3339 publication timestamp")
        src.parse_time(published.upper())
    return normalized


def _unavailable_metadata(reason=None):
    return {"status": "unavailable", "reason": "missing_upstream_summary;" + (reason or "local_snapshot_metadata_unavailable;metadata_endpoint_not_documented"),
            "checked_at": None, "attempts": 0, "next_retry_at": None}


def _store_probe(root, client, checked):
    objects = Path(root) / "state/daily/evidence/objects"
    body_path = None
    if client.last_body is not None:
        path = objects / (src.digest(client.last_body) + ".body")
        if not path.exists():
            src.atomic_write(path, client.last_body)
        body_path = str(path.relative_to(root))
    receipt = {"verification": checked, "body_path": body_path}
    path = objects / (value_hash(receipt) + ".receipt.json")
    if not path.exists():
        src.write_json(path, receipt)
    return {**checked, "receipt_path": str(path.relative_to(root))}


def collect(root, day, client=None, max_requests=50, refresh=False, probe=True, retry_failed=False):
    from .daily_generation import canonical, trusted_facts
    root = Path(root)
    states = src.verify(root, day)
    facts = trusted_facts(root, day, states, attach_evidence=False)
    previous = load(root, day, repairing=True)
    client = client or OriginalClient()
    snapshot, snapshot_receipt, snapshot_error = {}, None, None
    if any(fact.get("aihot_id") and not fact["display_summary"] for fact in facts):
        snapshot, snapshot_receipt, snapshot_error = _optional_metadata_snapshot(root)

    def cache_path_for(url):
        return root / "state/daily/evidence/url-cache" / (src.digest(url.encode()) + ".json")

    def cached_verification(fact):
        url = fact["original_url"]
        path = cache_path_for(url)
        cached = src.read_json(path)
        if cached is None and url != fact["canonical_key"]:
            # A legacy canonical cache entry is reusable only for the exact request.
            cached = src.read_json(cache_path_for(fact["canonical_key"]))
        return path, cached if cached and cached.get("requested_url") == url else None

    def preserve_legacy_success(path, url):
        # The exact URL can hash to a legacy canonical slot owned by another request.
        legacy = src.read_json(path)
        if not isinstance(legacy, dict) or legacy.get("status") != "verified_content":
            return
        requested = legacy.get("requested_url")
        if not isinstance(requested, str) or requested == url:
            return
        try:
            if cache_path_for(canonical(requested)) != path:
                return
            _validate_receipt(root, legacy)
        except (src.SourceError, OSError, ValueError, TypeError, AttributeError):
            return
        exact_path = cache_path_for(requested)
        if not exact_path.exists():
            src.write_json(exact_path, legacy)

    if retry_failed:
        def retry_order(fact):
            key = fact["canonical_key"]
            checked = previous["items"].get(key, {}).get("original_verification", {})
            if checked.get("requested_url") != fact["original_url"]:
                checked = {}
            _, cached = cached_verification(fact)
            if cached and (cached.get("checked_at") or "") >= (checked.get("checked_at") or ""):
                checked = cached
            return checked.get("attempts", 0), checked.get("checked_at") or "", key
        # Earlier failures keep their place behind records that received fewer attempts.
        facts = sorted(facts, key=retry_order)
    items, requests = {}, 0
    for fact in facts:
        key = fact["canonical_key"]
        old = previous["items"].get(key, {})
        if old.get("raw_sha256") != fact["raw_sha256"] or old.get("original_url") != fact["original_url"]:
            old = {}
        defaults = fields(fact)
        metadata = old.get("metadata_evidence", defaults["metadata_evidence"])
        if fact.get("aihot_id") and not fact["display_summary"]:
            candidate = snapshot.get(fact["aihot_id"])
            metadata_error = snapshot_error
            try:
                normalized = _normalize_metadata(candidate)
            except (src.SourceError, KeyError, TypeError, ValueError) as exc:
                normalized = None
                metadata_error = "local_snapshot_item_invalid;" + str(exc)
            if normalized and normalized["summary"] and _metadata_url_matches(normalized["url"], fact["original_url"]):
                metadata = {"status": "verified", "reason": "current_selected_snapshot_metadata", "summary": normalized["summary"],
                            "published_at": normalized.get("publishedAt"), "checked_at": snapshot_receipt.get("fetched_at"),
                            "attempts": 0, "next_retry_at": None, "snapshot_path": "state/daily/http-cache/aihot-selected-bootstrap.json",
                            "snapshot_sha256": snapshot_receipt["sha256"], "snapshot_as_of": snapshot_receipt["asOf"],
                            "snapshot_receipt_path": "state/daily/http-cache/aihot-selected-bootstrap.receipt.json",
                            "aihot_id": fact["aihot_id"], "original_url": normalized["url"], "historical_limitation": LIMITATION}
            else:
                metadata = _unavailable_metadata(metadata_error)
        checked = old.get("original_verification") or defaults["original_verification"]
        if checked.get("requested_url") != fact["original_url"]:
            checked = defaults["original_verification"]
        cache_path, cached = cached_verification(fact)
        if cached and (cached.get("checked_at") or "") >= (checked.get("checked_at") or ""):
            checked = cached
        _validate_receipt(root, checked)
        retry_at = checked.get("next_retry_at")
        retry_due = not retry_at or src.parse_time(retry_at) <= src.utc_now()
        needs = checked["status"] == "unverified" or checked["status"] in RETRYABLE and retry_due
        force_failed = retry_failed and checked["status"] != "verified_content"
        if probe and requests < max_requests and (refresh or needs or force_failed):
            attempts = checked.get("attempts", 0) + 1
            checked = {**client.probe(fact["original_url"]), "attempts": attempts}
            if checked["status"] in RETRYABLE:
                delay = min(14400, 60 * 2 ** min(attempts - 1, 8))
                if src.parse_time(checked["next_retry_at"]) < src.utc_now() + timedelta(seconds=delay):
                    checked["next_retry_at"] = src.timestamp(src.utc_now() + timedelta(seconds=delay))
            checked = _store_probe(root, client, checked)
            preserve_legacy_success(cache_path, fact["original_url"])
            src.write_json(cache_path, checked)
            requests += 1
        item = {"original_url": fact["original_url"], "aihot_id": fact.get("aihot_id"), "raw_sha256": fact["raw_sha256"], "metadata_evidence": metadata, "original_verification": checked}
        item["evidence_sha256"] = value_hash(item)
        items[key] = item
    value = {"schema_version": 1, "date": day, "items": items}
    if value != src.read_json(manifest_path(root, day)):
        path = manifest_path(root, day)
        if path.exists():
            old_body = path.read_bytes()
            src.atomic_write(root / "state/daily/evidence/revisions" / day / (src.digest(old_body) + ".json"), old_body)
        src.write_json(path, value)
    return value
