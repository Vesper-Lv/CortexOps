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
        private = ev.OriginalClient(resolver=lambda *a, **k: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.1", 443))])
        self.assertEqual(private.probe("https://example.com/")["status"], "redirect_error")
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


    def test_local_receipted_metadata_enriches_only_exact_ids_and_original_urls(self):
        self.require()
        self.raw()
        path = self.root / "state/daily/active" / (DATE + "-aihot-raw.json")
        raw = src.read_json(path)
        raw["items"][0]["summary"] = ""
        path.write_text(json.dumps(raw))
        manifest_path = path.with_name(DATE + "-ingest-manifest.json")
        manifest = src.read_json(manifest_path)
        manifest["sources"]["aihot"]["sha256"] = src.digest(path.read_bytes())
        src.write_json(manifest_path, manifest)
        original = path.read_bytes()
        self.cache = self.root / "state/daily/http-cache"
        metadata = {**raw["items"][0], "summary": "Real current upstream summary"}
        snapshot_fixtures.SnapshotTests.cache_seed(self, [metadata])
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

    def test_identical_success_reprobe_preserves_meaningful_fingerprint(self):
        self.collect()
        before = ev.fingerprint(self.root, DATE)
        receipts = ev.receipt_fingerprint(self.root, DATE)
        with patch.object(src, "utc_now", return_value=datetime.now(timezone.utc) + timedelta(seconds=60)):
            ev.collect(self.root, DATE, client=self.client(), refresh=True)
        self.assertEqual(ev.fingerprint(self.root, DATE), before)
        self.assertNotEqual(ev.receipt_fingerprint(self.root, DATE), receipts)

    def test_prepare_only_cli_stays_local_and_validates_range(self):
        self.require()
        self.raw()
        cli = self.code / "scripts/daily-evidence.py"
        result = subprocess.run([sys.executable, str(cli), "--data-root", str(self.root), "--date", DATE,
                                 "--prepare-only"], capture_output=True, text=True)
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
