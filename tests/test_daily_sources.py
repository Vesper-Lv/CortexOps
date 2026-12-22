"""Network-free tests for source validation, reuse and HTTP contracts."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import subprocess
from datetime import datetime, timezone

MODULE = Path(__file__).resolve().parents[1] / "scripts/lib/daily_sources.py"


def load_module():
    if not MODULE.exists():
        return None
    spec = importlib.util.spec_from_file_location("daily_sources", MODULE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class SourceTests(unittest.TestCase):
    def setUp(self):
        self.m = load_module()
        self.assertIsNotNone(self.m, "shared source module has not been implemented")
        self.m.utc_now = lambda: datetime(2026, 12, 1, 4, tzinfo=timezone.utc)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.active = self.root / "state/daily/active"
        self.active.mkdir(parents=True)
        self.date = "2026-12-01"

    def item(self):
        return {"id": "news1", "title": "A real title", "summary": "verbatim summary",
                "links": {"original": "https://example.org/news", "aihot": "https://aihot.news/items/news1"},
                "source": {"name": "Official"}, "publishedAt": "2026-12-01T00:00:00Z"}

    def test_legacy_v1_and_digest_mapping_preserves_summary(self):
        item = self.item()
        v1 = self.m.aihot_items({"items": [item]}, self.date)
        self.assertEqual(v1[0]["url"], item["links"]["original"])
        self.assertEqual(v1[0]["source"], "Official")
        legacy = {"id": "l", "title": "Legacy", "summary": "same", "url": "https://example.org/l", "source": "Blog"}
        self.assertEqual(self.m.aihot_items({"items": [legacy]}, self.date)[0]["summary"], "same")
        digest = {"report": {"date": self.date, "sections": [{"items": [item]}], "highlights": [item], "flashes": []}}
        mapped = self.m.aihot_items(digest, self.date)
        self.assertEqual(len(mapped), 1)
        self.assertEqual(mapped[0]["summary"], item["summary"])
        self.assertEqual(mapped[0]["summary_origin"], "historical_digest")

    def test_wrong_digest_date_rejected(self):
        with self.assertRaises(self.m.SourceError):
            self.m.aihot_items({"report": {"date": "2026-12-02", "sections": [{"items": [self.item()]}]}}, self.date)

    def test_atom_empty_valid_but_html_or_malformed_rejected(self):
        self.assertEqual(self.m.validate_raw("arxiv", b'<feed xmlns="http://www.w3.org/2005/Atom"/>', self.date), 0)
        for raw in (b"<html/>", b"not XML", b'<feed xmlns="wrong"/>'):
            with self.subTest(raw=raw), self.assertRaises(self.m.SourceError):
                self.m.validate_raw("arxiv", raw, self.date)

    def test_atom_api_error_entry_is_not_a_paper(self):
        raw = b'<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://export.arxiv.org/api/errors#incorrect_id_format</id><title>Error</title></entry></feed>'
        with self.assertRaises(self.m.SourceError):
            self.m.validate_raw("arxiv", raw, self.date)

    def test_unbound_or_wrong_date_manifest_never_reuses_legacy_aihot(self):
        legacy = {"id": "l", "title": "Legacy", "summary": "same", "url": "https://example.org/l"}
        (self.active / f"{self.date}-aihot-raw.json").write_text(json.dumps({"items": [legacy]}))
        for manifest in ({"sources": {"aihot": {"status": "ok"}}},
                         {"date": "2026-12-02", "sources": {"aihot": {"status": "ok"}}}):
            (self.active / f"{self.date}-ingest-manifest.json").write_text(json.dumps(manifest))
            with self.subTest(manifest=manifest):
                self.assertNotEqual(self.m.inspect_sources(self.root, self.date)["aihot"]["status"], "ok")

    def test_digest_summaryless_item_is_disclosed_and_not_invented(self):
        self.seed_supplements()
        flash = {**self.item(), "id": "flash", "summary": None}
        raw = {"report": {"date": self.date, "sections": [{"items": [self.item()]}], "flashes": [flash]}}
        (self.active / f"{self.date}-aihot-raw.json").write_text(json.dumps(raw))
        self.m.prefetch(self.root, self.date, historical=True)
        normalized = json.loads((self.active / f"{self.date}-aihot-items.json").read_text())
        self.assertEqual(len(normalized["items"]), 2)
        pending = next(item for item in normalized["items"] if item["id"] == "flash")
        self.assertEqual(pending["summary"], "")
        self.assertEqual(pending["metadata_status"], "pending")
        self.assertEqual(normalized["pending_items"], [{"id": "flash", "reason": "missing_upstream_summary"}])
        self.assertEqual(normalized["excluded_items"], [])

    def test_live_endpoint_cannot_be_used_for_a_past_date(self):
        with self.assertRaises(self.m.SourceError) as caught:
            self.m._fetch_aihot(self.root, "2026-11-30", False, self.m.HttpClient(self.root / "cache"))
        self.assertEqual(caught.exception.kind, "date")

    def test_historical_arxiv_cannot_accept_entries_from_another_day(self):
        raw = b'<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://arxiv.org/abs/2612.00123</id><title>Paper</title><published>2026-12-10T00:00:00Z</published></entry></feed>'
        def serve(url, headers):
            return self.m.HttpResponse(200, {}, raw, url)
        with self.assertRaises(self.m.SourceError) as caught:
            self.m._fetch_arxiv(self.root, self.date, True, self.m.HttpClient(self.root / "cache", serve))
        self.assertEqual(caught.exception.kind, "date")

    def test_curl_ignores_default_config_before_any_other_option(self):
        def run(args, **kwargs):
            self.assertEqual(args[:2], ["curl", "--disable"])
            self.assertNotIn("-L", args)
            self.assertNotIn("--location", args)
            self.assertNotIn("env", kwargs)
            Path(args[args.index("-D") + 1]).write_text("HTTP/2 200\ncontent-type: application/json\n")
            Path(args[args.index("-o") + 1]).write_bytes(b'{"items":[]}')
            return subprocess.CompletedProcess(args, 0, "200", "")
        with patch("subprocess.run", side_effect=run):
            response = self.m.curl_transport("https://aihot.news/api/v1/items", {})
        self.assertEqual(response.body, b'{"items":[]}')

    def test_redirect_requires_trusted_https_and_validates_final(self):
        calls = []
        def transport(url, headers):
            calls.append(url)
            if len(calls) == 1:
                return self.m.HttpResponse(301, {"location": "https://aihot.news/api/v1/items"}, b"", url)
            return self.m.HttpResponse(200, {}, b'{"items":[]}', url)
        client = self.m.HttpClient(self.root / "cache", transport)
        response = client.get("https://aihot.news/api/v1/items?limit=1")
        self.assertEqual(response.status, 200)
        self.assertEqual(len(calls), 2)
        for location in ("http://aihot.news/api/v1/items", "https://evil.example/x", "https://aihot.news/login"):
            def bad(url, headers):
                return self.m.HttpResponse(301, {"location": location}, b"", url)
            with self.subTest(location=location), self.assertRaises(self.m.SourceError):
                self.m.HttpClient(self.root / "cache", bad).get("https://aihot.news/api/v1/items")

    def test_legacy_redirect_is_contract_error_not_ready(self):
        with self.assertRaises(self.m.SourceError) as caught:
            self.m.HttpClient(self.root / "cache").get("https://aihot.virxact.com/api/public/items")
        self.assertEqual(caught.exception.kind, "contract")

    def test_redirect_loop_is_bounded(self):
        calls = []
        def loop(url, headers):
            calls.append(url)
            return self.m.HttpResponse(302, {"location": "https://aihot.news/api/v1/items?x=" + str(len(calls))}, b"", url)
        with self.assertRaises(self.m.SourceError):
            self.m.HttpClient(self.root / "cache", loop).get("https://aihot.news/api/v1/items")
        self.assertLessEqual(len(calls), 4)

    def test_304_only_reuses_exact_validated_cache(self):
        url = "https://aihot.news/api/v1/items?limit=1"
        seen = []
        def cached(url, headers):
            seen.append(headers)
            return self.m.HttpResponse(304, {}, b"", url)
        c = self.m.HttpClient(self.root / "cache", cached)
        with self.assertRaises(self.m.SourceError):
            c.get(url)
        valid = self.m.HttpResponse(200, {"etag": '"v1"'}, json.dumps({"items": [self.item()]}).encode(), url)
        c.remember(valid)
        self.assertEqual(c.get(url).body, valid.body)
        self.assertEqual(seen[-1]["If-None-Match"], '"v1"')
        with self.assertRaises(self.m.SourceError):
            c.get(url + "0")
        for p in (self.root / "cache").glob("*.body"):
            p.write_bytes(b"corrupt")
        with self.assertRaises(self.m.SourceError):
            c.get(url)

    def test_redirect_never_reuses_conditional_cache_of_another_resource(self):
        source = "https://aihot.news/api/v1/items?limit=1"
        target = "https://aihot.news/api/v1/items?limit=2"
        calls = []
        def serve(url, headers):
            calls.append((url, dict(headers)))
            if url == source:
                return self.m.HttpResponse(301, {"location": target}, b"", url)
            return self.m.HttpResponse(304, {}, b"", url)
        client = self.m.HttpClient(self.root / "cache", serve)
        cached = self.m.HttpResponse(200, {"etag": '"resource-a"'}, b'{"items":["resource-a"]}', source)
        client.remember(cached)
        with self.assertRaises(self.m.SourceError) as caught:
            client.get(source)
        self.assertEqual(caught.exception.kind, "cache")
        self.assertEqual(calls[0][1].get("If-None-Match"), '"resource-a"')
        self.assertNotIn("If-None-Match", calls[1][1])
        self.assertEqual(calls[1][0], target)

    def test_malformed_aihot_pagination_persists_failure_and_retains_supplements(self):
        self.seed_supplements()
        def serve(url, headers):
            return self.m.HttpResponse(200, {}, json.dumps({"items": [self.item()], "page": "unexpected"}).encode(), url)
        manifest = self.m.prefetch(self.root, self.date, historical=False, client=self.m.HttpClient(self.root / "cache", serve))
        self.assertFalse(manifest["ready"])
        self.assertEqual(manifest["sources"]["aihot"]["status"], "blocked")
        self.assertEqual(manifest["sources"]["aihot"]["error_kind"], "content")
        persisted = json.loads((self.active / f"{self.date}-ingest-manifest.json").read_text())
        self.assertEqual(persisted["sources"]["github"]["status"], "ok")
        self.assertEqual(persisted["sources"]["arxiv"]["status"], "ok")
        self.assertFalse((self.active / f"{self.date}-aihot-raw.json").exists())

    def test_malformed_github_existing_item_is_invalid_not_crash(self):
        self.seed_supplements()
        p = self.active / f"{self.date}-github-raw.json"
        for value in (None, 12, [], {}):
            p.write_text(json.dumps({"fetched_at": "2026-12-01T01:00:00Z", "items": [{"full_name": "org/repo", "html_url": value}]}))
            with self.subTest(value=value):
                state = self.m.inspect_sources(self.root, self.date)["github"]
                self.assertEqual(state["status"], "pending")
                self.assertEqual(state["error_kind"], "content")

    def test_nonstring_existing_github_timestamps_do_not_abort_collection(self):
        item = {"full_name": "org/repo", "html_url": "https://github.com/org/repo"}
        malformed_values = ({"fetched_at": 42, "items": [item]},
                            {"report_date": self.date, "fetch_mode": "historical_release_events",
                             "repositories_checked": ["org/repo"], "items": [{**item, "published_at": 42}]})
        for malformed in malformed_values:
            with self.subTest(malformed=malformed), tempfile.TemporaryDirectory() as name:
                root = Path(name)
                active = root / "state/daily/active"
                active.mkdir(parents=True)
                (active / f"{self.date}-github-raw.json").write_text(json.dumps(malformed))
                state = self.m.inspect_sources(root, self.date)["github"]
                self.assertEqual(state["status"], "pending")
                self.assertEqual(state["error_kind"], "content")
                calls = []
                def serve(url, headers):
                    calls.append(url)
                    if "aihot" in url:
                        return self.m.HttpResponse(200, {}, json.dumps({"items": [self.item()]}).encode(), url)
                    if "github" in url:
                        return self.m.HttpResponse(503, {}, b"", url)
                    return self.m.HttpResponse(200, {}, b'<feed xmlns="http://www.w3.org/2005/Atom"/>', url)
                result = self.m.prefetch(root, self.date, historical=False, client=self.m.HttpClient(root / "cache", serve))
                self.assertTrue(result["ready"])
                self.assertEqual(result["sources"]["github"]["status"], "retry_wait")
                self.assertEqual(result["sources"]["arxiv"]["status"], "ok")
                persisted = json.loads((active / f"{self.date}-ingest-manifest.json").read_text())
                self.assertEqual(persisted, result)
                self.assertEqual(len(calls), 3)

    def test_nested_malformed_source_shapes_raise_content_errors(self):
        bad_items = [{**self.item(), "links": [], "url": "https://example.org/fallback"},
                     {**self.item(), "source": ["unexpected"]}]
        for item in bad_items:
            with self.subTest(item=item):
                with self.assertRaises(self.m.SourceError) as caught:
                    self.m.aihot_items({"items": [item]}, self.date)
                self.assertEqual(caught.exception.kind, "content")
        for sections in ([None], [{"items": None}], "unexpected"):
            with self.subTest(sections=sections):
                with self.assertRaises(self.m.SourceError) as caught:
                    self.m.aihot_items({"report": {"date": self.date, "sections": sections}}, self.date)
                self.assertEqual(caught.exception.kind, "content")

    def test_malformed_github_fresh_items_persist_failure_and_continue(self):
        for malformed in (None, 12, [], "unexpected", {"full_name": ["org/repo"], "html_url": "https://github.com/org/repo"}):
            with self.subTest(malformed=malformed), tempfile.TemporaryDirectory() as name:
                root = Path(name)
                calls = []
                def serve(url, headers):
                    calls.append(url)
                    if "aihot" in url:
                        body = json.dumps({"items": [self.item()]}).encode()
                    elif "github" in url:
                        body = json.dumps({"items": [malformed]}).encode()
                    else:
                        body = b'<feed xmlns="http://www.w3.org/2005/Atom"/>'
                    return self.m.HttpResponse(200, {}, body, url)
                result = self.m.prefetch(root, self.date, historical=False, client=self.m.HttpClient(root / "cache", serve))
                self.assertTrue(result["ready"])
                self.assertFalse(result["all_complete"])
                self.assertEqual(result["sources"]["github"]["status"], "blocked")
                self.assertEqual(result["sources"]["github"]["error_kind"], "content")
                self.assertEqual(result["sources"]["arxiv"]["status"], "ok")
                persisted = json.loads((root / f"state/daily/active/{self.date}-ingest-manifest.json").read_text())
                self.assertEqual(persisted, result)
                self.assertEqual(len(calls), 3)

    def test_malformed_github_release_items_persist_failure_and_continue(self):
        for malformed in (None, 12, [], "unexpected", {"published_at": []}):
            with self.subTest(malformed=malformed), tempfile.TemporaryDirectory() as name:
                root = Path(name)
                active = root / "state/daily/active"
                active.mkdir(parents=True)
                (active / "2026-11-30-github-raw.json").write_text(json.dumps({"items": [{"full_name": "org/repo"}]}))
                def serve(url, headers):
                    if "aihot" in url:
                        body = json.dumps({"report": {"date": self.date, "sections": [{"items": [self.item()]}]}}).encode()
                    elif "github" in url:
                        body = json.dumps([malformed]).encode()
                    else:
                        body = b'<feed xmlns="http://www.w3.org/2005/Atom"/>'
                    return self.m.HttpResponse(200, {}, body, url)
                result = self.m.prefetch(root, self.date, historical=True, client=self.m.HttpClient(root / "cache", serve))
                self.assertTrue(result["ready"])
                self.assertEqual(result["sources"]["github"]["status"], "blocked")
                self.assertEqual(result["sources"]["github"]["error_kind"], "content")
                self.assertEqual(result["sources"]["arxiv"]["status"], "ok")
                self.assertTrue((active / f"{self.date}-ingest-manifest.json").is_file())

    def test_http_failure_classification(self):
        for status, kind in [(400, "contract"), (404, "contract"), (410, "contract"), (401, "access"), (403, "access"), (429, "rate_limit"), (503, "server")]:
            def fail(url, headers):
                return self.m.HttpResponse(status, {"retry-after": "120"}, b"{}", url)
            with self.subTest(status=status), self.assertRaises(self.m.SourceError) as caught:
                self.m.HttpClient(self.root / "cache", fail).get("https://aihot.news/api/v1/items")
            self.assertEqual(caught.exception.kind, kind)

    def seed_supplements(self):
        github = {"fetched_at": "2026-12-01T01:00:00Z", "items": [{"full_name": "org/repo", "html_url": "https://github.com/org/repo"}]}
        files = {"github": ("github-raw.json", json.dumps(github).encode()),
                 "arxiv": ("arxiv-raw.xml", b'<feed xmlns="http://www.w3.org/2005/Atom"/>')}
        manifest = {"date": self.date, "prefetch_at": "2026-12-01T01:00:00Z", "sources": {}}
        for name, (suffix, body) in files.items():
            path = self.active / f"{self.date}-{suffix}"
            path.write_bytes(body)
            manifest["sources"][name] = {"status": "ok", "sha256": hashlib.sha256(body).hexdigest()}
        (self.active / f"{self.date}-ingest-manifest.json").write_text(json.dumps(manifest))
        return files

    def test_prefetch_fetches_only_missing_and_preserves_raw(self):
        files = self.seed_supplements()
        calls = []
        def serve(url, headers):
            calls.append(url)
            digest = {"report": {"date": self.date, "sections": [{"items": [self.item()]}]}}
            return self.m.HttpResponse(200, {}, json.dumps(digest).encode(), url)
        result = self.m.prefetch(self.root, self.date, historical=True, client=self.m.HttpClient(self.root / "cache", serve))
        self.assertTrue(result["ready"])
        self.assertTrue(result["all_complete"])
        self.assertEqual(len(calls), 1)
        self.assertIn("/dailies/" + self.date, calls[0])
        for name, (suffix, body) in files.items():
            self.assertEqual((self.active / f"{self.date}-{suffix}").read_bytes(), body)
            self.assertTrue(result["sources"][name]["reused"])
        again = self.m.prefetch(self.root, self.date, historical=True, client=self.m.HttpClient(self.root / "cache", serve))
        self.assertTrue(again["ready"])
        self.assertEqual(len(calls), 1)

    def test_missing_supplement_does_not_block_aihot_and_retries_persist(self):
        self.seed_supplements()
        (self.active / f"{self.date}-arxiv-raw.xml").unlink()
        def serve(url, headers):
            if "aihot" in url:
                return self.m.HttpResponse(200, {}, json.dumps({"report": {"date": self.date, "sections": [{"items": [self.item()]}]}}).encode(), url)
            return self.m.HttpResponse(429, {"retry-after": "120"}, b"", url)
        result = self.m.prefetch(self.root, self.date, historical=True, client=self.m.HttpClient(self.root / "cache", serve))
        self.assertTrue(result["ready"])
        self.assertFalse(result["all_complete"])
        self.assertEqual(result["sources"]["arxiv"]["status"], "retry_wait")
        self.assertIsNotNone(result["sources"]["arxiv"]["next_retry_at"])
        self.assertEqual(result["sources"]["github"]["status"], "ok")

    def test_corrupt_or_wrong_date_existing_data_not_reused(self):
        self.seed_supplements()
        p = self.active / f"{self.date}-github-raw.json"
        p.write_text(json.dumps({"fetched_at": "2026-12-15T01:00:00Z", "items": []}))
        result = self.m.inspect_sources(self.root, self.date)
        self.assertNotEqual(result["github"]["status"], "ok")

    def test_v1_pagination_retains_each_original_page(self):
        def serve(url, headers):
            first = "cursor=" not in url
            item = self.item()
            if not first:
                item["id"] = "news2"
            value = {"schemaVersion": 1, "items": [item], "page": {"hasMore": first, "nextCursor": "opaque" if first else None}}
            return self.m.HttpResponse(200, {}, json.dumps(value).encode(), url)
        self.seed_supplements()
        response = self.m.prefetch(self.root, self.date, historical=False, client=self.m.HttpClient(self.root / "cache", serve))
        self.assertEqual(response["sources"]["aihot"]["item_count"], 2)
        raw = json.loads((self.active / f"{self.date}-aihot-raw.json").read_text())
        self.assertEqual(len(raw["pages"]), 2)
        self.assertEqual(len(self.m.aihot_items(raw, self.date)), 2)

    def test_reused_raw_emits_separate_normalized_items(self):
        self.seed_supplements()
        original = json.dumps({"report": {"date": self.date, "sections": [{"items": [self.item()]}]}}).encode()
        (self.active / f"{self.date}-aihot-raw.json").write_bytes(original)
        self.m.prefetch(self.root, self.date, historical=True)
        normalized = json.loads((self.active / f"{self.date}-aihot-items.json").read_text())
        self.assertEqual(normalized["items"][0]["summary"], self.item()["summary"])
        self.assertEqual(normalized["items"][0]["source_url"], self.item()["links"]["aihot"])
        self.assertEqual((self.active / f"{self.date}-aihot-raw.json").read_bytes(), original)

    def test_permanent_source_failure_is_not_automatically_repeated(self):
        self.seed_supplements()
        calls = []
        def fail(url, headers):
            calls.append(url)
            return self.m.HttpResponse(410, {}, b"", url)
        client = self.m.HttpClient(self.root / "cache", fail)
        first = self.m.prefetch(self.root, self.date, historical=True, client=client)
        self.assertEqual(first["sources"]["aihot"]["status"], "blocked")
        self.m.prefetch(self.root, self.date, historical=True, client=client)
        self.assertEqual(len(calls), 1)
        self.m.prefetch(self.root, self.date, historical=True, client=client, force=True)
        self.assertEqual(len(calls), 2)

    def test_shell_entrypoint_and_verifier_use_explicit_data_root(self):
        self.seed_supplements()
        (self.active / f"{self.date}-aihot-raw.json").write_text(json.dumps({"report": {"date": self.date, "sections": [{"items": [self.item()]}]}}))
        scripts = MODULE.parents[1]
        result = subprocess.run(["bash", str(scripts / "codex-daily-prefetch.sh"), self.date, "--data-root", str(self.root)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((self.active / f"{self.date}-aihot-items.json").is_file())


def test_atomic_write_respects_optional_mode(tmp_path):
    module = load_module()
    target = tmp_path / "secret.bin"
    module.atomic_write(target, b"secret", mode=0o600)
    assert (target.stat().st_mode & 0o777) == 0o600


if __name__ == "__main__":
    unittest.main()
