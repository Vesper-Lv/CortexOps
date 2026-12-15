"""Historical snapshot recovery never claims historic selected membership."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from lib import daily_sources as src

DAY = "2026-11-30"
class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.cache = self.root / "state/daily/http-cache"
        self.report = {"report": {"date": DAY, "windowStart": "2026-11-29T00:00:00Z", "windowEnd": "2026-11-30T00:00:00Z", "sections": [], "highlights": [], "flashes": []}}
    def tearDown(self):
        self.tmp.cleanup()
    def item(self, identity, published="2026-11-29T08:00:00Z", **extra):
        return {"id": identity, "title": "Source fact", "url": "https://example.org/" + identity, "summary": "Exact source summary", "publishedAt": published, **extra}
    def cache_seed(self, items):
        snapshot = {"schemaVersion": 1, "asOf": "2026-12-15T08:00:00Z", "fields": "default", "cursor": "bootstrap", "hasMore": False, "nextPage": None, "count": len(items), "items": items}
        body = json.dumps(snapshot).encode()
        page = self.root / "state/daily/responses/selected-bootstrap/page-0001.json"
        src.atomic_write(page, body)
        src.atomic_write(self.cache / "aihot-selected-bootstrap.json", body)
        src.write_json(self.cache / "aihot-selected-bootstrap.receipt.json", {"complete": True, "fetched_at": "2026-12-15T08:00:00Z", "sha256": src.digest(body), "asOf": snapshot["asOf"], "cursor": "bootstrap", "count": len(items), "pages": [{"path": str(page.relative_to(self.root)), "sha256": src.digest(body), "url": "https://aihot.news/api/v1/selected/snapshot?fields=default&limit=1000"}]})
    def client(self, more=None):
        self.calls = []
        def serve(url, headers):
            self.calls.append(url)
            body = self.report if "/dailies/" in url else more(url)
            return src.HttpResponse(200, {}, json.dumps(body).encode(), url)
        return src.HttpClient(self.cache, serve)
    def test_cached_bootstrap_filters_upstream_window_and_reuses_without_snapshot_network(self):
        self.cache_seed([self.item("inside"), self.item("older", "2026-11-28T23:59:59Z"), self.item("end", "2026-11-30T00:00:00Z"), self.item("discovered", None, discoveredAt="2026-11-29T20:00:00Z"), self.item("bad", "unparseable")])
        body, mode = src._fetch_aihot(self.root, DAY, True, self.client())
        self.assertEqual(mode, "historical_snapshot_reconstruction")
        mapped = src.aihot_items(json.loads(body), DAY)
        self.assertEqual([i["id"] for i in mapped], ["inside", "discovered"])
        self.assertEqual(mapped[1]["time_basis"], "discoveredAt")
        self.assertIsNone(mapped[1]["publishedAt"])
        self.assertEqual(mapped[0]["summary_origin"], mode)
        self.assertEqual(len(self.calls), 1)
        path = self.root / "state/daily/active" / (DAY + "-aihot-raw.json")
        src.atomic_write(path, body)
        state = src.inspect_sources(self.root, DAY)["aihot"]
        self.assertEqual(state["status"], "ok")
        self.assertEqual(state["fetch_mode"], mode)
        self.assertTrue(list((self.root / "state/daily/responses" / DAY / "aihot").glob("*.json")))
    def test_new_bootstrap_pages_once_and_receipt_is_validated_before_reuse(self):
        def pages(url):
            first = "page=" not in url
            return {"schemaVersion": 1, "asOf": "2026-12-15T08:00:00Z", "fields": "default", "cursor": "bootstrap", "hasMore": first, "nextPage": "opaque" if first else None, "items": [self.item("one" if first else "two")]}
        client = self.client(pages)
        body, mode = src._fetch_aihot(self.root, DAY, True, client)
        self.assertEqual(src.validate_raw("aihot", body, DAY), 2)
        self.assertEqual(len(self.calls), 3)
        again, _ = src._fetch_aihot(self.root, DAY, True, client)
        self.assertEqual(len(self.calls), 4) # only daily digest repeated; snapshot remains shared
        receipt = src.read_json(self.cache / "aihot-selected-bootstrap.receipt.json")
        self.assertTrue(receipt["complete"])
        self.assertEqual(len(receipt["pages"]), 2)
        page = self.root / receipt["pages"][0]["path"]
        page.write_text("corrupt")
        with self.assertRaises(src.SourceError):
            src._fetch_aihot(self.root, DAY, True, client)
        self.assertEqual(len(self.calls), 5)
    def test_empty_snapshot_window_stays_blocked_and_bad_report_window_cannot_fallback(self):
        self.cache_seed([self.item("outside", "2026-12-10T00:00:00Z")])
        with self.assertRaises(src.SourceError) as caught:
            src._fetch_aihot(self.root, DAY, True, self.client())
        self.assertEqual(caught.exception.kind, "empty")
        del self.report["report"]["windowEnd"]
        with self.assertRaises(src.SourceError):
            src._fetch_aihot(self.root, DAY, True, self.client())

    def test_fresh_terminal_page_with_continuation_is_not_complete(self):
        def page(url):
            return {"schemaVersion": 1, "asOf": "2026-12-15T08:00:00Z", "fields": "default", "cursor": "bootstrap", "hasMore": False, "nextPage": "contradiction", "items": [self.item("one")]}
        with self.assertRaises(src.SourceError):
            src._selected_bootstrap(self.root, self.client(page))
        self.assertFalse(src.read_json(self.cache / "aihot-selected-bootstrap.receipt.json", {}).get("complete", False))

    def test_cached_original_page_cursor_and_terminal_flags_are_authoritative(self):
        for field, value in (("cursor", "different-watermark"), ("hasMore", True), ("nextPage", "unexpected")):
            with self.subTest(field=field):
                self.cache_seed([self.item("one")])
                receipt_path = self.cache / "aihot-selected-bootstrap.receipt.json"
                receipt = src.read_json(receipt_path)
                path = self.root / receipt["pages"][0]["path"]
                page = src.read_json(path)
                page[field] = value
                src.write_json(path, page)
                receipt["pages"][0]["sha256"] = src.digest(path.read_bytes())
                src.write_json(receipt_path, receipt)
                with self.assertRaises(src.SourceError):
                    src._selected_bootstrap(self.root, self.client())
                self.assertEqual(self.calls, [])

    def test_terminal_page_receipt_is_finalized_after_crash_without_http(self):
        self.cache_seed([self.item("one")])
        receipt_path = self.cache / "aihot-selected-bootstrap.receipt.json"
        receipt = src.read_json(receipt_path)
        receipt.update(complete=False, nextPage=None)
        receipt.pop("sha256")
        receipt.pop("count")
        src.write_json(receipt_path, receipt)
        (self.cache / "aihot-selected-bootstrap.json").unlink()
        client = src.HttpClient(self.cache, lambda *_: self.fail("terminal evidence must finalize without HTTP"))
        snapshot, complete = src._selected_bootstrap(self.root, client)
        self.assertTrue(complete["complete"])
        self.assertEqual([row["id"] for row in snapshot["items"]], ["one"])
        self.assertEqual(len(complete["pages"]), 1)

    def test_cached_continuation_url_must_match_previous_original_token(self):
        def pages(url):
            first = "page=" not in url
            return {"schemaVersion": 1, "asOf": "2026-12-15T08:00:00Z", "fields": "default", "cursor": "bootstrap", "hasMore": first, "nextPage": "actual-token" if first else None, "items": [self.item("one" if first else "two")]}
        src._selected_bootstrap(self.root, self.client(pages))
        receipt_path = self.cache / "aihot-selected-bootstrap.receipt.json"
        receipt = src.read_json(receipt_path)
        receipt["pages"][1]["url"] = "https://aihot.news/api/v1/selected/snapshot?fields=default&limit=1000&page=wrong-token"
        src.write_json(receipt_path, receipt)
        with self.assertRaises(src.SourceError):
            src._selected_bootstrap(self.root, self.client())
        self.assertEqual(self.calls, [])

if __name__ == "__main__":
    unittest.main()
