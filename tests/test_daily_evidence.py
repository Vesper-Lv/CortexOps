"""Network-free evidence, provenance, safe redirects and recovery regressions."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import socket
import subprocess
import sys
import unittest
from urllib.parse import urlsplit
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from lib import daily_sources as src
from lib import daily_generation as gen
import test_daily_jobs as fixtures
from test_daily_generation import FakeRuntime
import test_daily_snapshot as snapshot_fixtures
try:
    from lib import daily_evidence as ev
except ImportError:
    ev = None

DATE = fixtures.DATE
ARTICLE = ("<html><head><title>Agent workflow engineering</title></head><body><nav>Menu</nav><article>"
           + "<p>We released an agent evaluation workflow with reproducible experiments, measured results and documented integration steps.</p>" * 8
           + "</article></body></html>").encode()


class EvidenceTests(unittest.TestCase):
    raw = fixtures.RecoveryTests.raw
    worker = fixtures.RecoveryTests.worker
    setUp = fixtures.RecoveryTests.setUp
    tearDown = fixtures.RecoveryTests.tearDown

    def require(self):
        self.assertIsNotNone(ev, "original-content evidence implementation is required")

    def client(self, transport=None):
        self.require()
        return ev.OriginalClient(transport=transport or (lambda url, addresses: src.HttpResponse(200, {"Content-Type": "text/html"}, ARTICLE, url)),
                                 resolver=lambda host, port, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))])

    def collect(self, client=None, **kwargs):
        self.require()
        self.raw()
        return ev.collect(self.root, DATE, client=client or self.client(), **kwargs)

    def set_original_url(self, day, url):
        self.raw(day)
        active = self.root / "state/daily/active"
        path = active / (day + "-aihot-raw.json")
        raw = src.read_json(path)
        raw["items"][0]["url"] = url
        src.write_json(path, raw)
        manifest_path = active / (day + "-ingest-manifest.json")
        manifest = src.read_json(manifest_path)
        manifest["sources"]["aihot"]["sha256"] = src.digest(path.read_bytes())
        src.write_json(manifest_path, manifest)

    def test_malformed_html_receipts_do_not_stop_worker_processing(self):
        days = (DATE, "2026-12-03", "2026-12-04")
        bodies = (b"<input type>" + ARTICLE, b"<![bogus]>" + ARTICLE, b"<input type>")
        by_url = {}
        for day, body in zip(days, bodies):
            url = "https://example.com/" + day
            self.set_original_url(day, url)
            by_url[url] = body
        client = self.client(lambda u, a: src.HttpResponse(200, {"Content-Type": "text/html"}, by_url[u], u))
        visited = []
        def collect(root, day):
            ev.collect(root, day, client=client)
        worker = self.worker(runtime=FakeRuntime(), evidence_collector=collect,
                             generator=lambda w, job, *_: visited.append(job["date"]))
        for day in days:
            worker.enqueue(day)
        worker.recover()
        self.assertEqual(visited, list(days))
        outcomes = ("useful_original_content_extracted", "malformed_original_content",
                    "insufficient_extractable_original_content")
        for day, body, outcome in zip(days, bodies, outcomes):
            checked = next(iter(ev.load(self.root, day)["items"].values()))["original_verification"]
            self.assertEqual(checked["reason"], outcome)
            self.assertEqual(checked["response_sha256"], src.digest(body))
            self.assertTrue((self.root / checked["receipt_path"]).is_file())

    def test_verification_identity_keeps_arxiv_versions_and_request_queries(self):
        cases = (
            (DATE, "https://arxiv.org/abs/2410.01234v1"),
            ("2026-12-03", "https://arxiv.org/abs/2410.01234v2"),
            ("2026-12-04", "https://arxiv.org/abs/2410.01234v2"),
            ("2026-12-05", "https://example.com/article?id=1&id=2"),
            ("2026-12-06", "https://example.com/article?id=2&id=1"),
        )
        calls = []
        def transport(url, _addresses):
            calls.append(url)
            status = 403 if url.endswith("v2") else 200
            return src.HttpResponse(status, {"Content-Type": "text/html"}, ARTICLE, url)
        client = self.client(transport)
        checks = []
        for day, url in cases:
            self.set_original_url(day, url)
            ev.collect(self.root, day, client=client)
            fact = gen.trusted_facts(self.root, day, src.verify(self.root, day))[0]
            checks.append(fact["original_verification"])
            self.assertEqual(fact["original_verification"]["requested_url"], url)
        self.assertEqual(calls, [cases[i][1] for i in (0, 1, 3, 4)])
        self.assertEqual(gen.canonical(cases[0][1]), gen.canonical(cases[1][1]))
        self.assertEqual(gen.canonical(cases[3][1]), gen.canonical(cases[4][1]))
        self.assertEqual(checks[1]["status"], "access_denied")
        self.assertEqual(checks[1], checks[2])

        day = cases[1][0]
        path = ev.manifest_path(self.root, day)
        manifest = src.read_json(path)
        item = next(iter(manifest["items"].values()))
        item["original_verification"] = checks[0]
        item["evidence_sha256"] = ev.value_hash({k: v for k, v in item.items() if k != "evidence_sha256"})
        src.write_json(path, manifest)
        with self.assertRaisesRegex(src.SourceError, "URL binding mismatch"):
            gen.trusted_facts(self.root, day, src.verify(self.root, day))
        repaired = ev.collect(self.root, day, client=client)
        self.assertEqual(next(iter(repaired["items"].values()))["original_verification"], checks[1])

    def test_unfinished_html_tag_is_unavailable_at_eof(self):
        unfinished = b'<article><a href="' + b"x" * 250
        for body in (unfinished, ARTICLE + unfinished):
            with self.subTest(has_article=body.startswith(ARTICLE)):
                client = self.client(lambda u, a: src.HttpResponse(200, {"Content-Type": "text/html"}, body, u))
                checked = client.probe("https://example.com/article")
                self.assertEqual(checked["status"], "content_unavailable")
                self.assertEqual(checked["reason"], "malformed_original_content")
                self.assertEqual(checked["extracted_text"], "")

    def test_legacy_cache_reuses_success_only_for_identical_request(self):
        url = "https://arxiv.org/abs/2410.01234v1"
        self.set_original_url(DATE, url)
        first = ev.collect(self.root, DATE, client=self.client())
        checked = next(iter(first["items"].values()))["original_verification"]
        cache = self.root / "state/daily/evidence/url-cache"
        fresh_path = cache / (src.digest(url.encode()) + ".json")
        legacy_path = cache / (src.digest(gen.canonical(url).encode()) + ".json")
        fresh_path.rename(legacy_path)
        day = "2026-12-03"
        self.set_original_url(day, url)
        client = self.client(lambda *_: self.fail("same request must reuse legacy successful evidence"))
        reused = ev.collect(self.root, day, client=client)
        self.assertEqual(next(iter(reused["items"].values()))["original_verification"], checked)
        self.set_original_url(day, url.replace("v1", "v2"))
        pending = ev.collect(self.root, day, probe=False)
        self.assertEqual(next(iter(pending["items"].values()))["original_verification"]["status"], "unverified")

    def test_legacy_success_survives_overwrite_of_its_canonical_slot(self):
        bare = "https://example.com/article"
        tracked = bare + "?utm_source=feed"
        self.set_original_url(DATE, tracked)
        first = ev.collect(self.root, DATE, client=self.client())
        checked = first["items"][bare]["original_verification"]
        cache = self.root / "state/daily/evidence/url-cache"
        tracked_path = cache / (src.digest(tracked.encode()) + ".json")
        bare_path = cache / (src.digest(bare.encode()) + ".json")
        tracked_path.rename(bare_path)

        self.set_original_url("2026-12-03", bare)
        ev.collect(self.root, "2026-12-03", client=self.client())
        self.assertEqual(src.read_json(bare_path)["requested_url"], bare)
        self.assertEqual(src.read_json(tracked_path), checked)

        day = "2026-12-04"
        self.set_original_url(day, tracked)
        client = self.client(lambda *_: self.fail("migrated success must be reused"))
        self.assertEqual(ev.collect(self.root, day, client=client)["items"][bare]["original_verification"], checked)
        receipt = src.read_json(self.root / checked["receipt_path"])
        (self.root / receipt["body_path"]).write_bytes(b"corrupt")
        with self.assertRaisesRegex(src.SourceError, "checksum mismatch"):
            ev.collect(self.root, day, client=client)

    def test_useful_html_is_original_evidence_but_invalid_as_api_json(self):
        value = self.collect()
        item = next(iter(value["items"].values()))
        checked = item["original_verification"]
        self.assertEqual(checked["status"], "verified_content")
        self.assertIn("reproducible experiments", checked["extracted_text"])
        self.assertEqual(checked["response_sha256"], src.digest(ARTICLE))
        self.assertNotEqual(checked["checked_at"][:10], DATE)
        self.assertEqual(checked["historical_availability"], "unknown")
        with self.assertRaises(src.SourceError):
            src.validate_raw("aihot", ARTICLE, DATE)
        facts = gen.trusted_facts(self.root, DATE, src.verify(self.root, DATE))
        self.assertEqual(facts[0]["url_status"], "reachable")
        self.assertEqual(facts[0]["original_verification"], checked)

    def test_synthetic_system_dns_uses_checked_public_fallback_and_records_resolution(self):
        calls = []
        lookup_calls = []
        client = ev.OriginalClient(
            resolver=lambda host, port, **kwargs: [
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("198.18.0.152", port)),
                (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("fdfe:dcba:9876::140", port, 0, 0))],
            public_lookup=lambda host: lookup_calls.append(host) or ["93.184.216.34", "1.1.1.1"],
            transport=lambda url, addresses: calls.append((url, addresses)) or src.HttpResponse(200, {"Content-Type": "text/html"}, ARTICLE, url))
        checked = client.probe("https://example.com/article")
        self.assertEqual(checked["status"], "verified_content")
        self.assertEqual(lookup_calls, ["example.com"])
        self.assertEqual(calls, [("https://example.com/article", ["93.184.216.34", "1.1.1.1"])])
        resolution = checked["resolution_evidence"][0]
        self.assertEqual(resolution["method"], "https_public_dns_a")
        self.assertEqual(resolution["provider"], "https://cloudflare-dns.com/dns-query")
        self.assertEqual(resolution["system_addresses"], ["198.18.0.152", "fdfe:dcba:9876::140"])
        self.assertEqual(resolution["resolved_addresses"], calls[0][1])

    def test_public_system_dns_skips_fallback_and_resolution_changes_are_idempotent(self):
        client = self.client()
        client.public_lookup = lambda host: self.fail("public system answers require no fallback")
        first = self.collect(client)
        self.assertEqual(next(iter(first["items"].values()))["original_verification"]["resolution_evidence"][0]["method"], "system")
        before = ev.fingerprint(self.root, DATE)
        client.resolver = lambda host, port, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("1.1.1.1", port))]
        ev.collect(self.root, DATE, client=client, refresh=True)
        self.assertEqual(ev.fingerprint(self.root, DATE), before)

    def test_nonpublic_or_malformed_dns_answers_never_reach_original_transport(self):
        for addresses in (["10.0.0.1"], ["93.184.216.34", "127.0.0.1"], ["93.184.216.34", "bad-address"], ["::1"], ["2001:4860:4860::8888"], []):
            with self.subTest(addresses=addresses):
                client = ev.OriginalClient(
                    resolver=lambda host, port, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("198.18.0.152", port))],
                    public_lookup=lambda host: addresses,
                    transport=lambda *_: self.fail("unsafe DNS answers must not be requested"))
                checked = client.probe("https://example.com/article")
                self.assertEqual(checked["status"], "transport_error")
                self.assertIn("public DNS", checked["reason"])
        malformed = ev.OriginalClient(
            resolver=lambda host, port, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("bad-address", port))],
            public_lookup=lambda host: self.fail("malformed system answers must fail explicitly"),
            transport=lambda *_: self.fail("malformed system addresses must not be requested"))
        self.assertEqual(malformed.probe("https://example.com/article")["status"], "transport_error")

    def test_local_and_literal_private_urls_cannot_trigger_dns_fallback(self):
        client = ev.OriginalClient(resolver=lambda *_a, **_k: self.fail("invalid destinations require no DNS"),
                                   public_lookup=lambda *_: self.fail("invalid destinations require no public DNS"),
                                   transport=lambda *_: self.fail("invalid destinations require no HTTP"))
        for url in ("https://127.0.0.1/", "https://[::1]/", "https://localhost./", "https://x.local./", "https://x.internal/", "https://bad..example/", "https://example.com:444/"):
            with self.subTest(url=url):
                self.assertEqual(client.probe(url)["status"], "redirect_error")

    def test_dns_fallback_failure_is_explicit_retryable_and_redirects_stay_checked(self):
        def unavailable(host):
            raise src.SourceError("transport", "public DNS lookup failed")
        client = ev.OriginalClient(resolver=lambda host, port, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("198.18.0.152", port))],
                                   public_lookup=unavailable, transport=lambda *_: self.fail("failed DNS cannot reach transport"))
        checked = client.probe("https://example.com/article")
        self.assertEqual(checked["status"], "transport_error")
        self.assertIn("public DNS lookup failed", checked["reason"])
        self.assertTrue(checked["next_retry_at"])
        calls = []
        client.public_lookup = lambda host: ["93.184.216.34"]
        client.transport = lambda url, addresses: calls.append(url) or src.HttpResponse(302, {"Location": "https://unrelated.example.net/"}, b"", url)
        checked = client.probe("https://example.com/article")
        self.assertEqual(checked["reason"], "untrusted_original_redirect_host")
        self.assertEqual(calls, ["https://example.com/article"])

    def test_public_dns_https_is_fixed_pinned_bounded_and_validates_every_a_answer(self):
        from unittest.mock import MagicMock
        connection = MagicMock()
        response = connection.getresponse.return_value
        response.status = 200
        response.getheader.return_value = "application/dns-json"
        response.read.return_value = json.dumps({"Status": 0, "Answer": [{"type": 1, "data": "93.184.216.34"}, {"type": 1, "data": "1.1.1.1"}]}).encode()
        with patch.object(ev, "PinnedHTTPSConnection", return_value=connection) as pinned:
            self.assertEqual(ev.public_dns_a("example.com"), ["93.184.216.34", "1.1.1.1"])
            pinned.assert_called_once_with("cloudflare-dns.com", "1.1.1.1")
        args, kwargs = connection.request.call_args
        self.assertEqual(args[:2], ("GET", "/dns-query?name=example.com&type=A"))
        self.assertEqual(kwargs["headers"]["Accept"], "application/dns-json")
        response.read.assert_called_once_with(ev.MAX_DNS_BODY + 1)
        connection.close.assert_called_once()
        for payload in ({"Status": 0, "Answer": [{"type": 1, "data": "93.184.216.34"}, {"type": 1, "data": "10.0.0.1"}]},
                        {"Status": 0, "Answer": [{"type": 1, "data": "bad-address"}]}, {"Status": 3},
                        {"Status": 0, "Answer": [{"type": 28, "data": "::1"}]},
                        {"Status": 0, "Answer": [{"type": 1, "data": "93.184.216.34"}] * 33}):
            with self.subTest(payload=payload), patch.object(ev, "PinnedHTTPSConnection", return_value=connection):
                response.read.return_value = json.dumps(payload).encode()
                with self.assertRaises(src.SourceError):
                    ev.public_dns_a("example.com")
        for status, body in ((302, b"{}"), (200, b"x" * (ev.MAX_DNS_BODY + 1)), (200, b"not json")):
            with self.subTest(status=status, size=len(body)), patch.object(ev, "PinnedHTTPSConnection", return_value=connection):
                response.status, response.read.return_value = status, body
                with self.assertRaises(src.SourceError):
                    ev.public_dns_a("example.com")

    def test_transport_login_loop_and_empty_content_have_concrete_outcomes(self):
        def failure(url, addresses):
            raise src.SourceError("transport", "offline")
        cases = [
            (failure, "transport_error"),
            (lambda u, a: src.HttpResponse(200, {"Content-Type": "text/html"}, b'<html><title>Sign in</title><form><input type="password"></form></html>', u), "login_required"),
            (lambda u, a: src.HttpResponse(302, {"Location": u}, b"", u), "redirect_error"),
            (lambda u, a: src.HttpResponse(200, {"Content-Type": "text/html"}, b"<html>Loading...</html>", u), "content_unavailable"),
            (lambda u, a: src.HttpResponse(403, {}, b"blocked", u), "access_denied"),
        ]
        for transport, status in cases:
            with self.subTest(status=status):
                checked = self.client(transport).probe("https://example.com/agent")
                self.assertEqual(checked["status"], status)
                self.assertTrue(checked["reason"])
                self.assertTrue(checked["checked_at"])

    def test_each_redirect_is_validated_before_request_and_dns_is_pinned(self):
        calls = []
        def transport(url, addresses):
            calls.append((url, addresses))
            return src.HttpResponse(302, {"Location": "https://127.0.0.1/private"}, b"", url)
        checked = self.client(transport).probe("https://example.com/agent")
        self.assertEqual(checked["status"], "redirect_error")
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][1], ["93.184.216.34"])
        for url in ("http://example.com/", "https://user:password@example.com/", "https://example.com:444/", "https://localhost/"):
            with self.subTest(url=url):
                self.assertEqual(self.client(transport).probe(url)["status"], "redirect_error")
        private = ev.OriginalClient(resolver=lambda *a, **k: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.1", 443))],
                                   public_lookup=lambda host: [])
        self.assertEqual(private.probe("https://example.com/")["status"], "transport_error")
        with self.assertRaises(src.SourceError):
            src.checked_url("https://example.com/article")

    def test_unknown_public_redirect_host_is_pending_before_destination_request(self):
        calls = []
        def redirect(url, addresses):
            calls.append(url)
            return src.HttpResponse(301, {"Location": "https://unrelated.example.net/article"}, b"", url)
        checked = self.client(redirect).probe("https://example.com/article")
        self.assertEqual(calls, ["https://example.com/article"])
        self.assertEqual(checked["status"], "redirect_error")
        self.assertEqual(checked["reason"], "untrusted_original_redirect_host")
        self.assertEqual(checked["blocked_redirect_url"], "https://unrelated.example.net/article")
        def www(url, addresses):
            if urlsplit(url).hostname == "example.com":
                return src.HttpResponse(301, {"Location": "https://www.example.com/article"}, b"", url)
            return src.HttpResponse(200, {"Content-Type": "text/html"}, ARTICLE, url)
        self.assertEqual(self.client(www).probe("https://example.com/article")["status"], "verified_content")

    def test_summaryless_rows_stay_visible_and_unselected_without_invention(self):
        self.require()
        self.raw()
        path = self.root / "state/daily/active" / (DATE + "-aihot-raw.json")
        raw = {"report": {"date": DATE, "sections": [{"items": [{"id": "pending", "title": "Collected actual title", "summary": None,
                "links": {"original": "https://example.com/pending"}}]}]}}
        path.write_text(json.dumps(raw))
        manifest_path = path.with_name(DATE + "-ingest-manifest.json")
        manifest = src.read_json(manifest_path)
        manifest["sources"]["aihot"]["sha256"] = src.digest(path.read_bytes())
        src.write_json(manifest_path, manifest)
        ev.collect(self.root, DATE, client=self.client())
        runtime = FakeRuntime()
        worker = self.worker(runtime=runtime, importer=lambda j: {"date": DATE, **{k: j["report"][k] for k in ("revision", "links_sha256", "report_sha256")}, "errors": [], "importedSignals": 1})
        worker.enqueue(DATE)
        worker.recover(DATE, report_only=True)
        self.assertEqual(worker.load(DATE)["report"]["status"], "published")
        link = json.loads((worker.daily / "active" / (DATE + "-links.jsonl")).read_text())
        self.assertEqual(link["title"], "Collected actual title")
        self.assertEqual(link["aihot_summary"], "")
        self.assertEqual(link["display_summary"], "")
        self.assertEqual(link["metadata_status"], "pending")
        self.assertEqual(link["reading_pack_status"], "not_selected")
        self.assertEqual(link["aihot_summary_status"], "pending_metadata")
        self.assertEqual(link["source_evidence"][0]["raw_sha256"], src.digest(path.read_bytes()))
        report = (worker.daily / "active" / (DATE + "-report.md")).read_text()
        self.assertIn("pending_metadata=1", report)
        self.assertIn("Collected actual title", report)

    def test_valid_evidence_allows_selection_and_changes_regenerate_only_affected_date(self):
        self.collect()
        runtime = FakeRuntime()
        worker = self.worker(runtime=runtime, importer=lambda j: {"date": DATE, **{k: j["report"][k] for k in ("revision", "links_sha256", "report_sha256")}, "errors": [], "importedSignals": 1})
        worker.enqueue(DATE)
        worker.recover(DATE, report_only=True)
        job = worker.load(DATE)
        self.assertEqual(job["report"]["status"], "published")
        link = json.loads((worker.daily / "active" / (DATE + "-links.jsonl")).read_text())
        self.assertEqual(link["reading_pack_status"], "selected")
        worker.recover(DATE, report_only=True)
        self.assertEqual(runtime.calls, 1)
        original = (worker.daily / "active" / (DATE + "-aihot-raw.json")).read_bytes()
        changed = self.client(lambda u, a: src.HttpResponse(200, {"Content-Type": "text/html"}, ARTICLE.replace(b"released", b"updated"), u))
        ev.collect(self.root, DATE, client=changed, refresh=True)
        worker.recover(DATE, report_only=True)
        latest = worker.load(DATE)
        self.assertEqual(runtime.calls, 2)
        self.assertEqual(latest["report"]["revision"], 2)
        self.assertEqual(latest["report"]["source_fingerprint"], job["report"]["source_fingerprint"])
        self.assertNotEqual(latest["report"]["evidence_fingerprint"], job["report"]["evidence_fingerprint"])
        self.assertEqual((worker.daily / "active" / (DATE + "-aihot-raw.json")).read_bytes(), original)
        self.assertTrue(list((worker.daily / "revisions" / DATE).glob("*/report.md")))


    def test_unverified_selected_judgment_is_downgraded_and_explained(self):
        self.raw()
        runtime = FakeRuntime()
        worker = self.worker(runtime=runtime, importer=lambda j: {"date": DATE, **{k: j["report"][k] for k in ("revision", "links_sha256", "report_sha256")}, "errors": [], "importedSignals": 1})
        worker.enqueue(DATE)
        worker.recover(DATE, report_only=True)
        link = json.loads((worker.daily / "active" / (DATE + "-links.jsonl")).read_text())
        self.assertEqual(link["reading_pack_status"], "candidate")
        self.assertEqual(link["original_verification"]["status"], "unverified")
        self.assertIn("验证", link["reason"])

    def test_retry_wait_and_success_reuse_preserve_actual_check_time(self):
        calls = []
        client = self.client(lambda u, a: calls.append(u) or src.HttpResponse(503, {"Retry-After": "180"}, b"down", u))
        first = self.collect(client)
        ev.collect(self.root, DATE, client=client)
        self.assertEqual(len(calls), 1)
        checked = next(iter(first["items"].values()))["original_verification"]
        self.assertEqual(checked["status"], "server_error")
        with patch.object(src, "utc_now", return_value=datetime.now(timezone.utc) + timedelta(seconds=181)):
            ev.collect(self.root, DATE, client=client)
        self.assertEqual(len(calls), 2)
        success = ev.collect(self.root, DATE, client=self.client(), refresh=True)
        repeated = ev.collect(self.root, DATE, client=self.client(lambda *_: self.fail("verified evidence must be reused")))
        self.assertEqual(success, repeated)


    def seed_missing_summary_metadata(self, url=None, *, remove_date=False):
        self.require()
        if url is None:
            self.raw()
        else:
            self.set_original_url(DATE, url)
        path = self.root / "state/daily/active" / (DATE + "-aihot-raw.json")
        raw = src.read_json(path)
        raw["items"][0]["summary"] = ""
        if remove_date:
            del raw["items"][0]["publishedAt"]
        path.write_text(json.dumps(raw))
        manifest_path = path.with_name(DATE + "-ingest-manifest.json")
        manifest = src.read_json(manifest_path)
        manifest["sources"]["aihot"]["sha256"] = src.digest(path.read_bytes())
        src.write_json(manifest_path, manifest)
        original = path.read_bytes()
        self.cache = self.root / "state/daily/http-cache"
        metadata = {**raw["items"][0], "summary": "Real current upstream summary"}
        snapshot_fixtures.SnapshotTests.cache_seed(self, [metadata])
        return path, original, metadata

    def test_malformed_matching_snapshot_item_keeps_raw_record_pending(self):
        path, original, metadata = self.seed_missing_summary_metadata()
        for field, value in (("title", None), ("summary", 42), ("publishedAt", {"bad": True}),
                             ("publishedAt", "2026-02-30"), ("publishedAt", "")):
            with self.subTest(field=field, value=value):
                snapshot_fixtures.SnapshotTests.cache_seed(self, [{**metadata, field: value}])
                result = ev.collect(self.root, DATE, client=self.client(), probe=False)
                item = next(iter(result["items"].values()))
                self.assertEqual(item["metadata_evidence"]["status"], "unavailable")
                self.assertIn("local_snapshot_item_invalid", item["metadata_evidence"]["reason"])
                fact = gen.trusted_facts(self.root, DATE, src.verify(self.root, DATE))[0]
                self.assertEqual(fact["metadata_status"], "pending")
                self.assertEqual(fact["aihot_summary"], "")
                self.assertEqual(path.read_bytes(), original)

    def test_optional_publication_date_is_bound_to_upstream_on_reload(self):
        _, _, metadata = self.seed_missing_summary_metadata(remove_date=True)
        for date in (None, "2026-12-02", "2026-12-02T08:00:00Z", "2026-12-02T08:00:00.25+08:00"):
            with self.subTest(date=date):
                snapshot_fixtures.SnapshotTests.cache_seed(self, [{**metadata, "publishedAt": date}])
                ev.collect(self.root, DATE, client=self.client(), probe=False)
                states = src.verify(self.root, DATE)
                fact = gen.trusted_facts(self.root, DATE, states)[0]
                self.assertEqual(fact["published_at"], date)
                self.assertEqual(fact["metadata_status"], "complete")
                headline = gen._headline({**fact, "priority": "P2", "suggested_pool": "product",
                                          "content_tags": ["agent"], "reading_pack_status": "not_selected"}, False)
                self.assertIn("新闻日期：" + (date[:10] if date else "未披露"), headline)
                evidence_path = ev.manifest_path(self.root, DATE)
                evidence = src.read_json(evidence_path)
                item = next(iter(evidence["items"].values()))
                item["metadata_evidence"]["published_at"] = "2026-12-01"
                item["evidence_sha256"] = ev.value_hash({k: v for k, v in item.items() if k != "evidence_sha256"})
                src.write_json(evidence_path, evidence)
                fact = gen.trusted_facts(self.root, DATE, states)[0]
                self.assertIsNone(fact["published_at"])
                self.assertEqual(fact["metadata_status"], "pending")

    def test_optional_publication_date_rejects_basic_and_week_forms(self):
        _, _, metadata = self.seed_missing_summary_metadata(remove_date=True)
        for date in ("20261202", "2026-W49-3"):
            with self.subTest(date=date):
                snapshot_fixtures.SnapshotTests.cache_seed(self, [{**metadata, "publishedAt": date}])
                ev.collect(self.root, DATE, client=self.client(), probe=False)
                fact = gen.trusted_facts(self.root, DATE, src.verify(self.root, DATE))[0]
                self.assertEqual(fact["metadata_status"], "pending")
                self.assertIn("local_snapshot_item_invalid", fact["metadata_evidence"]["reason"])
                self.assertIsNone(fact["published_at"])

    def test_metadata_url_binding_keeps_arxiv_versions_and_normalizes_tracking(self):
        cases = (
            ("https://example.com/article?utm_source=feed", "https://example.com/article"),
            ("https://arxiv.org/abs/2410.01234v2", "https://export.arxiv.org/abs/2410.01234v2"),
        )
        for url, matching_url in cases:
            with self.subTest(url=url):
                _, _, metadata = self.seed_missing_summary_metadata(url, remove_date=True)
                matching = {**metadata, "url": matching_url, "publishedAt": "2026-12-01"}
                snapshot_fixtures.SnapshotTests.cache_seed(self, [matching])
                result = ev.collect(self.root, DATE, client=self.client(), probe=False)
                fact = gen.trusted_facts(self.root, DATE, src.verify(self.root, DATE))[0]
                self.assertEqual(fact["display_summary"], matching["summary"])
                self.assertEqual(fact["published_at"], "2026-12-01")

        wrong = {**matching, "url": matching_url.replace("v2", "v1")}
        self.assertEqual(gen.canonical(url), gen.canonical(wrong["url"]))
        snapshot_fixtures.SnapshotTests.cache_seed(self, [wrong])
        # Simulate a legacy manifest that accepted the versionless canonical match.
        receipt = src.read_json(self.cache / "aihot-selected-bootstrap.receipt.json")
        item = result["items"][gen.canonical(url)]
        item["metadata_evidence"].update(original_url=wrong["url"], snapshot_sha256=receipt["sha256"])
        item["evidence_sha256"] = ev.value_hash({k: v for k, v in item.items() if k != "evidence_sha256"})
        src.write_json(ev.manifest_path(self.root, DATE), result)
        states = src.verify(self.root, DATE)
        for recollect in (False, True):
            if recollect:
                ev.collect(self.root, DATE, client=self.client(), probe=False)
            fact = gen.trusted_facts(self.root, DATE, states)[0]
            self.assertEqual(fact["metadata_status"], "pending")
            self.assertEqual(fact["display_summary"], "")
            self.assertIsNone(fact["published_at"])

    def test_malformed_optional_snapshot_receipt_keeps_pending_record_visible(self):
        path, original, _metadata = self.seed_missing_summary_metadata()
        receipt = self.root / "state/daily/http-cache/aihot-selected-bootstrap.receipt.json"
        receipt.write_text("not valid JSON")
        result = ev.collect(self.root, DATE, client=self.client(), probe=False)
        item = next(iter(result["items"].values()))
        self.assertEqual(item["metadata_evidence"]["status"], "unavailable")
        self.assertIn("local_snapshot_metadata_invalid", item["metadata_evidence"]["reason"])
        self.assertEqual(path.read_bytes(), original)

    def test_bounded_failed_retry_advances_past_earlier_static_failures(self):
        self.raw()
        path = self.root / "state/daily/active" / (DATE + "-aihot-raw.json")
        raw = src.read_json(path)
        seed = raw["items"][0]
        raw["items"] = [{**seed, "id": "item-" + str(i), "url": "https://example.com/article-" + str(i)} for i in range(51)]
        path.write_text(json.dumps(raw))
        manifest_path = path.with_name(DATE + "-ingest-manifest.json")
        manifest = src.read_json(manifest_path)
        manifest["sources"]["aihot"]["sha256"] = src.digest(path.read_bytes())
        src.write_json(manifest_path, manifest)
        original = path.read_bytes()
        calls = []
        client = self.client(lambda url, addresses: calls.append(url) or src.HttpResponse(200, {"Content-Type": "text/html"}, b"<html>Loading...</html>", url))
        ev.collect(self.root, DATE, client=client, max_requests=100)
        calls.clear()
        ev.collect(self.root, DATE, client=client, retry_failed=True, max_requests=50)
        self.assertEqual(len(calls), 50)
        calls.clear()
        result = ev.collect(self.root, DATE, client=client, retry_failed=True, max_requests=50)
        self.assertEqual(len(calls), 50)
        self.assertTrue(all(item["original_verification"]["attempts"] >= 2 for item in result["items"].values()))
        self.assertEqual(path.read_bytes(), original)

    def test_local_receipted_metadata_enriches_only_exact_ids_and_original_urls(self):
        path, original, metadata = self.seed_missing_summary_metadata()
        result = ev.collect(self.root, DATE, client=self.client(), probe=False)
        fact = gen.trusted_facts(self.root, DATE, src.verify(self.root, DATE))[0]
        self.assertEqual(fact["aihot_summary"], metadata["summary"])
        self.assertEqual(fact["metadata_status"], "complete")
        self.assertEqual(fact["summary_origin"], "current_selected_metadata")
        self.assertEqual(fact["metadata_evidence"]["checked_at"], "2026-12-15T08:00:00Z")
        self.assertEqual(fact["source_evidence"][0]["display_summary"], "")
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(ev.load(self.root, DATE), result)

    def test_aggregator_permalink_never_becomes_original_verification(self):
        client = self.client(lambda *_: self.fail("aggregator permalink must not be probed as original"))
        checked = client.probe("https://aihot.news/items/actual-id")
        self.assertEqual(checked["status"], "content_unavailable")
        self.assertEqual(checked["reason"], "aggregator_permalink_is_not_original_content")

    def test_aggregator_aliases_and_subdomains_are_rejected_before_resolution(self):
        client = self.client(lambda *_: self.fail("aggregator content must never be requested"))
        client.resolver = lambda *_a, **_k: self.fail("aggregator aliases require no resolution")
        for host in ("www.aihot.news", "AIHOT.NEWS", "aihot.news.", "WWW.AIHOT.NEWS.", "mirror.aihot.news", "nested.mirror.aihot.news.", "www.aihot.virxact.com", "mirror.aihot.virxact.com."):
            url = "https://" + host + "/items/actual-id"
            with self.subTest(host=host):
                checked = client.probe(url)
                self.assertEqual(checked["status"], "content_unavailable")
                self.assertEqual(checked["reason"], "aggregator_permalink_is_not_original_content")
                self.assertEqual(checked["requested_url"], url)

    def test_redirects_to_aggregator_aliases_are_rejected_before_destination_request(self):
        for host in ("www.aihot.news", "AIHOT.NEWS.", "mirror.aihot.news", "www.aihot.virxact.com."):
            calls = []
            target = "https://" + host + "/items/actual-id"
            def redirect(url, addresses):
                calls.append(url)
                return src.HttpResponse(302, {"Location": target}, b"", url)
            with self.subTest(host=host):
                checked = self.client(redirect).probe("https://example.com/article")
                self.assertEqual(calls, ["https://example.com/article"])
                self.assertEqual(checked["reason"], "aggregator_redirect_is_not_original_content")
                self.assertEqual(checked["blocked_redirect_url"], target)

    def test_corrupt_optional_metadata_does_not_block_complete_raw_worker_publication(self):
        self.raw()
        raw_path = self.root / "state/daily/active" / (DATE + "-aihot-raw.json")
        original = raw_path.read_bytes()
        receipt = self.root / "state/daily/http-cache/aihot-selected-bootstrap.receipt.json"
        src.write_json(receipt, {"complete": True, "sha256": "missing-body"})
        runtime = FakeRuntime()
        worker = self.worker(runtime=runtime, evidence_collector=lambda root, day: ev.collect(root, day, client=self.client()))
        worker.enqueue(DATE)
        with patch.object(ev, "_metadata_snapshot", side_effect=AssertionError("complete raw facts do not consume metadata cache")):
            worker.recover(DATE)
        self.assertEqual(worker.load(DATE)["report"]["status"], "published")
        link = json.loads((worker.daily / "active" / (DATE + "-links.jsonl")).read_text())
        self.assertEqual(link["metadata_status"], "complete")
        self.assertEqual(link["raw_sha256"], src.digest(original))
        self.assertEqual(raw_path.read_bytes(), original)

    def test_required_corrupt_metadata_keeps_missing_summary_visible_pending_and_idempotent(self):
        self.raw()
        raw_path = self.root / "state/daily/active" / (DATE + "-aihot-raw.json")
        raw = src.read_json(raw_path)
        raw["items"][0]["summary"] = ""
        src.write_json(raw_path, raw)
        manifest_path = raw_path.with_name(DATE + "-ingest-manifest.json")
        manifest = src.read_json(manifest_path)
        manifest["sources"]["aihot"]["sha256"] = src.digest(raw_path.read_bytes())
        src.write_json(manifest_path, manifest)
        original = raw_path.read_bytes()
        receipt_path = self.root / "state/daily/http-cache/aihot-selected-bootstrap.receipt.json"
        src.write_json(receipt_path, {"complete": True, "sha256": "missing-body"})
        client = self.client()
        first = ev.collect(self.root, DATE, client=client)
        evidence_bytes = ev.manifest_path(self.root, DATE).read_bytes()
        runtime = FakeRuntime()
        worker = self.worker(runtime=runtime)
        worker.enqueue(DATE)
        worker.recover(DATE, report_only=True)
        self.assertEqual(worker.load(DATE)["report"]["status"], "published")
        link = json.loads((worker.daily / "active" / (DATE + "-links.jsonl")).read_text())
        self.assertEqual(link["title"], raw["items"][0]["title"])
        self.assertEqual(link["original_url"], raw["items"][0]["url"])
        self.assertEqual(link["metadata_status"], "pending")
        self.assertEqual(link["aihot_summary"], "")
        self.assertEqual(link["aihot_summary_status"], "pending_metadata")
        self.assertEqual(link["reading_pack_status"], "not_selected")
        self.assertIn("local_snapshot_metadata_invalid", link["metadata_evidence"]["reason"])
        self.assertIn("missing", link["metadata_evidence"]["reason"])
        self.assertEqual(link["raw_sha256"], src.digest(original))
        self.assertEqual(raw_path.read_bytes(), original)
        self.assertEqual(ev.collect(self.root, DATE, client=client), first)
        self.assertEqual(ev.manifest_path(self.root, DATE).read_bytes(), evidence_bytes)
        for receipt in ([], None, {"complete": True, "sha256": "mismatch"}):
            with self.subTest(receipt=receipt):
                src.write_json(receipt_path, receipt)
                pending = ev.collect(self.root, DATE, client=client)
                self.assertEqual(next(iter(pending["items"].values()))["metadata_evidence"]["status"], "unavailable")

    def test_previously_verified_metadata_loses_summary_when_cache_receipts_break(self):
        self.seed_missing_summary_metadata()
        ev.collect(self.root, DATE, client=self.client(), probe=False)
        cache_receipt = src.read_json(self.cache / "aihot-selected-bootstrap.receipt.json")
        (self.root / cache_receipt["pages"][0]["path"]).write_bytes(b"corrupt")
        fact = gen.trusted_facts(self.root, DATE, src.verify(self.root, DATE))[0]
        self.assertEqual(fact["metadata_status"], "pending")
        self.assertEqual(fact["aihot_summary"], "")
        self.assertEqual(fact["display_summary"], "")
        self.assertEqual(fact["aihot_summary_status"], "pending_metadata")
        self.assertIn("checksum mismatch", fact["metadata_evidence"]["reason"])
        result = ev.collect(self.root, DATE, client=self.client(), probe=False)
        persisted = src.read_json(ev.manifest_path(self.root, DATE))
        self.assertEqual(result, persisted)
        item = next(iter(persisted["items"].values()))
        self.assertNotIn("summary", item["metadata_evidence"])
        self.assertEqual(item["evidence_sha256"], ev.value_hash({k: v for k, v in item.items() if k != "evidence_sha256"}))

    def test_normal_worker_collects_evidence_and_report_only_never_probes(self):
        self.require()
        self.raw()
        calls = []
        def collector(root, day):
            calls.append(day)
            return ev.collect(root, day, client=self.client())
        worker = self.worker(runtime=FakeRuntime(), evidence_collector=collector)
        worker.enqueue(DATE)
        worker.recover(DATE)
        self.assertEqual(calls, [DATE])
        self.assertEqual(worker.load(DATE)["report"]["status"], "published")
        worker.recover(DATE, report_only=True)
        self.assertEqual(calls, [DATE])

    def test_mismatched_metadata_is_discarded_and_item_checksums_remain_strict(self):
        self.seed_missing_summary_metadata()
        ev.collect(self.root, DATE, client=self.client(), probe=False)
        path = ev.manifest_path(self.root, DATE)
        value = src.read_json(path)
        item = next(iter(value["items"].values()))
        item["metadata_evidence"]["summary"] = "Unreceipted replacement summary"
        item["evidence_sha256"] = ev.value_hash({k: v for k, v in item.items() if k != "evidence_sha256"})
        src.write_json(path, value)
        checked = next(iter(ev.load(self.root, DATE)["items"].values()))
        self.assertEqual(checked["metadata_evidence"]["status"], "unavailable")
        self.assertNotIn("summary", checked["metadata_evidence"])
        self.assertIn("does not match receipted upstream item", checked["metadata_evidence"]["reason"])
        fact = gen.trusted_facts(self.root, DATE, src.verify(self.root, DATE))[0]
        self.assertEqual(fact["metadata_status"], "pending")
        self.assertEqual(fact["display_summary"], "")
        item["raw_sha256"] = "changed-source-hash"
        src.write_json(path, value)
        with self.assertRaisesRegex(src.SourceError, "item checksum mismatch"):
            ev.load(self.root, DATE)
        item["evidence_sha256"] = ev.value_hash({k: v for k, v in item.items() if k != "evidence_sha256"})
        src.write_json(path, value)
        with self.assertRaisesRegex(src.SourceError, "source binding mismatch"):
            gen.trusted_facts(self.root, DATE, src.verify(self.root, DATE))

    def test_failed_retry_request_survives_collection_failure(self):
        self.raw()
        def unavailable(*_args, **_kwargs):
            raise src.SourceError("transport", "offline fixture")
        worker = self.worker(runtime=FakeRuntime(), evidence_collector=unavailable)
        worker.enqueue(DATE)
        worker.control("retry", DATE, "job")
        worker.recover(DATE)
        self.assertTrue(worker.load(DATE)["retry_failed_evidence"])
        self.assertEqual(worker.load(DATE)["report"]["status"], "pending")
        worker.evidence_collector = lambda root, day, **kwargs: ev.collect(root, day, client=self.client(), **kwargs)
        worker.recover(DATE)
        self.assertNotIn("retry_failed_evidence", worker.load(DATE))
        self.assertEqual(worker.load(DATE)["report"]["status"], "published")

    def test_explicit_failed_retry_reuses_successful_evidence_and_valid_raw(self):
        self.raw()
        raw_path = self.root / "state/daily/active" / (DATE + "-aihot-raw.json")
        raw = src.read_json(raw_path)
        raw["items"].append({**raw["items"][0], "id": "a2", "url": "https://example.com/failed"})
        src.write_json(raw_path, raw)
        manifest_path = raw_path.with_name(DATE + "-ingest-manifest.json")
        manifest = src.read_json(manifest_path)
        manifest["sources"]["aihot"]["sha256"] = src.digest(raw_path.read_bytes())
        src.write_json(manifest_path, manifest)
        original = raw_path.read_bytes()
        calls = []
        def transport(url, addresses):
            calls.append(url)
            body = b"<html>Loading...</html>" if url.endswith("/failed") else ARTICLE
            return src.HttpResponse(200, {"Content-Type": "text/html"}, body, url)
        client = self.client(transport)
        first = ev.collect(self.root, DATE, client=client)
        successful = next(item["original_verification"] for item in first["items"].values() if item["original_verification"]["status"] == "verified_content")
        calls.clear()
        ev.collect(self.root, DATE, client=client)
        self.assertEqual(calls, [])
        before = ev.fingerprint(self.root, DATE)
        retried = ev.collect(self.root, DATE, client=client, retry_failed=True)
        self.assertEqual(calls, ["https://example.com/failed"])
        self.assertEqual(ev.fingerprint(self.root, DATE), before)
        self.assertEqual(next(item["original_verification"] for item in retried["items"].values() if item["original_verification"]["status"] == "verified_content"), successful)
        self.assertEqual(raw_path.read_bytes(), original)

    def test_job_retry_rechecks_static_original_failures_only_after_explicit_control(self):
        self.raw()
        raw_path = self.root / "state/daily/active" / (DATE + "-aihot-raw.json")
        original = raw_path.read_bytes()
        client = self.client(lambda url, addresses: src.HttpResponse(200, {"Content-Type": "text/html"}, b"<html>Loading...</html>", url))
        ev.collect(self.root, DATE, client=client)
        calls = []
        client.transport = lambda url, addresses: calls.append(url) or src.HttpResponse(200, {"Content-Type": "text/html"}, ARTICLE, url)
        def collector(root, day, **kwargs):
            return ev.collect(root, day, client=client, **kwargs)
        worker = self.worker(runtime=FakeRuntime(), evidence_collector=collector,
                             fetch=lambda *_a, **_k: self.fail("valid raw must be reused"))
        worker.enqueue(DATE)
        worker.recover(DATE)
        self.assertEqual(calls, [])
        worker.control("retry", DATE, "job")
        worker.recover(DATE, report_only=True)
        self.assertTrue(worker.load(DATE)["retry_failed_evidence"])
        worker.recover(DATE, source_only=True)
        self.assertEqual(calls, [])
        worker.recover(DATE)
        self.assertEqual(calls, ["https://example.com/agent?utm_source=x"])
        self.assertNotIn("retry_failed_evidence", worker.load(DATE))
        self.assertEqual(next(iter(ev.load(self.root, DATE)["items"].values()))["original_verification"]["status"], "verified_content")
        self.assertEqual(raw_path.read_bytes(), original)
        worker.recover(DATE)
        self.assertEqual(len(calls), 1)

    def test_explicit_failed_retry_covers_login_redirect_and_early_transient_outcomes(self):
        self.raw()
        for response in (src.HttpResponse(200, {"Content-Type": "text/html"}, b'<title>Sign in</title><input type="password">', ""),
                         src.HttpResponse(302, {"Location": "https://unrelated.example.net/"}, b"", ""),
                         src.HttpResponse(503, {"Retry-After": "3600"}, b"down", "")):
            with self.subTest(status=response.status):
                ev.collect(self.root, DATE, client=self.client(lambda *_: response), refresh=True)
                calls = []
                client = self.client(lambda url, addresses: calls.append(url) or src.HttpResponse(200, {"Content-Type": "text/html"}, ARTICLE, url))
                ev.collect(self.root, DATE, client=client)
                self.assertEqual(calls, [])
                ev.collect(self.root, DATE, client=client, retry_failed=True)
                self.assertEqual(len(calls), 1)

    def test_identical_success_reprobe_preserves_meaningful_fingerprint(self):
        self.collect()
        before = ev.fingerprint(self.root, DATE)
        receipts = ev.receipt_fingerprint(self.root, DATE)
        with patch.object(src, "utc_now", return_value=datetime.now(timezone.utc) + timedelta(seconds=60)):
            ev.collect(self.root, DATE, client=self.client(), refresh=True)
        self.assertEqual(ev.fingerprint(self.root, DATE), before)
        self.assertNotEqual(ev.receipt_fingerprint(self.root, DATE), receipts)

    def test_successful_title_changes_matter_but_unextracted_markup_does_not(self):
        self.collect()
        before = ev.fingerprint(self.root, DATE)
        receipts = ev.receipt_fingerprint(self.root, DATE)
        def refresh(body):
            client = self.client(lambda u, a: src.HttpResponse(200, {"Content-Type": "text/html"}, body, u))
            ev.collect(self.root, DATE, client=client, refresh=True)
        refresh(ARTICLE + b"<!-- request-id: 42 -->")
        self.assertEqual(ev.fingerprint(self.root, DATE), before)
        self.assertNotEqual(ev.receipt_fingerprint(self.root, DATE), receipts)
        refresh(ARTICLE.replace(b"Agent workflow engineering", b"New article title"))
        self.assertNotEqual(ev.fingerprint(self.root, DATE), before)

    def test_due_503_retry_with_new_error_body_does_not_regenerate(self):
        self.raw()
        now = datetime.now(timezone.utc)
        bodies = iter((b"request-id: one", b"request-id: two"))
        client = self.client(lambda u, a: src.HttpResponse(503, {}, next(bodies), u))
        runtime = FakeRuntime()
        worker = self.worker(runtime=runtime, evidence_collector=lambda root, day: ev.collect(root, day, client=client))
        worker.enqueue(DATE)
        with patch.object(src, "utc_now", return_value=now):
            worker.recover(DATE)
        report = worker.load(DATE)["report"]
        first = next(iter(ev.load(self.root, DATE)["items"].values()))["original_verification"]
        with patch.object(src, "utc_now", return_value=now + timedelta(seconds=61)):
            worker.recover(DATE)
        second = next(iter(ev.load(self.root, DATE)["items"].values()))["original_verification"]
        self.assertEqual((first["status"], second["status"]), ("server_error", "server_error"))
        for checked, body in ((first, b"request-id: one"), (second, b"request-id: two")):
            self.assertEqual(checked["response_sha256"], src.digest(body))
        self.assertNotEqual(first["receipt_path"], second["receipt_path"])
        self.assertEqual(runtime.calls, 1)
        self.assertEqual(report["revision"], 1)
        self.assertEqual(worker.load(DATE)["report"], report)

    def test_prepare_only_cli_stays_local_and_validates_range(self):
        self.require()
        self.raw()
        cli = self.code / "scripts/daily-evidence.py"
        result = subprocess.run([sys.executable, str(cli), "--data-root", str(self.root), "--date", DATE,
                                 "--prepare-only", "--retry-failed"], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["original_verification"], {"unverified": 1})
        for extra in (["--date", "2026-11-29"], ["--date", DATE, "--max-requests", "-1"]):
            bad = subprocess.run([sys.executable, str(cli), "--data-root", str(self.root), *extra,
                                  "--prepare-only"], capture_output=True, text=True)
            self.assertEqual(bad.returncode, 2)

    def test_model_stage_bounds_excerpt_and_published_fact_keeps_receipted_text(self):
        self.require()
        self.raw()
        article = ARTICLE.replace(b"</article>", b"<p>" + b"Additional documented source evidence. " * 300 + b"</p></article>")
        ev.collect(self.root, DATE, client=self.client(lambda u, a: src.HttpResponse(200, {"Content-Type": "text/html"}, article, u)))
        runtime = FakeRuntime()
        real_run = runtime.run
        def inspect(args, **kwargs):
            facts = src.read_json(Path(kwargs["cwd"]) / "facts.json")
            checked = facts[0]["original_verification"]
            self.assertEqual(len(checked["extracted_text"]), 4000)
            self.assertTrue(checked["excerpt_truncated"])
            self.assertGreater(checked["full_extracted_characters"], 4000)
            self.assertIn("page_title", checked)
            return real_run(args, **kwargs)
        runtime.run = inspect
        worker = self.worker(runtime=runtime)
        worker.enqueue(DATE)
        worker.recover(DATE, report_only=True)
        link = json.loads((worker.daily / "active" / (DATE + "-links.jsonl")).read_text())
        self.assertGreater(len(link["original_verification"]["extracted_text"]), 4000)

    def test_changed_receipt_or_evidence_during_generation_never_publishes(self):
        value = self.collect()
        runtime = FakeRuntime()
        original_run = runtime.run
        def mutate(args, **kwargs):
            result = original_run(args, **kwargs)
            path = ev.manifest_path(self.root, DATE)
            path.write_bytes(path.read_bytes() + b" ")
            return result
        runtime.run = mutate
        worker = self.worker(runtime=runtime)
        worker.enqueue(DATE)
        worker.recover(DATE, report_only=True)
        self.assertEqual(worker.load(DATE)["report"]["status"], "failed")
        self.assertFalse((worker.daily / "active" / (DATE + "-links.jsonl")).exists())
        checked = next(iter(value["items"].values()))["original_verification"]
        receipt = src.read_json(self.root / checked["receipt_path"])
        (self.root / receipt["body_path"]).write_bytes(b"tampered")
        with self.assertRaises(src.SourceError):
            ev.load(self.root, DATE)


if __name__ == "__main__":
    unittest.main()
