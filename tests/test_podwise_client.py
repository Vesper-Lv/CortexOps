from __future__ import annotations

from datetime import date as Date
import json
from pathlib import Path
import tempfile
import unittest

from scripts.lib import daily_sources as src
from scripts.lib.podwise_client import (
    PodwiseClient,
    checked_podwise_url,
    extract_summary_fields,
    is_episode_processed,
    load_feeds_config,
    score_episode_preference,
    sync_podcasts,
)


def _fake_transport(routes: dict[str, tuple[int, dict]]):
    calls: list[str] = []

    def transport(url: str, headers: dict[str, str]):
        calls.append(url)
        for prefix, (status, body) in routes.items():
            if prefix in url:
                return src.HttpResponse(status, {"content-type": "application/json"}, json.dumps(body).encode(), url)
        return src.HttpResponse(404, {"content-type": "application/json"}, b'{"error":"not found"}', url)

    return transport, calls


class PodwiseClientTests(unittest.TestCase):
    def test_default_config_has_15_curated_shows(self):
        cfg = load_feeds_config(Path(__file__).resolve().parents[1] / "config/podwise-feeds.toml")
        shows = cfg["podcasts"]
        self.assertEqual(len(shows), 15)
        langs = [s["language"] for s in shows]
        self.assertEqual(langs.count("zh"), 8)
        self.assertEqual(langs.count("en"), 7)

    def test_host_allowlist_blocks_untrusted_hosts(self):
        checked_podwise_url("https://app.podwise.ai/api/open/v1/episodes/123/summary")
        with self.assertRaises(src.SourceError):
            checked_podwise_url("https://evil.example.com/api/open/v1/episodes/123")
        with self.assertRaises(src.SourceError):
            checked_podwise_url("http://app.podwise.ai/api/open/v1/episodes/123")
        with self.assertRaises(src.SourceError):
            checked_podwise_url("https://app.podwise.ai/other/path")

    def test_missing_token_skips_gracefully(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg = Path(__file__).resolve().parents[1] / "config/podwise-feeds.toml"
            res = sync_podcasts(root, cfg, token="", reference_date=Date(2026, 12, 18))
            self.assertEqual(res["status"], "skipped")
            self.assertEqual(res["reason"], "missing_podwise_token")
            self.assertTrue((root / "state/podcasts/sync-manifest.json").is_file())

    def test_sync_resolves_skips_unprocessed_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg_path = root / "feeds.toml"
            cfg_path.write_text(
                """
[sync]
lookback_days = 14
max_episodes_per_show = 3
processed_only = true
preferred_language = "zh"

[preferences]
boost_keywords = ["pricing", "GTM", "AI"]
exclude_keywords = ["trailer"]

[[podcasts]]
slug = "lennys-podcast"
name = "Lenny's Podcast"
search_query = "Lenny's Podcast"
language = "en"
category = "product_growth"
podwise_id = ""
""",
                encoding="utf-8",
            )

            routes = {
                "discovery/podcasts/search": (200, {"data": [{"id": "pod-42", "title": "Lenny's Podcast"}]}),
                "discovery/podcasts/pod-42/episodes": (
                    200,
                    {
                        "data": [
                            {
                                "seq": 1001,
                                "title": "AI Pricing and Vertical GTM Teardown",
                                "publishedAt": "2026-12-16T10:00:00Z",
                                "status": "processed",
                                "duration": 3600,
                            },
                            {
                                "seq": 1002,
                                "title": "Brand New Unprocessed Episode",
                                "publishedAt": "2026-12-17T10:00:00Z",
                                "status": "unprocessed",
                            },
                            {
                                "seq": 1003,
                                "title": "Season Trailer",
                                "publishedAt": "2026-12-17T08:00:00Z",
                                "status": "processed",
                            },
                        ]
                    },
                ),
                "episodes/1001/summary": (
                    200,
                    {
                        "data": {
                            "overview": "深入拆解 AI 创业公司的定价与垂直 GTM 策略。",
                            "key_takeaways": ["Outcome pricing 提升企业客单价", "留存依赖工作流嵌入深度"],
                            "chapters": [{"timestamp": "00:10:00", "title": "定价模型", "summary": "按结果付费 vs 按席位"}],
                            "quotes": ["Pricing is a product decision."],
                        }
                    },
                ),
                "episodes/1003/summary": (
                    200,
                    {"data": {"overview": "Short trailer episode."}},
                ),
            }
            transport, calls = _fake_transport(routes)
            client = PodwiseClient("fake-token", transport=transport)

            first = sync_podcasts(root, cfg_path, client=client, reference_date=Date(2026, 12, 18))
            self.assertEqual(first["status"], "ok")
            self.assertEqual(first["new_episodes"], 1)
            self.assertEqual(first["skipped_unprocessed"], 1)
            self.assertEqual(first["skipped_excluded"], 1)
            self.assertEqual(first["total_stored_episodes"], 1)

            rows = [
                json.loads(line)
                for line in (root / "state/podcasts/episodes.jsonl").read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["id"], "podwise:1001")
            self.assertEqual(rows[0]["evidence_type"], "source_api_evidence")
            self.assertEqual(rows[0]["preference_score"], 3)
            self.assertIn("pricing", rows[0]["matched_keywords"])

            # Second run should reuse cached podcast ID and already synced episode without calling /summary again.
            calls.clear()
            second = sync_podcasts(root, cfg_path, client=client, reference_date=Date(2026, 12, 18))
            self.assertEqual(second["new_episodes"], 0)
            self.assertEqual(second["reused_episodes"], 1)
            self.assertFalse(any("episodes/1001/summary" in c for c in calls))
            self.assertFalse(any("podcasts/search" in c for c in calls))

    def test_single_show_rate_limit_does_not_fail_other_shows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cfg_path = root / "feeds.toml"
            cfg_path.write_text(
                """
[sync]
lookback_days = 14
max_episodes_per_show = 2
processed_only = true

[preferences]
boost_keywords = ["AI"]
exclude_keywords = []

[[podcasts]]
slug = "broken-show"
name = "Broken Show"
search_query = "Broken"
language = "en"
category = "ai_founder"
podwise_id = "pod-err"

[[podcasts]]
slug = "good-show"
name = "Good Show"
search_query = "Good"
language = "zh"
category = "ai_founder"
podwise_id = "pod-ok"
""",
                encoding="utf-8",
            )
            routes = {
                "podcasts/pod-err/episodes": (429, {"error": "too many requests"}),
                "podcasts/pod-ok/episodes": (
                    200,
                    {"data": [{"seq": 2001, "title": "AI GTM", "publishedAt": "2026-12-17T01:00:00Z", "status": "processed"}]},
                ),
                "episodes/2001/summary": (200, {"data": {"overview": "AI 商业化深度对谈。"}}),
            }
            transport, _ = _fake_transport(routes)
            client = PodwiseClient("fake-token", transport=transport)
            res = sync_podcasts(root, cfg_path, client=client, reference_date=Date(2026, 12, 18))
            self.assertEqual(res["status"], "ok")
            self.assertEqual(res["new_episodes"], 1)
            self.assertEqual(len(res["errors"]), 1)
            self.assertEqual(res["errors"][0]["kind"], "rate_limit")

    def test_helpers(self):
        self.assertTrue(is_episode_processed({"status": "processed"}))
        self.assertFalse(is_episode_processed({"status": "unprocessed"}))
        extracted = extract_summary_fields({"takeaways": ["Point A", "Point B"]})
        self.assertEqual(extracted["overview"], "Point A Point B")
        scored = score_episode_preference("AI Pricing Teardown", "GTM retention", {"boost_keywords": ["AI", "GTM"], "exclude_keywords": []})
        self.assertEqual(scored["preference_score"], 2)


if __name__ == "__main__":
    unittest.main()
