from __future__ import annotations

from datetime import date as Date
import json
from pathlib import Path
import tempfile
import unittest

from scripts.lib import daily_sources as src
from scripts.lib.grok_x_source import (
    GrokXClient,
    MAX_HANDLES_PER_CALL,
    checked_xai_url,
    collect_grok_x,
    load_grok_config,
    normalize_x_url,
    parse_items_json,
)


class GrokXSourceTests(unittest.TestCase):
    def test_default_config_has_valid_20_handles(self):
        cfg = load_grok_config(Path(__file__).resolve().parents[1] / "config/grok-x-prefetch.toml")
        handles = cfg["track_a_curated_handles"]["handles"]
        self.assertEqual(len(handles), 20)
        self.assertLessEqual(len(handles), MAX_HANDLES_PER_CALL)
        self.assertTrue(all(not h.startswith("@") for h in handles))
        self.assertEqual(len(set(handles)), 20)

    def test_host_allowlist_and_url_normalization(self):
        checked_xai_url("https://api.x.ai/v1/responses")
        with self.assertRaises(src.SourceError):
            checked_xai_url("https://proxy.evil.example/v1/responses")
        with self.assertRaises(src.SourceError):
            checked_xai_url("http://api.x.ai/v1/responses")

        self.assertEqual(
            normalize_x_url("https://twitter.com/levie/status/1234567890?s=20"),
            "https://x.com/levie/status/1234567890",
        )
        self.assertEqual(
            normalize_x_url("https://x.com/lennysan/status/999999"),
            "https://x.com/lennysan/status/999999",
        )
        self.assertIsNone(normalize_x_url("https://example.com/blog/ai"))
        self.assertIsNone(normalize_x_url("https://x.com/levie"))

    def test_missing_key_skips_gracefully(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg = Path(__file__).resolve().parents[1] / "config/grok-x-prefetch.toml"
            res = collect_grok_x(root, cfg, api_key="", reference_date=Date(2026, 12, 18))
            self.assertEqual(res["status"], "skipped")
            self.assertEqual(res["reason"], "missing_xai_api_key")
            self.assertTrue((root / "state/x-radar/2026-12-18-grok-x-manifest.json").is_file())

    def test_dual_track_collection_dedups_filters_and_tags_source_api_evidence(self):
        seen_payloads: list[dict] = []

        def fake_transport(url: str, headers: dict[str, str], payload: dict):
            seen_payloads.append(payload)
            tool = payload["tools"][0]
            if "allowed_x_handles" in tool:
                body = {
                    "output_text": json.dumps(
                        {
                            "items": [
                                {
                                    "title": "Box CEO 拆解企业 AI 定价与席位迁移",
                                    "author_handle": "@levie",
                                    "original_url": "https://twitter.com/levie/status/10001?s=20",
                                    "published_at": "2026-12-17",
                                    "summary": "Aaron Levie 指出企业级 AI 正从纯席位转向混合用量定价。",
                                    "commercialization_angle": "直接印证 2B 混合定价趋势。",
                                    "topic_tags": ["pricing", "2B"],
                                },
                                {
                                    "title": "无效外链应被过滤",
                                    "author_handle": "spam",
                                    "original_url": "https://not-x.example.com/post",
                                    "published_at": "2026-12-17",
                                    "summary": "应该被过滤掉。",
                                },
                            ]
                        }
                    ),
                    "citations": ["https://x.com/levie/status/10001"],
                }
            else:
                body = {
                    "output_text": "```json\n"
                    + json.dumps(
                        {
                            "items": [
                                # Duplicate of Track A with canonical x.com form
                                {
                                    "title": "重复条目",
                                    "author_handle": "levie",
                                    "original_url": "https://x.com/levie/status/10001",
                                    "published_at": "2026-12-17",
                                    "summary": "重复。",
                                },
                                {
                                    "title": "垂直法律 AI 创业者复盘 NRR 达到 140%",
                                    "author_handle": "founder_x",
                                    "original_url": "https://x.com/founder_x/status/20002",
                                    "published_at": "2026-12-18",
                                    "summary": "分享垂直法律 AI 如何通过工作流绑定实现 140% NRR。",
                                    "commercialization_angle": "垂直 GTM 留存范例。",
                                    "topic_tags": ["GTM", "retention"],
                                },
                            ]
                        }
                    )
                    + "\n```",
                    "citations": ["https://x.com/founder_x/status/20002"],
                }
            return src.HttpResponse(200, {"content-type": "application/json"}, json.dumps(body).encode(), url)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg = Path(__file__).resolve().parents[1] / "config/grok-x-prefetch.toml"
            client = GrokXClient("fake-key", transport=fake_transport)
            res = collect_grok_x(root, cfg, client=client, reference_date=Date(2026, 12, 18))

            self.assertEqual(res["status"], "ok")
            self.assertEqual(len(seen_payloads), 2)
            self.assertIn("allowed_x_handles", seen_payloads[0]["tools"][0])
            self.assertEqual(len(seen_payloads[0]["tools"][0]["allowed_x_handles"]), 20)
            self.assertNotIn("allowed_x_handles", seen_payloads[1]["tools"][0])

            self.assertEqual(res["item_count"], 2)
            urls = [i["original_url"] for i in res["items"]]
            self.assertEqual(urls, ["https://x.com/levie/status/10001", "https://x.com/founder_x/status/20002"])
            for item in res["items"]:
                self.assertEqual(item["evidence_type"], "source_api_evidence")
                self.assertEqual(item["source_type"], "x_post")
                self.assertTrue(item["cited_in_response"])

    def test_single_track_failure_keeps_other_track(self):
        def fake_transport(url: str, headers: dict[str, str], payload: dict):
            if "allowed_x_handles" in payload["tools"][0]:
                body = {
                    "output_text": json.dumps(
                        {
                            "items": [
                                {
                                    "title": "OK item",
                                    "author_handle": "levie",
                                    "original_url": "https://x.com/levie/status/555",
                                    "published_at": "2026-12-18",
                                    "summary": "Substantive enterprise AI note.",
                                }
                            ]
                        }
                    )
                }
                return src.HttpResponse(200, {"content-type": "application/json"}, json.dumps(body).encode(), url)
            return src.HttpResponse(429, {"content-type": "application/json"}, b'{"error":"rate limit"}', url)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg = Path(__file__).resolve().parents[1] / "config/grok-x-prefetch.toml"
            client = GrokXClient("fake-key", transport=fake_transport)
            res = collect_grok_x(root, cfg, client=client, reference_date=Date(2026, 12, 18))
            self.assertEqual(res["status"], "ok")
            self.assertEqual(res["item_count"], 1)
            self.assertEqual(len(res["errors"]), 1)
            self.assertEqual(res["errors"][0]["kind"], "rate_limit")

    def test_parse_items_json_handles_fenced_and_invalid(self):
        self.assertEqual(parse_items_json("not json"), [])
        self.assertEqual(len(parse_items_json('```json\n{"items":[{"title":"a"}]}\n```')), 1)


if __name__ == "__main__":
    unittest.main()
